// DEV ONLY: `pnpm db:demo`. Fills the seeded v1 documents with fake extraction
// results (demo-data.ts) so the review UI can be used without the worker or an LLM.
// Not run by docker compose, and not part of any runtime path.
//
// This deliberately bypasses the worker's fenced commit (CLAUDE.md invariant 3)
// and writes no llm_calls rows. To stay as safe as it can, it:
//   - locks the document row, like the worker does;
//   - skips a version that already has an `extracted` extraction (safe to run twice);
//   - skips a version a worker is currently extracting;
//   - only adds rows and sets parsed_text if it is still NULL, never overwrites;
//   - refuses any value whose evidence isn't verbatim in the version's text.
import { findEvidence } from "@extractor/core";
import { z } from "zod";
import { DEMO_DOCUMENTS, type DemoDocument } from "./demo-data.js";
import { createPrisma, type Prisma } from "./index.js";

const Env = z.object({ DATABASE_URL: z.string().min(1) });

type Outcome = "filled" | `skipped: ${string}`;

interface LockedDocument {
  document_type: string;
  version_id: string;
  version_no: number;
  parsed_text: string | null;
}

/** Builds the extracted_values rows, or throws if the demo data doesn't fit the text. */
function buildValues(
  externalId: string,
  demo: DemoDocument,
  text: string,
  fieldIds: Map<string, string>,
): Omit<Prisma.ExtractedValueCreateManyInput, "documentVersionId" | "extractionId">[] {
  const demoKeys = demo.fields.map((f) => f.fieldKey).sort();
  const dbKeys = [...fieldIds.keys()].sort();
  if (demoKeys.join() !== dbKeys.join()) {
    throw new Error(`${externalId}: demo fields [${demoKeys}] != field_definitions [${dbKeys}]`);
  }

  return demo.fields.map((f) => {
    const fieldDefinitionId = fieldIds.get(f.fieldKey)!;
    const base = { fieldDefinitionId, changeKind: "new" as const };
    if ("value" in f) {
      const span = findEvidence(text, f.evidence);
      if (!span) throw new Error(`${externalId}.${f.fieldKey}: evidence not in text: "${f.evidence}"`);
      return {
        ...base,
        value: f.value,
        evidence: f.evidence,
        evidenceStart: span.start,
        evidenceEnd: span.end,
      };
    }
    if (f.gap === "evidence_not_in_text") {
      if (findEvidence(text, f.evidence)) {
        throw new Error(`${externalId}.${f.fieldKey}: gap evidence unexpectedly in text`);
      }
      return { ...base, value: null, evidence: f.evidence, gapReason: f.gap };
    }
    return { ...base, value: null, gapReason: f.gap };
  });
}

async function fillDocument(
  tx: Prisma.TransactionClient,
  externalId: string,
  demo: DemoDocument,
): Promise<Outcome> {
  const [doc] = await tx.$queryRaw<LockedDocument[]>`
    SELECT d.document_type, v.id AS version_id, v.version_no, v.parsed_text
    FROM documents d
    JOIN document_versions v ON v.id = d.current_version_id
    WHERE d.external_id = ${externalId}
    FOR UPDATE OF d`;
  if (!doc) return "skipped: not seeded";
  if (doc.version_no !== 1) return `skipped: current version is v${doc.version_no}, demo data is for v1`;

  const extractions = await tx.extraction.findMany({
    where: { documentVersionId: doc.version_id },
    orderBy: { createdAt: "desc" },
  });
  if (extractions.some((e) => e.status === "extracted")) return "skipped: already extracted";
  const latest = extractions[0];
  if (!latest) return "skipped: no extraction row";
  if (latest.status === "extracting") return "skipped: a worker is extracting it";
  if (latest.status !== "queued" && latest.status !== "failed") {
    return `skipped: latest extraction is ${latest.status}`;
  }

  // Versions are immutable: keep text the worker already wrote and check the quotes against it.
  const text = doc.parsed_text ?? demo.parsedText;
  const fields = await tx.fieldDefinition.findMany({
    where: { documentType: doc.document_type, deprecatedAt: null },
    select: { id: true, fieldKey: true },
  });
  const values = buildValues(externalId, demo, text, new Map(fields.map((f) => [f.fieldKey, f.id])));

  if (doc.parsed_text === null) {
    await tx.documentVersion.updateMany({
      where: { id: doc.version_id, parsedText: null },
      data: { parsedText: demo.parsedText },
    });
  }
  const now = new Date();
  await tx.extraction.update({
    where: { id: latest.id },
    data: {
      status: "extracted",
      attempt: { increment: 1 },
      leaseOwner: null,
      leaseExpiresAt: null,
      errorCode: null,
      errorMessage: null,
      startedAt: latest.startedAt ?? now,
      finishedAt: now,
    },
  });
  await tx.extractedValue.createMany({
    data: values.map((v) => ({ ...v, documentVersionId: doc.version_id, extractionId: latest.id })),
  });
  return "filled";
}

async function main(): Promise<void> {
  const env = Env.parse(process.env);
  const prisma = createPrisma(env.DATABASE_URL);
  try {
    // One transaction per document, so one bad document doesn't block the others.
    for (const [externalId, demo] of Object.entries(DEMO_DOCUMENTS)) {
      const outcome = await prisma.$transaction((tx) => fillDocument(tx, externalId, demo));
      console.log(`demo: ${externalId}: ${outcome}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

await main();
