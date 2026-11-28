// The worker's SQL (ARCHITECTURE.md §4). Every write after the claim is fenced on
// `status='extracting' AND attempt=$attempt`: a worker that lost its lease, or whose
// extraction was superseded, can't change anything.
import { randomUUID } from "node:crypto";
import { matchCarryOver } from "@extractor/core";
import { Prisma, type PrismaClient } from "@extractor/db";
import type { ExtractedField, LlmCallRecord } from "@extractor/extraction";

export interface Fence {
  extractionId: string;
  attempt: number;
}

/** Claims a queued extraction, or one whose lease expired. Null: duplicate, superseded or finished. */
export async function claim(
  prisma: PrismaClient,
  extractionId: string,
  workerId: string,
  leaseSeconds: number,
): Promise<Fence | null> {
  const rows = await prisma.$queryRaw<{ attempt: number }[]>`
    UPDATE extractions
       SET status = 'extracting', attempt = attempt + 1, lease_owner = ${workerId},
           lease_expires_at = now() + make_interval(secs => ${leaseSeconds}), started_at = now()
     WHERE id = ${extractionId}::uuid
       AND (status = 'queued' OR (status = 'extracting' AND lease_expires_at < now()))
    RETURNING attempt`;
  return rows[0] ? { extractionId, attempt: rows[0].attempt } : null;
}

/** Extends the lease. False when it was lost (expired and re-claimed, superseded, finished). */
export async function renewLease(prisma: PrismaClient, fence: Fence, leaseSeconds: number): Promise<boolean> {
  const n = await prisma.$executeRaw`
    UPDATE extractions SET lease_expires_at = now() + make_interval(secs => ${leaseSeconds})
     WHERE id = ${fence.extractionId}::uuid AND status = 'extracting' AND attempt = ${fence.attempt}`;
  return n === 1;
}

export interface Job {
  documentId: string;
  documentType: string;
  versionId: string;
  sha256: string; // PdfStore key
  parsedText: string | null;
}

export async function loadJob(prisma: PrismaClient, extractionId: string): Promise<Job> {
  const [row] = await prisma.$queryRaw<Job[]>`
    SELECT d.id AS "documentId", d.document_type AS "documentType", v.id AS "versionId",
           v.sha256, v.parsed_text AS "parsedText"
      FROM extractions e
      JOIN document_versions v ON v.id = e.document_version_id
      JOIN documents d ON d.id = v.document_id
     WHERE e.id = ${extractionId}::uuid`;
  if (!row) throw new Error(`extraction ${extractionId} not found`);
  return row;
}

/**
 * Stores the parsed text once. If another attempt stored it first, that text
 * wins (parsing is deterministic), so validation always uses the stored text.
 */
export async function saveParsedText(prisma: PrismaClient, versionId: string, text: string): Promise<string> {
  const [row] = await prisma.$queryRaw<{ parsed_text: string }[]>`
    UPDATE document_versions SET parsed_text = COALESCE(parsed_text, ${text})
     WHERE id = ${versionId}::uuid
    RETURNING parsed_text`;
  return row!.parsed_text;
}

/** Active fields of a type, in prompt order. */
export function activeFields(prisma: PrismaClient, documentType: string) {
  return prisma.fieldDefinition.findMany({
    where: { documentType, deprecatedAt: null },
    orderBy: { position: "asc" },
  });
}

/** Every call is stored, failed ones included (CLAUDE.md invariant 8). Not fenced: it's history. */
export async function saveLlmCall(prisma: PrismaClient, fence: Fence, call: LlmCallRecord): Promise<void> {
  await prisma.llmCall.create({
    data: {
      extractionId: fence.extractionId,
      attempt: fence.attempt,
      model: call.model,
      prompt: toJson(call.prompt),
      rawResponse: call.rawResponse == null ? Prisma.DbNull : toJson(call.rawResponse),
      error: call.error,
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
      costUsd: call.costUsd,
      latencyMs: call.latencyMs,
    },
  });
}

interface BaselineRow {
  id: string;
  fieldDefinitionId: string;
  value: string | null;
  evidence: string | null;
  reviewId: string | null;
  action: "approve" | "correct" | null;
  correctedValue: string | null;
  note: string | null;
}

