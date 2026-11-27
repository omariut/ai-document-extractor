// Review write path (ARCHITECTURE.md §6, §7): append-only, current version only.
import type { Review, ReviewRequest } from "@extractor/contracts";
import type { PrismaClient } from "@extractor/db";
import { conflict, notFound } from "./errors.js";
import { lockDocument } from "./locks.js";

/**
 * Appends a review to a value on the document's current version. The document
 * row lock is the one the worker's commit takes, so a review can't land on a
 * version that a concurrent upload has just replaced.
 */
export async function addReview(prisma: PrismaClient, valueId: string, input: ReviewRequest): Promise<Review> {
  return prisma.$transaction(async (tx) => {
    const found = await tx.$queryRaw<{ version_id: string; document_id: string }[]>`
      SELECT v.document_version_id AS version_id, dv.document_id
        FROM extracted_values v
        JOIN document_versions dv ON dv.id = v.document_version_id
       WHERE v.id = ${valueId}::uuid`;
    const value = found[0];
    if (!value) throw notFound(`Value ${valueId} not found`);

    const doc = await lockDocument(tx, value.document_id);
    if (doc?.currentVersionId !== value.version_id) {
      throw conflict("not_current_version", "Only values on the current version can be reviewed");
    }

    const review = await tx.review.create({
      data: {
        valueId,
        action: input.action,
        correctedValue: input.action === "correct" ? input.value : null,
        note: input.action === "correct" ? input.note : null,
      },
    });
    return {
      id: review.id,
      action: review.action,
      correctedValue: review.correctedValue,
      note: review.note,
      carriedFromReviewId: review.carriedFromReviewId,
      createdAt: review.createdAt.toISOString(),
    };
  });
}
