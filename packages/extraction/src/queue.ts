// The BullMQ queue shared by the API (producer) and the worker (consumer).
// Redis only carries { extractionId }; Postgres holds everything else (ARCHITECTURE.md §4).
import { Queue, type ConnectionOptions } from "bullmq";
import { z } from "zod";

export const EXTRACTION_QUEUE = "extractions";

export const extractionJobSchema = z.object({ extractionId: z.uuid() });
export type ExtractionJob = z.infer<typeof extractionJobSchema>;

/**
 * Producer connection: fail fast instead of buffering commands while Redis is
 * down. A failed enqueue loses nothing, because the reconciler re-sends every
 * queued extraction from Postgres.
 */
export const producerConnection = (redisUrl: string): ConnectionOptions => ({
  url: redisUrl,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
});

/** Worker connection: BullMQ needs blocking commands to wait indefinitely. */
export const workerConnection = (redisUrl: string): ConnectionOptions => ({
  url: redisUrl,
  maxRetriesPerRequest: null,
});

export function createExtractionQueue(connection: ConnectionOptions): Queue<ExtractionJob> {
  return new Queue<ExtractionJob>(EXTRACTION_QUEUE, {
    connection,
    // Postgres owns retries (attempt counter + reconciler); BullMQ only delivers.
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
  });
}

/** `jobId = extractionId`, so adding the same extraction twice is a no-op while the job exists. */
export async function enqueueExtraction(queue: Queue<ExtractionJob>, extractionId: string): Promise<void> {
  await queue.add("extract", { extractionId }, { jobId: extractionId });
}
