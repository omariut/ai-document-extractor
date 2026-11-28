// Upload write path (ARCHITECTURE.md §4): one transaction commits the version and
// a queued extraction; nothing here waits on parsing or the LLM.
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { PrismaClient } from "@extractor/db";
import { badRequest, notFound } from "./errors.js";
import { lockDocument } from "./locks.js";

export interface UploadForm {
  fields: Record<string, string>;
  file: { bytes: Buffer; filename: string } | null;
}

/** Reads the multipart body. Size and count limits are enforced by @fastify/multipart. */
export async function readUploadForm(request: FastifyRequest): Promise<UploadForm> {
  const form: UploadForm = { fields: {}, file: null };
  for await (const part of request.parts()) {
    if (part.type === "file") {
      if (part.fieldname !== "file") {
        part.file.resume(); // drain unexpected file parts
        continue;
      }
      form.file = { bytes: await part.toBuffer(), filename: part.filename };
    } else if (typeof part.value === "string") {
      form.fields[part.fieldname] = part.value;
    }
  }
  return form;
}

export type PdfBytes = Uint8Array<ArrayBuffer>; // Prisma 7's Bytes type

/** The uploaded PDF, or a 400 if it's missing or not a PDF. */
export function requirePdf(form: UploadForm): { bytes: PdfBytes; filename: string } {
  if (!form.file || form.file.bytes.length === 0) {
    throw badRequest("file_required", "Attach a PDF in the 'file' field");
  }
  if (!form.file.bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    throw badRequest("not_a_pdf", "The uploaded file is not a PDF");
  }
  return { bytes: new Uint8Array(form.file.bytes), filename: form.file.filename };
}

const sha256 = (bytes: PdfBytes): string => createHash("sha256").update(bytes).digest("hex");

/** 'invoice-001.pdf' → 'invoice-001' */
export function titleFrom(explicit: string | undefined, filename: string): string {
  const title = explicit?.trim() || filename.replace(/\.pdf$/i, "").trim();
  return (title || "Untitled").slice(0, 200);
}

/** POST /documents: document + version 1 + queued extraction, atomically. */
export async function createDocument(
  prisma: PrismaClient,
  input: { type: string; title: string; pdf: PdfBytes },
): Promise<{ documentId: string; extractionId: string }> {
  const known = await prisma.documentType.findUnique({ where: { key: input.type } });
  if (!known) throw badRequest("unknown_type", `Unknown document type '${input.type}'`);

  return prisma.$transaction(async (tx) => {
    const document = await tx.document.create({
      data: { documentType: input.type, title: input.title },
    });
    const version = await tx.documentVersion.create({
      data: { documentId: document.id, versionNo: 1, pdf: input.pdf, sha256: sha256(input.pdf) },
    });
    await tx.document.update({ where: { id: document.id }, data: { currentVersionId: version.id } });
    const extraction = await tx.extraction.create({ data: { documentVersionId: version.id } });
    return { documentId: document.id, extractionId: extraction.id };
  });
}

/**
 * POST /documents/:id/versions. The document row lock serializes concurrent
 * uploads, so version numbers never collide and exactly one extraction stays
 * active: every queued/extracting one on an older version becomes superseded,
 * which also fails that worker's fenced commit. Returns the new extraction id.
 */
export async function addVersion(prisma: PrismaClient, documentId: string, pdf: PdfBytes): Promise<string> {
  return prisma.$transaction(async (tx) => {
    if (!(await lockDocument(tx, documentId))) throw notFound(`Document ${documentId} not found`);

    await tx.$executeRaw`
      UPDATE extractions e
         SET status = 'superseded', finished_at = now()
        FROM document_versions v
       WHERE v.id = e.document_version_id
         AND v.document_id = ${documentId}::uuid
         AND e.status IN ('queued', 'extracting')`;

    const [{ next }] = await tx.$queryRaw<[{ next: number }]>`
      SELECT COALESCE(max(version_no), 0)::int + 1 AS next
        FROM document_versions WHERE document_id = ${documentId}::uuid`;

    const version = await tx.documentVersion.create({
      data: { documentId, versionNo: next, pdf, sha256: sha256(pdf) },
    });
    await tx.document.update({ where: { id: documentId }, data: { currentVersionId: version.id } });
    const extraction = await tx.extraction.create({ data: { documentVersionId: version.id } });
    return extraction.id;
  });
}
