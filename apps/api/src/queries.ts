// Raw SQL for the list, detail and progress reads (CLAUDE.md: no ORM include chains here).
import type {
  DocumentStatus,
  ExtractedValue,
  ExtractionStatus,
  Progress,
  Review,
  ReviewState,
} from "@extractor/contracts";
import { Prisma, type PrismaClient } from "@extractor/db";

// ── Progress ──────────────────────────────────────────────────────────────────

/**
 * Joins the latest review of value `valueAlias` as `as` (null columns if none).
 * Aliases are internal constants, never user input.
 */
const latestReview = (valueAlias: string, as: string) =>
  Prisma.raw(`LEFT JOIN LATERAL (
    SELECT r.id, r.action::text AS action, r.corrected_value, r.note,
           r.carried_from_review_id, r.created_at
      FROM reviews r
     WHERE r.value_id = ${valueAlias}.id
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT 1) ${as} ON true`);

/** Progress counts for the version whose id is the SQL expression `versionId`. */
const progressFor = (versionId: Prisma.Sql) => Prisma.sql`
  SELECT count(*) FILTER (WHERE lr.id IS NULL)::int                                       AS pending,
         count(*) FILTER (WHERE lr.action = 'approve' AND lr.carried_from_review_id IS NULL)::int AS approved,
         count(*) FILTER (WHERE lr.action = 'correct' AND lr.carried_from_review_id IS NULL)::int AS corrected,
         count(*) FILTER (WHERE lr.carried_from_review_id IS NOT NULL)::int                AS carried_over,
         count(*) FILTER (WHERE v.value IS NULL)::int                                      AS gaps
    FROM extracted_values v
    ${latestReview("v", "lr")}
   WHERE v.document_version_id = ${versionId}`;

interface ProgressRow {
  pending: number;
  approved: number;
  corrected: number;
  carried_over: number;
  gaps: number;
}

const toProgress = (r: ProgressRow): Progress => ({
  pending: r.pending,
  approved: r.approved,
  corrected: r.corrected,
  carriedOver: r.carried_over,
  gaps: r.gaps,
});

/** Progress for a document's current version, or null if the document doesn't exist. */
export async function getProgress(prisma: PrismaClient, documentId: string): Promise<Progress | null> {
  const rows = await prisma.$queryRaw<ProgressRow[]>`
    SELECT p.*
      FROM documents d
     CROSS JOIN LATERAL (${progressFor(Prisma.sql`d.current_version_id`)}) p
     WHERE d.id = ${documentId}::uuid`;
  return rows[0] ? toProgress(rows[0]) : null;
}

// ── List ──────────────────────────────────────────────────────────────────────

/** Opaque keyset cursor. created_at travels as Postgres text to keep microseconds. */
interface Cursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify([c.createdAt, c.id])).toString("base64url");
}

export function decodeCursor(raw: string): Cursor | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === "string" &&
      typeof value[1] === "string" &&
      !Number.isNaN(Date.parse(value[0])) &&
      /^[0-9a-f-]{36}$/i.test(value[1])
    ) {
      return { createdAt: value[0], id: value[1] };
    }
  } catch {
    // fall through
  }
  return null;
}

interface SummaryRow extends ProgressRow {
  id: string;
  type: string;
  title: string;
  created_at: Date;
  cursor_ts: string;
  current_version: number;
  status: DocumentStatus;
}

export interface SummaryWithCursor {
  summary: {
    id: string;
    type: string;
    title: string;
    currentVersion: number;
    status: DocumentStatus;
    progress: Progress;
    createdAt: string;
  };
  cursor: Cursor;
}

/** Status of a version = its latest extraction's status. */
export const latestExtraction = (versionId: Prisma.Sql) => Prisma.sql`
  SELECT e.status::text AS status, e.error_code, e.error_message
    FROM extractions e
   WHERE e.document_version_id = ${versionId}
   ORDER BY e.created_at DESC, e.id DESC
   LIMIT 1`;

function summaryQuery(where: Prisma.Sql, limit: number): Prisma.Sql {
  return Prisma.sql`
    SELECT d.id, d.document_type AS type, d.title, d.created_at, d.created_at::text AS cursor_ts,
           dv.version_no AS current_version, le.status, p.*
      FROM documents d
      JOIN document_versions dv ON dv.id = d.current_version_id
      JOIN LATERAL (${latestExtraction(Prisma.sql`dv.id`)}) le ON true
     CROSS JOIN LATERAL (${progressFor(Prisma.sql`dv.id`)}) p
     WHERE ${where}
     ORDER BY d.created_at DESC, d.id DESC
     LIMIT ${limit}`;
}

const toSummary = (r: SummaryRow): SummaryWithCursor => ({
  summary: {
    id: r.id,
    type: r.type,
    title: r.title,
    currentVersion: r.current_version,
    status: r.status,
    progress: toProgress(r),
    createdAt: r.created_at.toISOString(),
  },
  cursor: { createdAt: r.cursor_ts, id: r.id },
});

/** Newest first. Returns up to `limit` rows after `after` (exclusive). */
export async function listDocuments(
  prisma: PrismaClient,
  limit: number,
  after: Cursor | null,
): Promise<SummaryWithCursor[]> {
  const where = after
    ? Prisma.sql`(d.created_at, d.id) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`
    : Prisma.sql`true`;
  const rows = await prisma.$queryRaw<SummaryRow[]>(summaryQuery(where, limit));
  return rows.map(toSummary);
}

