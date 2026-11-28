// Integration-test helpers. The insert* builders stand in for what the worker's
// fenced commit will write (values, carried reviews), so read endpoints can be
// tested before the worker exists. Test setup only; the app never writes this way.
import { inject } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPdfStore, createPrisma, type PdfStore, type PrismaClient } from "@extractor/db";
import { buildApp, type AppDeps } from "../app.js";

export interface TestApp {
  app: FastifyInstance;
  prisma: PrismaClient;
  pdfs: PdfStore;
  close(): Promise<void>;
}

export async function testApp(deps: Omit<AppDeps, "prisma" | "pdfs"> = {}): Promise<TestApp> {
  const prisma = createPrisma(inject("databaseUrl"));
  const pdfs = createPdfStore(inject("pdfDir"));
  const app = buildApp({ prisma, pdfs, ...deps });
  await app.ready();
  return {
    app,
    prisma,
    pdfs,
    close: async () => {
      await app.close();
      await prisma.$disconnect();
    },
  };
}

/** Field definition ids of a seeded type, keyed by field_key. */
export async function fieldIds(prisma: PrismaClient, type: string): Promise<Record<string, string>> {
  const fields = await prisma.fieldDefinition.findMany({ where: { documentType: type } });
  return Object.fromEntries(fields.map((f) => [f.fieldKey, f.id]));
}

/** Inserts a document. `createdAt` is Postgres timestamptz text, so microseconds can be set. */
export async function insertDocument(
  prisma: PrismaClient,
  opts: { type?: string; title?: string; createdAt?: string } = {},
): Promise<string> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO documents (document_type, title, created_at)
    VALUES (${opts.type ?? "invoice"}, ${opts.title ?? "Test document"},
            COALESCE(${opts.createdAt ?? null}::timestamptz, now()))
    RETURNING id`;
  return rows[0]!.id;
}

/** Inserts a version and makes it current (versions are added in order in tests). */
export async function insertVersion(
  prisma: PrismaClient,
  documentId: string,
  versionNo: number,
): Promise<string> {
  const version = await prisma.documentVersion.create({
    data: {
      documentId,
      versionNo,
      sha256: `test-${versionNo}`, // no file: these tests never read the PDF
      parsedText: `parsed text v${versionNo}`,
    },
  });
  await prisma.document.update({ where: { id: documentId }, data: { currentVersionId: version.id } });
  return version.id;
}

export async function insertExtraction(
  prisma: PrismaClient,
  versionId: string,
  status: "queued" | "extracting" | "extracted" | "failed" | "superseded",
  error?: { code: string; message: string },
): Promise<string> {
  const e = await prisma.extraction.create({
    data: {
      documentVersionId: versionId,
      status,
      attempt: status === "queued" ? 0 : 1,
      errorCode: error?.code ?? null,
      errorMessage: error?.message ?? null,
      finishedAt: status === "extracted" || status === "failed" ? new Date() : null,
    },
  });
  return e.id;
}

export async function insertValue(
  prisma: PrismaClient,
  v: {
    versionId: string;
    extractionId: string;
    fieldId: string;
    value: string | null;
    changeKind?: "new" | "unchanged" | "changed";
    previousValueId?: string;
  },
): Promise<string> {
  const isGap = v.value === null;
  const row = await prisma.extractedValue.create({
    data: {
      documentVersionId: v.versionId,
      extractionId: v.extractionId,
      fieldDefinitionId: v.fieldId,
      value: v.value,
      evidence: isGap ? null : `evidence for ${v.value}`,
      evidenceStart: isGap ? null : 0,
      evidenceEnd: isGap ? null : 10,
      gapReason: isGap ? "not_found" : null,
      changeKind: v.changeKind ?? "new",
      previousValueId: v.previousValueId ?? null,
    },
  });
  return row.id;
}

export async function insertReview(
  prisma: PrismaClient,
  r: {
    valueId: string;
    action: "approve" | "correct";
    correctedValue?: string;
    note?: string;
    carriedFromReviewId?: string;
    createdAt?: Date;
  },
): Promise<string> {
  const row = await prisma.review.create({
    data: {
      valueId: r.valueId,
      action: r.action,
      correctedValue: r.correctedValue ?? null,
      note: r.note ?? null,
      carriedFromReviewId: r.carriedFromReviewId ?? null,
      ...(r.createdAt ? { createdAt: r.createdAt } : {}),
    },
  });
  return row.id;
}
