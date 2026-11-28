import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  documentDetailSchema,
  errorResponseSchema,
  reviewResponseSchema,
  uploadResponseSchema,
} from "@extractor/contracts";
import {
  fieldIds,
  insertDocument,
  insertExtraction,
  insertValue,
  insertVersion,
  testApp,
  type TestApp,
} from "./test/helpers.js";

let t: TestApp;
let fields: Record<string, string>;
beforeAll(async () => {
  t = await testApp();
  fields = await fieldIds(t.prisma, "invoice");
});
afterAll(() => t.close());

type Res = Awaited<ReturnType<TestApp["app"]["inject"]>>;

async function expectError(res: Res, status: number, code: string) {
  expect(res.statusCode).toBe(status);
  expect(errorResponseSchema.parse(res.json()).error.code).toBe(code);
}

const review = (valueId: string, payload: object) =>
  t.app.inject({ method: "POST", url: `/values/${valueId}/review`, payload });
const retry = (documentId: string) => t.app.inject({ method: "POST", url: `/documents/${documentId}/retry` });

/** An extracted document with one value on version 1. */
async function extractedDocument(value = "1250.00 USD") {
  const documentId = await insertDocument(t.prisma);
  const versionId = await insertVersion(t.prisma, documentId, 1);
  const extractionId = await insertExtraction(t.prisma, versionId, "extracted");
  const valueId = await insertValue(t.prisma, {
    versionId,
    extractionId,
    fieldId: fields.total_amount!,
    value,
  });
  return { documentId, versionId, valueId };
}

async function valueInDetail(documentId: string, valueId: string) {
  const res = await t.app.inject({ url: `/documents/${documentId}` });
  return documentDetailSchema.parse(res.json()).values.find((v) => v.id === valueId)!;
}

const reviewCount = (valueId: string) => t.prisma.review.count({ where: { valueId } });

// ── POST /values/:id/review ───────────────────────────────────────────────────

describe("POST /values/:id/review", () => {
  it("approves a value", async () => {
    const { documentId, valueId } = await extractedDocument();

    const res = await review(valueId, { action: "approve" });
    expect(res.statusCode).toBe(201);
    expect(reviewResponseSchema.parse(res.json()).review).toMatchObject({
      action: "approve",
      correctedValue: null,
      note: null,
      carriedFromReviewId: null,
    });

    expect(await valueInDetail(documentId, valueId)).toMatchObject({
      reviewState: "approved",
      currentValue: "1250.00 USD",
    });
  });

  it("corrects a value with a note, and appends later reviews without editing it", async () => {
    const { documentId, valueId } = await extractedDocument();

    const res = await review(valueId, { action: "correct", value: " 1240.00 USD ", note: "total on page 2" });
    expect(res.statusCode).toBe(201);
    const correction = reviewResponseSchema.parse(res.json()).review;
    expect(correction).toMatchObject({ action: "correct", correctedValue: "1240.00 USD", note: "total on page 2" });

    expect(await valueInDetail(documentId, valueId)).toMatchObject({
      reviewState: "corrected",
      value: "1250.00 USD", // the extraction itself is never changed
      currentValue: "1240.00 USD",
      latestReview: { id: correction.id, note: "total on page 2" },
    });

    // A later approve is a new row; the correction stays as it was.
    expect((await review(valueId, { action: "approve" })).statusCode).toBe(201);
    const rows = await t.prisma.review.findMany({ where: { valueId }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.action)).toEqual(["correct", "approve"]);
    expect(rows[0]).toMatchObject({ id: correction.id, correctedValue: "1240.00 USD", note: "total on page 2" });
    expect((await valueInDetail(documentId, valueId)).reviewState).toBe("approved");
  });

  it("rejects a correction without a value", async () => {
    const { valueId } = await extractedDocument();

    await expectError(await review(valueId, { action: "correct", note: "no value" }), 400, "validation_error");
    await expectError(await review(valueId, { action: "correct", value: "   " }), 400, "validation_error");
    await expectError(await review(valueId, { action: "reject" }), 400, "validation_error");
    expect(await reviewCount(valueId)).toBe(0);
  });

  it("rejects a correction that doesn't fit the field's data type, and stores valid ones in the prompt's format", async () => {
    const { documentId, valueId } = await extractedDocument(); // total_amount is money

    const bad = await review(valueId, { action: "correct", value: "about twelve hundred" });
    await expectError(bad, 400, "invalid_value");
    expect(errorResponseSchema.parse(bad.json()).error.message).toContain("1250.00 USD");
    expect(await reviewCount(valueId)).toBe(0);

    expect((await review(valueId, { action: "correct", value: "1,240.00 usd" })).statusCode).toBe(201);
    expect((await valueInDetail(documentId, valueId)).currentValue).toBe("1240.00 USD");
  });

  it("refuses to review a value on an older version", async () => {
    const { documentId, valueId } = await extractedDocument();
    const v2 = await insertVersion(t.prisma, documentId, 2);
    await insertExtraction(t.prisma, v2, "queued");

    await expectError(await review(valueId, { action: "approve" }), 409, "not_current_version");
    await expectError(
      await review(valueId, { action: "correct", value: "1.00 USD" }),
      409,
      "not_current_version",
    );
    expect(await reviewCount(valueId)).toBe(0);
  });

  it("returns 404 for an unknown value", async () => {
    await expectError(
      await review("00000000-0000-4000-8000-000000000000", { action: "approve" }),
      404,
      "not_found",
    );
  });
});

