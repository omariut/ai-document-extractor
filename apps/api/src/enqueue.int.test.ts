// Upload, new version and retry enqueue the committed extraction after the 202
// (ARCHITECTURE.md §4). A failing enqueue never fails the request.
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadResponseSchema } from "@extractor/contracts";
import { insertDocument, insertExtraction, insertVersion, testApp, type TestApp } from "./test/helpers.js";

const fixture = (name: string) =>
  readFile(new URL(`../../../fixtures/documents/${name}`, import.meta.url));

function pdfForm(bytes: Buffer, fields: Record<string, string> = {}): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append("file", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), "doc.pdf");
  return fd;
}

let enqueueFails = false;
const enqueued: string[] = [];
const enqueue = vi.fn(async (extractionId: string) => {
  if (enqueueFails) throw new Error("redis down");
  enqueued.push(extractionId);
});

let t: TestApp;
let pdf: Buffer;
beforeAll(async () => {
  t = await testApp({ enqueue });
  pdf = await fixture("invoice-001.pdf");
});
afterAll(() => t.close());
beforeEach(() => {
  enqueueFails = false;
  enqueued.length = 0;
  enqueue.mockClear();
});

const post = (url: string, payload?: FormData) => t.app.inject({ method: "POST", url, payload });

/** The newest extraction of the document's current version. */
async function queuedExtractionId(documentId: string): Promise<string> {
  const doc = await t.prisma.document.findUniqueOrThrow({ where: { id: documentId } });
  const e = await t.prisma.extraction.findFirstOrThrow({
    where: { documentVersionId: doc.currentVersionId!, status: "queued" },
  });
  return e.id;
}

describe("enqueue after commit", () => {
  it("POST /documents enqueues the new queued extraction", async () => {
    const res = await post("/documents", pdfForm(pdf, { type: "invoice" }));
    expect(res.statusCode).toBe(202);
    const { document } = uploadResponseSchema.parse(res.json());

    const id = await queuedExtractionId(document.id);
    await vi.waitFor(() => expect(enqueued).toEqual([id]));
  });

  it("POST /documents/:id/versions enqueues the new version's extraction", async () => {
    const documentId = await insertDocument(t.prisma);
    await insertExtraction(t.prisma, await insertVersion(t.prisma, documentId, 1), "extracted");

    expect((await post(`/documents/${documentId}/versions`, pdfForm(pdf))).statusCode).toBe(202);

    const id = await queuedExtractionId(documentId);
    await vi.waitFor(() => expect(enqueued).toEqual([id]));
  });

  it("POST /documents/:id/retry enqueues the retry extraction", async () => {
    const documentId = await insertDocument(t.prisma);
    const versionId = await insertVersion(t.prisma, documentId, 1);
    await insertExtraction(t.prisma, versionId, "failed", { code: "llm_error", message: "x" });

    expect((await post(`/documents/${documentId}/retry`)).statusCode).toBe(202);

    const id = await queuedExtractionId(documentId);
    await vi.waitFor(() => expect(enqueued).toEqual([id]));
  });

  it("still returns 202 and keeps the queued row when the enqueue fails", async () => {
    enqueueFails = true;
    const res = await post("/documents", pdfForm(pdf, { type: "invoice" }));
    expect(res.statusCode).toBe(202);
    const { document } = uploadResponseSchema.parse(res.json());

    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
    expect(await queuedExtractionId(document.id)).toBeTruthy(); // the reconciler delivers it
  });

  it("does not enqueue when the request fails before commit", async () => {
    const documentId = await insertDocument(t.prisma);
    const versionId = await insertVersion(t.prisma, documentId, 1);
    await insertExtraction(t.prisma, versionId, "extracted");

    expect((await post(`/documents/${documentId}/retry`)).statusCode).toBe(409);
    expect((await post("/documents", pdfForm(pdf, { type: "nope" }))).statusCode).toBe(400);
    await new Promise((r) => setTimeout(r, 50));
    expect(enqueue).not.toHaveBeenCalled();
  });
});
