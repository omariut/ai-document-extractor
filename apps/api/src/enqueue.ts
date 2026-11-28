// Best-effort delivery after commit (ARCHITECTURE.md §4 Upload, step 2).
// A route sets `request.enqueueAfterResponse` once its transaction has committed;
// the job is added only after the response is sent, so the client never waits on
// Redis. If the add fails, the queued row is still the intent and the worker's
// reconciler delivers it.
import type { FastifyInstance } from "fastify";

export type Enqueue = (extractionId: string) => Promise<void>;

declare module "fastify" {
  interface FastifyRequest {
    enqueueAfterResponse: string | null;
  }
}

export function registerEnqueueAfterResponse(app: FastifyInstance, enqueue: Enqueue): void {
  app.decorateRequest("enqueueAfterResponse", null);
  app.addHook("onResponse", async (request) => {
    const extractionId = request.enqueueAfterResponse;
    if (!extractionId) return;
    try {
      await enqueue(extractionId);
    } catch (error) {
      request.log.warn({ err: error, extractionId }, "enqueue failed; the reconciler will deliver it");
    }
  });
}
