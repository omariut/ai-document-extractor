// Review write path (ARCHITECTURE.md §6, §7): append-only, current version only.
import type { Review, ReviewRequest } from "@extractor/contracts";
import { checkValue, isDataType } from "@extractor/core";
import type { PrismaClient } from "@extractor/db";
import { badRequest, conflict, notFound } from "./errors.js";
import { lockDocument } from "./locks.js";

/**
 * Appends a review to a value on the document's current version. The document
 * row lock is the one the worker's commit takes, so a review can't land on a
 * version that a concurrent upload has just replaced.
 */
export async function addReview(prisma: PrismaClient, valueId: string, input: ReviewRequest): Promise<Review> {
  return prisma.$transaction(async (tx) => {
    const found = await tx.$queryRaw<{ version_id: string; document_id: string; data_type: string }[]>`
      SELECT v.document_version_id AS version_id, dv.document_id, f.data_type
        FROM extracted_values v
        JOIN document_versions dv ON dv.id = v.document_version_id
        JOIN field_definitions f ON f.id = v.field_definition_id
       WHERE v.id = ${valueId}::uuid`;
    const value = found[0];
    if (!value) throw notFound(`Value ${valueId} not found`);

    // A correction must fit the field's data type; it's stored in the prompt's format.
    let correctedValue: string | null = null;
    if (input.action === "correct") {
      if (!isDataType(value.data_type)) throw new Error(`value ${valueId}: bad data_type ${value.data_type}`);
      const checked = checkValue(value.data_type, input.value);
      if (!checked.ok) throw badRequest("invalid_value", checked.message);
      correctedValue = checked.value;
    }

    const doc = await lockDocument(tx, value.document_id);
    if (doc?.currentVersionId !== value.version_id) {
      throw conflict("not_current_version", "Only values on the current version can be reviewed");
    }

    const review = await tx.review.create({
      data: {
        valueId,
        action: input.action,
        correctedValue,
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
