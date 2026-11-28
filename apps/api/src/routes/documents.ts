import type { FastifyPluginAsync } from "fastify";
import {
  documentDetailQuerySchema,
  documentListQuerySchema,
  documentParamsSchema,
  type DocumentDetail,
  type DocumentListResponse,
  type Progress,
  type UploadResponse,
} from "@extractor/contracts";
import type { PdfStore, PrismaClient } from "@extractor/db";
import { badRequest, notFound } from "../errors.js";
import {
  decodeCursor,
  encodeCursor,
  getDocumentVersion,
  getProgress,
  getSummary,
  getValues,
  listDocuments,
} from "../queries.js";
import { retryExtraction } from "../retry.js";
import { addVersion, createDocument, readUploadForm, requirePdf, titleFrom } from "../uploads.js";

export const documentRoutes: FastifyPluginAsync<{ prisma: PrismaClient; pdfs: PdfStore }> = async (
  app,
  { prisma, pdfs },
) => {
  app.get("/documents", async (request): Promise<DocumentListResponse> => {
    const { limit, cursor } = documentListQuerySchema.parse(request.query);
    const after = cursor === undefined ? null : decodeCursor(cursor);
    if (cursor !== undefined && after === null) throw badRequest("invalid_cursor", "Invalid cursor");

    // Fetch one extra row to know whether another page exists.
    const rows = await listDocuments(prisma, limit + 1, after);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => r.summary),
      nextCursor: rows.length > limit && last ? encodeCursor(last.cursor) : null,
    };
  });

  app.get("/documents/:id", async (request): Promise<DocumentDetail> => {
    const { id } = documentParamsSchema.parse(request.params);
    const { version } = documentDetailQuerySchema.parse(request.query);

    const doc = await getDocumentVersion(prisma, id, version);
    if (!doc) {
      throw notFound(version === undefined ? `Document ${id} not found` : `Version ${version} of document ${id} not found`);
    }
    return {
      id: doc.id,
      type: doc.type,
      title: doc.title,
      createdAt: doc.created_at.toISOString(),
      currentVersion: doc.current_version,
      version: {
        id: doc.version_id,
        versionNo: doc.version_no,
        sha256: doc.sha256,
        createdAt: doc.version_created_at.toISOString(),
        isCurrent: doc.is_current,
      },
      status: doc.status,
      error:
        doc.status === "failed"
          ? { code: doc.error_code ?? "unknown", message: doc.error_message }
          : null,
      values: await getValues(prisma, doc.version_id),
    };
  });

  app.get("/documents/:id/progress", async (request): Promise<Progress> => {
    const { id } = documentParamsSchema.parse(request.params);
    const progress = await getProgress(prisma, id);
    if (!progress) throw notFound(`Document ${id} not found`);
    return progress;
  });

  // Uploads commit and return 202 at once; the worker parses and extracts.
  // The job is enqueued after the response is sent (enqueue.ts).
  app.post("/documents", async (request, reply): Promise<UploadResponse> => {
    const form = await readUploadForm(request);
    const type = form.fields.type?.trim();
    if (!type) throw badRequest("type_required", "Send the document type in the 'type' field");
    const file = requirePdf(form);

    const { documentId, extractionId } = await createDocument(prisma, pdfs, {
      type,
      title: titleFrom(form.fields.title, file.filename),
      pdf: file.bytes,
    });
    request.enqueueAfterResponse = extractionId;
    return reply.status(202).send(await uploadResponse(documentId));
  });

  app.post("/documents/:id/versions", async (request, reply): Promise<UploadResponse> => {
    const { id } = documentParamsSchema.parse(request.params);
    const file = requirePdf(await readUploadForm(request));
    request.enqueueAfterResponse = await addVersion(prisma, pdfs, id, file.bytes);
    return reply.status(202).send(await uploadResponse(id));
  });

  // Same 202 { document } shape as an upload; status is 'queued' again.
  app.post("/documents/:id/retry", async (request, reply): Promise<UploadResponse> => {
    const { id } = documentParamsSchema.parse(request.params);
    request.enqueueAfterResponse = await retryExtraction(prisma, id);
    return reply.status(202).send(await uploadResponse(id));
  });

  async function uploadResponse(id: string): Promise<UploadResponse> {
    const document = await getSummary(prisma, id);
    if (!document) throw new Error(`document ${id} vanished after commit`);
    return { document };
  }
};
