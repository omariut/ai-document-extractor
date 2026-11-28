// Retry write path (ARCHITECTURE.md §4 Failures): a new queued extraction for the
// current version; earlier failed attempts stay as history.
import { Prisma, type PrismaClient } from "@extractor/db";
import { conflict, notFound } from "./errors.js";
import { lockDocument } from "./locks.js";
import { latestExtraction } from "./queries.js";

/**
 * Queues a new extraction if the current version's latest one failed. The row
 * lock serializes retries, so a double click gets one 202 and one 409.
 * Returns the new extraction id.
 */
export async function retryExtraction(prisma: PrismaClient, documentId: string): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const doc = await lockDocument(tx, documentId);
    if (!doc?.currentVersionId) throw notFound(`Document ${documentId} not found`);
    const versionId = doc.currentVersionId;

    const [latest] = await tx.$queryRaw<{ status: string }[]>(latestExtraction(Prisma.sql`${versionId}::uuid`));
    if (latest?.status !== "failed") {
      throw conflict("not_failed", "Only a failed extraction can be retried");
    }
    const extraction = await tx.extraction.create({ data: { documentVersionId: versionId } });
    return extraction.id;
  });
}
