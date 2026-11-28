import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import type { HealthResponse } from "@extractor/contracts";
import type { PdfStore, PrismaClient } from "@extractor/db";
import { registerEnqueueAfterResponse, type Enqueue } from "./enqueue.js";
import { registerErrorHandlers } from "./errors.js";
import { documentTypeRoutes } from "./routes/document-types.js";
import { documentRoutes } from "./routes/documents.js";
import { valueRoutes } from "./routes/values.js";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export interface AppDeps {
  prisma: PrismaClient;
  /** Where uploaded PDF bytes go (a Docker volume in compose). */
  pdfs: PdfStore;
  /** Adds the BullMQ job for a committed extraction. Defaults to a no-op (tests, reconciler delivers). */
  enqueue?: Enqueue;
  logger?: boolean;
}

// Builds the app without listening, so tests can use app.inject() with no network.
// The caller owns the Prisma client's lifecycle (see main.ts).
export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false });

  registerErrorHandlers(app);
  registerEnqueueAfterResponse(app, deps.enqueue ?? (async () => {}));
  void app.register(multipart, {
    limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 5, fieldSize: 1024 },
  });

  app.get("/health", async (): Promise<HealthResponse> => ({ status: "ok" }));
  void app.register(documentTypeRoutes, { prisma: deps.prisma });
  void app.register(documentRoutes, { prisma: deps.prisma, pdfs: deps.pdfs });
  void app.register(valueRoutes, { prisma: deps.prisma });

  return app;
}