// ── POST /documents/:id/retry ─────────────────────────────────────────────────

describe("POST /documents/:id/retry", () => {
  async function failedDocument() {
    const documentId = await insertDocument(t.prisma);
    const versionId = await insertVersion(t.prisma, documentId, 1);
    const failedId = await insertExtraction(t.prisma, versionId, "failed", {
      code: "llm_error",
      message: "upstream 500",
    });
    return { documentId, versionId, failedId };
  }

  const extractionsOf = (versionId: string) =>
    t.prisma.extraction.findMany({ where: { documentVersionId: versionId }, orderBy: { createdAt: "asc" } });

  it("queues a new extraction for a failed document and keeps the failed one", async () => {
    const { documentId, versionId, failedId } = await failedDocument();

    const res = await retry(documentId);
    expect(res.statusCode).toBe(202);
    expect(uploadResponseSchema.parse(res.json()).document).toMatchObject({ id: documentId, status: "queued" });

    const extractions = await extractionsOf(versionId);
    expect(extractions).toEqual([
      expect.objectContaining({ id: failedId, status: "failed", errorCode: "llm_error" }),
      expect.objectContaining({ status: "queued", attempt: 0 }),
    ]);
  });

  it("refuses a second retry once the first is queued", async () => {
    const { documentId, versionId } = await failedDocument();

    expect((await retry(documentId)).statusCode).toBe(202);
    await expectError(await retry(documentId), 409, "not_failed");
    expect(await extractionsOf(versionId)).toHaveLength(2);
  });

  it.each(["extracted", "queued", "extracting"] as const)("refuses to retry a %s document", async (status) => {
    const documentId = await insertDocument(t.prisma);
    const versionId = await insertVersion(t.prisma, documentId, 1);
    await insertExtraction(t.prisma, versionId, status);

    await expectError(await retry(documentId), 409, "not_failed");
    expect(await extractionsOf(versionId)).toHaveLength(1);
  });

  it("only looks at the current version", async () => {
    // v1 failed, then v2 was uploaded and is queued: nothing to retry.
    const { documentId, versionId: v1 } = await failedDocument();
    const v2 = await insertVersion(t.prisma, documentId, 2);
    await insertExtraction(t.prisma, v2, "queued");

    await expectError(await retry(documentId), 409, "not_failed");
    expect(await extractionsOf(v1)).toHaveLength(1);
  });

  it("returns 404 for an unknown document", async () => {
    await expectError(await retry("00000000-0000-4000-8000-000000000000"), 404, "not_found");
  });
});