export async function getSummary(
  prisma: PrismaClient,
  documentId: string,
): Promise<SummaryWithCursor["summary"] | null> {
  const rows = await prisma.$queryRaw<SummaryRow[]>(
    summaryQuery(Prisma.sql`d.id = ${documentId}::uuid`, 1),
  );
  return rows[0] ? toSummary(rows[0]).summary : null;
}

// ── Detail ────────────────────────────────────────────────────────────────────

interface VersionRow {
  id: string;
  type: string;
  title: string;
  created_at: Date;
  current_version: number;
  version_id: string;
  version_no: number;
  sha256: string;
  version_created_at: Date;
  is_current: boolean;
  status: ExtractionStatus;
  error_code: string | null;
  error_message: string | null;
}

/** The document plus version `versionNo` (or the current one). Null if either doesn't exist. */
export async function getDocumentVersion(
  prisma: PrismaClient,
  documentId: string,
  versionNo: number | undefined,
): Promise<VersionRow | null> {
  const which =
    versionNo === undefined
      ? Prisma.sql`v.id = d.current_version_id`
      : Prisma.sql`v.version_no = ${versionNo}`;
  const rows = await prisma.$queryRaw<VersionRow[]>`
    SELECT d.id, d.document_type AS type, d.title, d.created_at,
           cv.version_no AS current_version,
           v.id AS version_id, v.version_no, v.sha256, v.created_at AS version_created_at,
           (v.id = d.current_version_id) AS is_current,
           le.status, le.error_code, le.error_message
      FROM documents d
      JOIN document_versions cv ON cv.id = d.current_version_id
      JOIN document_versions v ON v.document_id = d.id AND ${which}
      JOIN LATERAL (${latestExtraction(Prisma.sql`v.id`)}) le ON true
     WHERE d.id = ${documentId}::uuid`;
  return rows[0] ?? null;
}

interface ValueRow {
  id: string;
  field_key: string;
  label: string;
  data_type: ExtractedValue["dataType"];
  hint: string | null;
  value: string | null;
  evidence: string | null;
  evidence_start: number | null;
  evidence_end: number | null;
  gap_reason: ExtractedValue["gapReason"];
  change_kind: ExtractedValue["changeKind"];
  // latest review of this value (lr_*) and of the previous value (pr_*)
  lr_id: string | null;
  lr_action: Review["action"] | null;
  lr_corrected_value: string | null;
  lr_note: string | null;
  lr_carried_from_review_id: string | null;
  lr_created_at: Date | null;
  prev_id: string | null;
  prev_value: string | null;
  pr_id: string | null;
  pr_action: Review["action"] | null;
  pr_corrected_value: string | null;
  pr_note: string | null;
  pr_carried_from_review_id: string | null;
  pr_created_at: Date | null;
}

function toReview(r: ValueRow, p: "lr" | "pr"): Review | null {
  const id = r[`${p}_id`];
  const action = r[`${p}_action`];
  const createdAt = r[`${p}_created_at`];
  if (id === null || action === null || createdAt === null) return null;
  return {
    id,
    action,
    correctedValue: r[`${p}_corrected_value`],
    note: r[`${p}_note`],
    carriedFromReviewId: r[`${p}_carried_from_review_id`],
    createdAt: createdAt.toISOString(),
  };
}

/** ARCHITECTURE.md §3.3: state comes from the latest review; carried wins over its action. */
function reviewState(review: Review | null): ReviewState {
  if (!review) return "pending";
  if (review.carriedFromReviewId) return "carried_over";
  return review.action === "approve" ? "approved" : "corrected";
}

/** Every value of a version (gaps included), ordered by field position. */
export async function getValues(prisma: PrismaClient, versionId: string): Promise<ExtractedValue[]> {
  const rows = await prisma.$queryRaw<ValueRow[]>`
    SELECT v.id, f.field_key, f.label, f.data_type, f.hint,
           v.value, v.evidence, v.evidence_start, v.evidence_end, v.gap_reason,
           v.change_kind::text AS change_kind,
           lr.id AS lr_id, lr.action AS lr_action, lr.corrected_value AS lr_corrected_value,
           lr.note AS lr_note, lr.carried_from_review_id AS lr_carried_from_review_id,
           lr.created_at AS lr_created_at,
           pv.id AS prev_id, pv.value AS prev_value,
           pr.id AS pr_id, pr.action AS pr_action, pr.corrected_value AS pr_corrected_value,
           pr.note AS pr_note, pr.carried_from_review_id AS pr_carried_from_review_id,
           pr.created_at AS pr_created_at
      FROM extracted_values v
      JOIN field_definitions f ON f.id = v.field_definition_id
      ${latestReview("v", "lr")}
      LEFT JOIN extracted_values pv ON pv.id = v.previous_value_id
      ${latestReview("pv", "pr")}
     WHERE v.document_version_id = ${versionId}::uuid
     ORDER BY f.position, f.field_key`;

  return rows.map((r) => {
    const latest = toReview(r, "lr");
    return {
      id: r.id,
      fieldKey: r.field_key,
      label: r.label,
      dataType: r.data_type,
      hint: r.hint,
      value: r.value,
      evidence: r.evidence,
      evidenceStart: r.evidence_start,
      evidenceEnd: r.evidence_end,
      gapReason: r.gap_reason,
      changeKind: r.change_kind,
      reviewState: reviewState(latest),
      latestReview: latest,
      currentValue: latest?.correctedValue ?? r.value,
      previous:
        r.prev_id === null
          ? null
          : { id: r.prev_id, value: r.prev_value, latestReview: toReview(r, "pr") },
    };
  });
}
