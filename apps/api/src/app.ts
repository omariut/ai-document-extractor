import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import type { HealthResponse } from "@extractor/contracts";
import type { PrismaClient } from "@extractor/db";
import { registerErrorHandlers } from "./errors.js";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export interface AppDeps {
  prisma: PrismaClient;
  logger?: boolean;
}

// Builds the app without listening, so tests can use app.inject() with no network.
// The caller owns the Prisma client's lifecycle (see main.ts).
export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false });

  registerErrorHandlers(app);
  void app.register(multipart, {
    limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 5, fieldSize: 1024 },
  });

  app.get("/health", async (): Promise<HealthResponse> => ({ status: "ok" }));

  return app;
}
