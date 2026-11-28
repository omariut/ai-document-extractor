// Re-extraction and review carry-over (ARCHITECTURE.md §6, §9): the real invoice
// v1/v2 PDFs, fixed LLM answers, real Postgres.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inject } from "vitest";
import { createPrisma, type PrismaClient } from "@extractor/db";
import { fakeProvider, type FakeReply } from "@extractor/extraction";
import { silentLogger } from "./log.js";
import { processExtraction } from "./process.js";
import { fixture, INVOICE_V1_REPLY, INVOICE_V2_REPLY, newVersion, queuedDocument, testPdfs } from "./test/helpers.js";

let prisma: PrismaClient;
let v1Pdf: Buffer;
let v2Pdf: Buffer;

beforeAll(async () => {
  prisma = createPrisma(inject("databaseUrl"));
  v1Pdf = await fixture("invoice-001.pdf");
  v2Pdf = await fixture("invoice-001.v2.pdf");
});
afterAll(async () => {
  await prisma.$disconnect();
});

const run = async (extractionId: string, reply: FakeReply) => {
  const deps = { prisma, pdfs: testPdfs(), provider: () => fakeProvider(reply), workerId: "test-worker", log: silentLogger };
  expect(await processExtraction(deps, extractionId)).toBe("extracted");
};

/** The version's values by field key, each with its reviews (oldest first). */
async function valuesByKey(versionId: string) {
  const rows = await prisma.extractedValue.findMany({
    where: { documentVersionId: versionId },
    include: { field: true, reviews: { orderBy: { createdAt: "asc" } } },
  });
  return Object.fromEntries(rows.map((v) => [v.field.fieldKey, v]));
}

/** v1 uploaded and extracted. */
async function extractedV1() {
  const { documentId, versionId, extractionId } = await queuedDocument(prisma, v1Pdf);
  await run(extractionId, INVOICE_V1_REPLY);
  return { documentId, versionId, values: await valuesByKey(versionId) };
}

const approve = (valueId: string) => prisma.review.create({ data: { valueId, action: "approve" } });

