// Re-derives Redis from Postgres (ARCHITECTURE.md §4 Reconciler). Runs on boot and
// every 30 s, so a lost job, a FLUSHALL or a dead worker all settle on their own.
import type { PrismaClient } from "@extractor/db";
import { enqueueExtraction, type ExtractionJob } from "@extractor/extraction";
import type { Queue } from "bullmq";

export interface ReconcileDeps {
  prisma: PrismaClient;
  queue: Queue<ExtractionJob>;
  maxAttempts?: number;
  /** A queued row younger than this is left alone: its upload is still enqueueing it. */
  queuedGraceSeconds?: number;
}

export interface ReconcileResult {
  requeued: string[]; // expired lease, attempts left → queued
  workerLost: string[]; // expired lease, out of attempts → failed
  enqueued: string[]; // queued with no BullMQ job → job added
}

export const MAX_ATTEMPTS = 3;
export const RECONCILE_EVERY_MS = 30_000;

export async function reconcile(deps: ReconcileDeps): Promise<ReconcileResult> {
  const { prisma, queue } = deps;
  const maxAttempts = deps.maxAttempts ?? MAX_ATTEMPTS;
  const grace = deps.queuedGraceSeconds ?? 10;

  // 1. Dead workers. The status guard makes this safe against a worker that renews
  //    or commits at the same moment: only one of the two updates can match.
  const requeued = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE extractions SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL
     WHERE status = 'extracting' AND lease_expires_at < now() AND attempt < ${maxAttempts}
    RETURNING id`;
  const workerLost = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE extractions
       SET status = 'failed', error_code = 'worker_lost', finished_at = now(),
           error_message = 'The worker stopped responding ' || attempt || ' times; retry to try again.'
     WHERE status = 'extracting' AND lease_expires_at < now() AND attempt >= ${maxAttempts}
    RETURNING id`;

  // 2. Lost jobs, including the rows requeued above (their created_at is older than
  //    the grace). A job that still exists (waiting, or a dead worker's stalled job
  //    that BullMQ will redeliver) is left alone; jobs are removed once they finish.
  const queued = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM extractions
     WHERE status = 'queued' AND created_at < now() - make_interval(secs => ${grace})
     ORDER BY created_at`;
  const enqueued: string[] = [];
  for (const { id } of queued) {
    if (await queue.getJob(id)) continue;
    await enqueueExtraction(queue, id);
    enqueued.push(id);
  }

  return {
    requeued: requeued.map((r) => r.id),
    workerLost: workerLost.map((r) => r.id),
    enqueued,
  };
}
