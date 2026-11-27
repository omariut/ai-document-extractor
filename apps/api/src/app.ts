import Fastify, { type FastifyInstance } from "fastify";
import type { HealthResponse } from "@extractor/contracts";

// Builds the app without listening, so tests can use app.inject() with no network.
export function buildApp(options: { logger?: boolean } = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });

  app.get("/health", async (): Promise<HealthResponse> => ({ status: "ok" }));

  return app;
}
