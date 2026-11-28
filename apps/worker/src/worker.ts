// The BullMQ consumer plus the reconciler loop, wired together so main.ts and the
// integration tests start exactly the same thing.
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import type { PdfStore, PrismaClient } from "@extractor/db";
import {
  createExtractionQueue,
  EXTRACTION_QUEUE,
  extractionJobSchema,
  producerConnection,
  workerConnection,
  type ExtractionJob,
  type LlmProvider,
} from "@extractor/extraction";
import { Worker } from "bullmq";
import type { Logger } from "./log.js";
import { processExtraction } from "./process.js";
import { reconcile, RECONCILE_EVERY_MS, type ReconcileResult } from "./reconciler.js";

export interface WorkerOptions {
  prisma: PrismaClient;
  pdfs: PdfStore;
  redisUrl: string;
  provider: () => LlmProvider;
  log: Logger;
  concurrency?: number;
  reconcileEveryMs?: number;
  leaseSeconds?: number;
  renewEveryMs?: number;
  maxAttempts?: number;
  queuedGraceSeconds?: number;
}

export interface RunningWorker {
  workerId: string;
  reconcileNow(): Promise<ReconcileResult | null>;
  /** Stops taking jobs, waits for active ones, stops the reconciler, closes Redis. */
  stop(): Promise<void>;
}

export function startWorker(opts: WorkerOptions): RunningWorker {
  const { prisma, log } = opts;
  const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  // Fails fast while Redis is down; the next reconcile pass catches up.
  const queue = createExtractionQueue(producerConnection(opts.redisUrl));
  queue.on("error", (error) => log.warn("queue redis error", { error: String(error) }));

  const worker = new Worker<ExtractionJob>(
    EXTRACTION_QUEUE,
    async (job) => {
      const { extractionId } = extractionJobSchema.parse(job.data);
      await processExtraction(
        {
          prisma,
          pdfs: opts.pdfs,
          provider: opts.provider,
          workerId,
          log,
          leaseSeconds: opts.leaseSeconds,
          renewEveryMs: opts.renewEveryMs,
        },
        extractionId,
      );
    },
    { connection: workerConnection(opts.redisUrl), concurrency: opts.concurrency ?? 2 },
  );
  worker.on("error", (error) => log.warn("worker redis error", { error: String(error) }));
  worker.on("failed", (job, error) =>
    log.error("job crashed; the lease will expire and the reconciler requeues it", {
      extractionId: job?.data.extractionId,
      error: String(error),
    }),
  );

  // One pass at a time; a slow pass (Postgres or Redis down) just delays the next.
  let running: Promise<ReconcileResult | null> | null = null;
  const reconcileNow = (): Promise<ReconcileResult | null> => {
    running ??= reconcile({
      prisma,
      queue,
      maxAttempts: opts.maxAttempts,
      queuedGraceSeconds: opts.queuedGraceSeconds,
    })
      .then((result) => {
        if (result.requeued.length || result.workerLost.length || result.enqueued.length) {
          log.info("reconciled", { ...result });
        }
        return result;
      })
      .catch((error: unknown) => {
        log.warn("reconcile failed; retrying next tick", { error: String(error) });
        return null;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
  void reconcileNow(); // on boot
  const timer = setInterval(() => void reconcileNow(), opts.reconcileEveryMs ?? RECONCILE_EVERY_MS);

  log.info("worker started", { workerId });
  return {
    workerId,
    reconcileNow,
    async stop() {
      clearInterval(timer);
      await worker.close();
      await running;
      await queue.close();
    },
  };
}