describe("carry-over", () => {
  it("invoice v1 → v2: 3 unchanged keep their reviews, 2 changed go back to pending", async () => {
    const v1 = await extractedV1();
    expect(Object.values(v1.values).every((v) => v.changeKind === "new" && v.previousValueId === null)).toBe(true);

    // The reviewer handles v1: four approvals and one correction.
    const invoiceReview = await approve(v1.values.invoice_number!.id);
    const vendorReview = await prisma.review.create({
      data: {
        valueId: v1.values.vendor_name!.id,
        action: "correct",
        correctedValue: "Meridian Office Supplies, LLC",
        note: "Legal name has a comma",
      },
    });
    const issueReview = await approve(v1.values.issue_date!.id);
    await approve(v1.values.due_date!.id);
    await approve(v1.values.total_amount!.id);

    const v2 = await newVersion(prisma, v1.documentId, v2Pdf);
    await run(v2.extractionId, INVOICE_V2_REPLY);
    const values = await valuesByKey(v2.versionId);

    const kinds = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.changeKind]));
    expect(kinds).toEqual({
      invoice_number: "unchanged",
      vendor_name: "unchanged",
      issue_date: "unchanged",
      due_date: "changed",
      total_amount: "changed",
    });
    // Every v2 value links to the same field's v1 value, so the UI can show what changed.
    for (const [key, value] of Object.entries(values)) expect(value.previousValueId).toBe(v1.values[key]!.id);

    // Unchanged: the review is copied (action, corrected value and note) and points at the original.
    expect(values.invoice_number!.reviews).toEqual([
      expect.objectContaining({ action: "approve", correctedValue: null, carriedFromReviewId: invoiceReview.id }),
    ]);
    expect(values.vendor_name!.reviews).toEqual([
      expect.objectContaining({
        action: "correct",
        correctedValue: "Meridian Office Supplies, LLC",
        note: "Legal name has a comma",
        carriedFromReviewId: vendorReview.id,
      }),
    ]);
    expect(values.issue_date!.reviews).toEqual([expect.objectContaining({ carriedFromReviewId: issueReview.id })]);
    // Changed: pending, even though v1 had approvals.
    expect(values.due_date!.reviews).toEqual([]);
    expect(values.total_amount!.reviews).toEqual([]);

    // Nothing on v1 was touched.
    const v1After = await valuesByKey(v1.versionId);
    expect(Object.values(v1After).map((v) => v.reviews.length)).toEqual([1, 1, 1, 1, 1]);
    expect(v1After.vendor_name!.reviews[0]!.carriedFromReviewId).toBeNull();
  });

  it("carries only the latest review: a later correction wins over an earlier approval", async () => {
    const v1 = await extractedV1();
    const valueId = v1.values.invoice_number!.id;
    await approve(valueId);
    const latest = await prisma.review.create({
      data: { valueId, action: "correct", correctedValue: "INV-2025-0847-A", createdAt: new Date(Date.now() + 1000) },
    });

    const v2 = await newVersion(prisma, v1.documentId, v2Pdf);
    await run(v2.extractionId, INVOICE_V2_REPLY);

    expect((await valuesByKey(v2.versionId)).invoice_number!.reviews).toEqual([
      expect.objectContaining({ action: "correct", correctedValue: "INV-2025-0847-A", carriedFromReviewId: latest.id }),
    ]);
  });

  it("chains across versions: v3 carries v2's carried review and v2's new review", async () => {
    const v1 = await extractedV1();
    await approve(v1.values.invoice_number!.id);

    const v2 = await newVersion(prisma, v1.documentId, v2Pdf);
    await run(v2.extractionId, INVOICE_V2_REPLY);
    const v2Values = await valuesByKey(v2.versionId);
    const carriedOnV2 = v2Values.invoice_number!.reviews[0]!;
    const dueOnV2 = await approve(v2Values.due_date!.id); // the reviewer approves the changed value on v2

    // v3 is the same PDF as v2: everything is unchanged against v2.
    const v3 = await newVersion(prisma, v1.documentId, v2Pdf);
    await run(v3.extractionId, INVOICE_V2_REPLY);
    const v3Values = await valuesByKey(v3.versionId);

    expect(Object.values(v3Values).every((v) => v.changeKind === "unchanged")).toBe(true);
    for (const [key, value] of Object.entries(v3Values)) expect(value.previousValueId).toBe(v2Values[key]!.id);
    expect(v3Values.invoice_number!.reviews).toEqual([expect.objectContaining({ carriedFromReviewId: carriedOnV2.id })]);
    expect(v3Values.due_date!.reviews).toEqual([expect.objectContaining({ carriedFromReviewId: dueOnV2.id })]);
    expect(v3Values.total_amount!.reviews).toEqual([]); // never reviewed on v2
  });

  it("skips a superseded version: the baseline is the latest extracted one", async () => {
    const v1 = await extractedV1();
    const v1Review = await approve(v1.values.invoice_number!.id);

    const v2 = await newVersion(prisma, v1.documentId, v2Pdf);
    const v3 = await newVersion(prisma, v1.documentId, v2Pdf); // arrives before v2 is extracted
    expect(await prisma.extraction.findUniqueOrThrow({ where: { id: v2.extractionId } })).toMatchObject({
      status: "superseded",
    });

    await run(v3.extractionId, INVOICE_V2_REPLY);
    const values = await valuesByKey(v3.versionId);

    for (const [key, value] of Object.entries(values)) expect(value.previousValueId).toBe(v1.values[key]!.id);
    expect(values.invoice_number!.reviews).toEqual([expect.objectContaining({ carriedFromReviewId: v1Review.id })]);
    expect(values.due_date!.changeKind).toBe("changed");
  });

  it("never carries a review from a gap", async () => {
    const { documentId, versionId, extractionId } = await queuedDocument(prisma, v1Pdf);
    const reply = JSON.parse(INVOICE_V1_REPLY.text) as Record<string, unknown>;
    reply.issue_date = { value: "", evidence: "", not_found_reason: "Missed it." };
    await run(extractionId, { ...INVOICE_V1_REPLY, text: JSON.stringify(reply) });
    const gap = (await valuesByKey(versionId)).issue_date!;
    expect(gap.value).toBeNull();
    await prisma.review.create({ data: { valueId: gap.id, action: "correct", correctedValue: "2025-09-14" } });

    const v2 = await newVersion(prisma, documentId, v2Pdf);
    await run(v2.extractionId, INVOICE_V2_REPLY);

    expect((await valuesByKey(v2.versionId)).issue_date).toMatchObject({
      changeKind: "changed",
      previousValueId: gap.id,
      reviews: [],
    });
  });
});
