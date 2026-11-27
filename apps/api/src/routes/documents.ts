import type { FastifyPluginAsync } from "fastify";
import {
  documentDetailQuerySchema,
  documentListQuerySchema,
  documentParamsSchema,
  type DocumentDetail,
  type DocumentListResponse,
  type Progress,
} from "@extractor/contracts";
import type { PrismaClient } from "@extractor/db";
import { badRequest, notFound } from "../errors.js";
import {
  decodeCursor,
  encodeCursor,
  getDocumentVersion,
  getProgress,
  getValues,
  listDocuments,
} from "../queries.js";

export const documentRoutes: FastifyPluginAsync<{ prisma: PrismaClient }> = async (
  app,
  { prisma },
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
};