/**
 * The baseline's values (ARCHITECTURE.md §6): the latest earlier version of the
 * document with an `extracted` extraction, so a superseded version is skipped.
 * Each value comes with its latest review (null columns if none). Read under the
 * document-row lock, so a review added while this version was extracting counts.
 */
function loadBaseline(tx: Prisma.TransactionClient, job: Job): Promise<BaselineRow[]> {
  return tx.$queryRaw<BaselineRow[]>`
    SELECT ev.id, ev.field_definition_id AS "fieldDefinitionId", ev.value, ev.evidence,
           r.id AS "reviewId", r.action::text AS action, r.corrected_value AS "correctedValue", r.note
      FROM extracted_values ev
      LEFT JOIN LATERAL (
        SELECT id, action, corrected_value, note FROM reviews
         WHERE value_id = ev.id
         ORDER BY created_at DESC, id DESC
         LIMIT 1) r ON true
     WHERE ev.document_version_id = (
       SELECT v.id FROM document_versions v
        WHERE v.document_id = ${job.documentId}::uuid
          AND v.version_no < (SELECT version_no FROM document_versions WHERE id = ${job.versionId}::uuid)
          AND EXISTS (SELECT 1 FROM extractions e WHERE e.document_version_id = v.id AND e.status = 'extracted')
        ORDER BY v.version_no DESC
        LIMIT 1)`;
}

/**
 * The only write path for extracted_values (CLAUDE.md invariant 3). Under the
 * document-row lock, so it serializes with uploads (supersede) and reviews.
 * Runs carry-over against the baseline (§6): an unchanged value gets a copy of
 * the baseline value's latest review, linked by carried_from_review_id.
 * Returns false when the fence failed: the result is dropped.
 */
export async function commitValues(
  prisma: PrismaClient,
  fence: Fence,
  job: Job,
  text: string,
  fieldIds: ReadonlyMap<string, string>,
  fields: readonly ExtractedField[],
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM documents WHERE id = ${job.documentId}::uuid FOR UPDATE`;
    const won = await tx.$executeRaw`
      UPDATE extractions SET status = 'extracted', finished_at = now()
       WHERE id = ${fence.extractionId}::uuid AND status = 'extracting' AND attempt = ${fence.attempt}`;
    if (won === 0) return false;

    const baseline = new Map((await loadBaseline(tx, job)).map((b) => [b.fieldDefinitionId, b]));
    const values: Prisma.ExtractedValueCreateManyInput[] = [];
    const reviews: Prisma.ReviewCreateManyInput[] = [];

    for (const f of fields) {
      const fieldDefinitionId = fieldIds.get(f.fieldKey)!;
      const base = baseline.get(fieldDefinitionId) ?? null;
      const match = matchCarryOver(text, f, base);
      const id = randomUUID();
      values.push({
        id,
        documentVersionId: job.versionId,
        extractionId: fence.extractionId,
        fieldDefinitionId,
        changeKind: match.changeKind,
        previousValueId: match.previousValueId,
        ...(f.kind === "value"
          ? { value: f.value, evidence: f.evidence, evidenceStart: f.evidenceStart, evidenceEnd: f.evidenceEnd }
          : { value: null, evidence: f.evidence, gapReason: f.gapReason }),
      });
      if (match.carryReview && base?.reviewId && base.action) {
        reviews.push({
          valueId: id,
          action: base.action,
          correctedValue: base.correctedValue,
          note: base.note,
          carriedFromReviewId: base.reviewId,
        });
      }
    }

    await tx.extractedValue.createMany({ data: values });
    if (reviews.length > 0) await tx.review.createMany({ data: reviews });
    return true;
  });
}

/** Marks the attempt failed. False when the fence failed (lease lost or superseded). */
export async function markFailed(
  prisma: PrismaClient,
  fence: Fence,
  code: string,
  message: string,
): Promise<boolean> {
  const n = await prisma.$executeRaw`
    UPDATE extractions
       SET status = 'failed', error_code = ${code}, error_message = ${message.slice(0, 2000)}, finished_at = now()
     WHERE id = ${fence.extractionId}::uuid AND status = 'extracting' AND attempt = ${fence.attempt}`;
  return n === 1;
}

/** LangChain messages can hold undefined and class instances; store plain JSON. */
const toJson = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
