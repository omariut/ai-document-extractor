import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  documentDetailSchema,
  documentListResponseSchema,
  documentTypesResponseSchema,
  errorResponseSchema,
  progressSchema,
  type DocumentDetail,
  type DocumentSummary,
  type ExtractedValue,
} from "@extractor/contracts";
import {
  fieldIds,
  insertDocument,
  insertExtraction,
  insertReview,
  insertValue,
  insertVersion,
  testApp,
  type TestApp,
} from "./test/helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await testApp();
});
afterAll(() => t.close());

const get = (url: string) => t.app.inject({ method: "GET", url });

async function getDetail(url: string): Promise<DocumentDetail> {
  const res = await get(url);
  expect(res.statusCode).toBe(200);
  return documentDetailSchema.parse(res.json());
}

async function listAll(limit: number): Promise<DocumentSummary[]> {
  const items: DocumentSummary[] = [];
  let cursor: string | null = null;
  do {
    const res = await get(`/documents?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`);
    expect(res.statusCode).toBe(200);
    const page = documentListResponseSchema.parse(res.json());
    expect(page.items.length).toBeLessThanOrEqual(limit);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

async function expectError(url: string, status: number, code: string): Promise<void> {
  const res = await get(url);
  expect(res.statusCode).toBe(status);
  expect(errorResponseSchema.parse(res.json()).error.code).toBe(code);
}

// ── GET /document-types ───────────────────────────────────────────────────────

describe("GET /document-types", () => {
  beforeAll(async () => {
    await t.prisma.documentType.create({
      data: {
        key: "test_type",
        name: "Test type",
        fields: {
          create: [
            { fieldKey: "kept", dataType: "string", label: "Kept", position: 0 },
            {
              fieldKey: "retired",
              dataType: "string",
              label: "Retired",
              position: 1,
              deprecatedAt: new Date(),
            },
          ],
        },
      },
    });
  });

  it("lists seeded types with fields in fixture order", async () => {
    const res = await get("/document-types");
    expect(res.statusCode).toBe(200);
    const { items } = documentTypesResponseSchema.parse(res.json());
    const byKey = new Map(items.map((i) => [i.key, i]));

    expect([...byKey.keys()]).toEqual(expect.arrayContaining(["invoice", "lease", "market_report"]));
    expect(byKey.get("invoice")?.fields.map((f) => [f.key, f.dataType])).toEqual([
      ["invoice_number", "string"],
      ["issue_date", "date"],
      ["due_date", "date"],
      ["vendor_name", "string"],
      ["total_amount", "money"],
    ]);
  });

  it("leaves out deprecated fields", async () => {
    const { items } = documentTypesResponseSchema.parse((await get("/document-types")).json());
    expect(items.find((i) => i.key === "test_type")?.fields.map((f) => f.key)).toEqual(["kept"]);
  });
});

// ── GET /documents ────────────────────────────────────────────────────────────

describe("GET /documents", () => {
  it("lists the 3 seeded documents as queued v1 with zero progress", async () => {
    const seeded = await t.prisma.document.findMany({
      where: { externalId: { in: ["doc-invoice-001", "doc-lease-001", "doc-report-001"] } },
    });
    expect(seeded).toHaveLength(3);

    const items = await listAll(100);
    for (const doc of seeded) {
      expect(items.find((i) => i.id === doc.id)).toMatchObject({
        type: doc.documentType,
        title: doc.title,
        currentVersion: 1,
        status: "queued",
        progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, gaps: 0 },
      });
    }
  });

  it("pages through ties and microsecond gaps without skipping or repeating", async () => {
    // All five share one millisecond, so a millisecond cursor would break here.
    const tie = "2000-01-01 00:00:00.000001+00";
    const ids = {
      tied: await Promise.all([1, 2, 3].map(async () => {
        const id = await insertDocument(t.prisma, { title: "tied", createdAt: tie });
        await insertExtraction(t.prisma, await insertVersion(t.prisma, id, 1), "queued");
        return id;
      })),
      plus1: await insertDocument(t.prisma, { title: "+1us", createdAt: "2000-01-01 00:00:00.000002+00" }),
      plus2: await insertDocument(t.prisma, { title: "+2us", createdAt: "2000-01-01 00:00:00.000003+00" }),
    };
    for (const id of [ids.plus1, ids.plus2]) {
      await insertExtraction(t.prisma, await insertVersion(t.prisma, id, 1), "queued");
    }

    const onePage = await listAll(100);
    const walked = await listAll(2);
    expect(walked.map((i) => i.id)).toEqual(onePage.map((i) => i.id));
    expect(new Set(walked.map((i) => i.id)).size).toBe(walked.length);

    // Newest first, ties broken by id descending. These are the oldest rows, so they come last.
    const expected = [ids.plus2, ids.plus1, ...[...ids.tied].sort().reverse()];
    expect(walked.slice(-5).map((i) => i.id)).toEqual(expected);
  });

  it("rejects a bad cursor or limit", async () => {
    await expectError("/documents?cursor=junk", 400, "invalid_cursor");
    await expectError("/documents?limit=0", 400, "validation_error");
    await expectError("/documents?limit=101", 400, "validation_error");
  });
});

// ── GET /documents/:id and /progress ──────────────────────────────────────────

describe("GET /documents/:id", () => {
  // An invoice re-extracted once. v1 lacks vendor_name (a field added later).
  // v2 holds one value of each kind:
  //   invoice_number  unchanged + carried review   → carried_over
  //   issue_date      changed, v1 was approved     → pending, previous filled
  //   due_date        changed to a gap             → pending, gap
  //   vendor_name     new                          → pending, no previous
  //   total_amount    unchanged, approved then corrected on v2 → corrected
  let docId: string;
  let v1Values: Record<string, string>;

  beforeAll(async () => {
    const f = await fieldIds(t.prisma, "invoice");
    docId = await insertDocument(t.prisma, { title: "Scenario invoice" });

    const v1 = await insertVersion(t.prisma, docId, 1);
    const e1 = await insertExtraction(t.prisma, v1, "extracted");
    const v1Data: Record<string, string> = {
      invoice_number: "INV-1",
      issue_date: "2026-01-01",
      due_date: "2026-02-01",
      total_amount: "100.00 USD",
    };
    v1Values = {};
    const v1Reviews: Record<string, string> = {};
    for (const [key, value] of Object.entries(v1Data)) {
      v1Values[key] = await insertValue(t.prisma, {
        versionId: v1, extractionId: e1, fieldId: f[key]!, value,
      });
      v1Reviews[key] = await insertReview(t.prisma, { valueId: v1Values[key]!, action: "approve" });
    }

    const v2 = await insertVersion(t.prisma, docId, 2);
    const e2 = await insertExtraction(t.prisma, v2, "extracted");
    const invoiceNumber = await insertValue(t.prisma, {
      versionId: v2, extractionId: e2, fieldId: f.invoice_number!, value: "INV-1",
      changeKind: "unchanged", previousValueId: v1Values.invoice_number,
    });
    await insertReview(t.prisma, {
      valueId: invoiceNumber, action: "approve", carriedFromReviewId: v1Reviews.invoice_number,
    });
    await insertValue(t.prisma, {
      versionId: v2, extractionId: e2, fieldId: f.issue_date!, value: "2026-01-05",
      changeKind: "changed", previousValueId: v1Values.issue_date,
    });
    await insertValue(t.prisma, {
      versionId: v2, extractionId: e2, fieldId: f.due_date!, value: null,
      changeKind: "changed", previousValueId: v1Values.due_date,
    });
    await insertValue(t.prisma, {
      versionId: v2, extractionId: e2, fieldId: f.vendor_name!, value: "Meridian",
    });
    const total = await insertValue(t.prisma, {
      versionId: v2, extractionId: e2, fieldId: f.total_amount!, value: "100.00 USD",
      changeKind: "unchanged", previousValueId: v1Values.total_amount,
    });
    await insertReview(t.prisma, { valueId: total, action: "approve", createdAt: new Date(Date.now() - 60_000) });
    await insertReview(t.prisma, {
      valueId: total, action: "correct", correctedValue: "120.00 USD", note: "credit note", createdAt: new Date(),
    });
  });

  const byField = (d: DocumentDetail) =>
    Object.fromEntries(d.values.map((v) => [v.fieldKey, v])) as Record<string, ExtractedValue>;

  it("returns the current version's values in field order with derived states", async () => {
    const d = await getDetail(`/documents/${docId}`);
    expect(d).toMatchObject({
      currentVersion: 2,
      version: { versionNo: 2, isCurrent: true },
      status: "extracted",
      error: null,
    });
    expect(d.values.map((v) => v.fieldKey)).toEqual([
      "invoice_number", "issue_date", "due_date", "vendor_name", "total_amount",
    ]);

    const v = byField(d);
    expect(v.invoice_number).toMatchObject({
      reviewState: "carried_over", changeKind: "unchanged", currentValue: "INV-1",
      latestReview: { action: "approve" },
      previous: { id: v1Values.invoice_number, value: "INV-1", latestReview: { action: "approve" } },
    });
    expect(v.invoice_number!.latestReview!.carriedFromReviewId).not.toBeNull();

    expect(v.issue_date).toMatchObject({
      reviewState: "pending", changeKind: "changed", value: "2026-01-05", latestReview: null,
      previous: { value: "2026-01-01", latestReview: { action: "approve", carriedFromReviewId: null } },
    });

    expect(v.due_date).toMatchObject({
      reviewState: "pending", value: null, currentValue: null, gapReason: "not_found",
      evidence: null, evidenceStart: null, previous: { value: "2026-02-01" },
    });

    expect(v.vendor_name).toMatchObject({
      reviewState: "pending", changeKind: "new", previous: null, gapReason: null,
      evidence: "evidence for Meridian", evidenceStart: 0, evidenceEnd: 10,
    });

    expect(v.total_amount).toMatchObject({
      reviewState: "corrected", value: "100.00 USD", currentValue: "120.00 USD",
      latestReview: { action: "correct", correctedValue: "120.00 USD", note: "credit note" },
    });
  });

  it("returns an older version with its own values", async () => {
    const d = await getDetail(`/documents/${docId}?version=1`);
    expect(d).toMatchObject({ currentVersion: 2, version: { versionNo: 1, isCurrent: false }, status: "extracted" });
    expect(d.values.map((v) => v.fieldKey)).toEqual(["invoice_number", "issue_date", "due_date", "total_amount"]);
    expect(d.values.every((v) => v.reviewState === "approved")).toBe(true);
  });

  it("reports progress for the current version, matching the list", async () => {
    const res = await get(`/documents/${docId}/progress`);
    expect(res.statusCode).toBe(200);
    const progress = progressSchema.parse(res.json());
    expect(progress).toEqual({ pending: 3, approved: 0, corrected: 1, carriedOver: 1, gaps: 1 });

    const listed = (await listAll(100)).find((i) => i.id === docId);
    expect(listed).toMatchObject({ currentVersion: 2, status: "extracted", progress });
  });

  it("returns a seeded queued document with no values and no error", async () => {
    const seeded = await t.prisma.document.findUniqueOrThrow({ where: { externalId: "doc-lease-001" } });
    const d = await getDetail(`/documents/${seeded.id}`);
    expect(d).toMatchObject({ status: "queued", error: null, values: [], version: { versionNo: 1 } });
  });

  it("shows the error of a failed extraction, and clears it once a retry is queued", async () => {
    const id = await insertDocument(t.prisma, { type: "lease", title: "Failing lease" });
    const v1 = await insertVersion(t.prisma, id, 1);
    await insertExtraction(t.prisma, v1, "failed", { code: "llm_error", message: "upstream 529" });

    const failed = await getDetail(`/documents/${id}`);
    expect(failed).toMatchObject({ status: "failed", error: { code: "llm_error", message: "upstream 529" } });

    await insertExtraction(t.prisma, v1, "queued");
    expect(await getDetail(`/documents/${id}`)).toMatchObject({ status: "queued", error: null });
  });

  it("returns 404 for an unknown document or version, 400 for a bad id", async () => {
    await expectError("/documents/00000000-0000-0000-0000-000000000000", 404, "not_found");
    await expectError(`/documents/${docId}?version=9`, 404, "not_found");
    await expectError("/documents/not-a-uuid", 400, "validation_error");
    await expectError("/documents/00000000-0000-0000-0000-000000000000/progress", 404, "not_found");
  });
});
