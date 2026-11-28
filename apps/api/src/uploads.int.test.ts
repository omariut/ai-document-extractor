import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  documentDetailSchema,
  documentListResponseSchema,
  errorResponseSchema,
  uploadResponseSchema,
} from "@extractor/contracts";
import { MAX_UPLOAD_BYTES } from "./app.js";
import { insertDocument, insertExtraction, insertVersion, testApp, type TestApp } from "./test/helpers.js";

const fixture = (name: string) =>
  readFile(new URL(`../../../fixtures/documents/${name}`, import.meta.url));

let t: TestApp;
let invoicePdf: Buffer;
let invoiceV2Pdf: Buffer;
beforeAll(async () => {
  t = await testApp();
  invoicePdf = await fixture("invoice-001.pdf");
  invoiceV2Pdf = await fixture("invoice-001.v2.pdf");
});
afterAll(() => t.close());

function form(fields: Record<string, string>, file?: { bytes: Buffer; name: string }): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append("file", new Blob([new Uint8Array(file.bytes)], { type: "application/pdf" }), file.name);
  return fd;
}

const post = (url: string, payload: FormData) => t.app.inject({ method: "POST", url, payload });

async function expectError(res: Awaited<ReturnType<typeof post>>, status: number, code: string) {
  expect(res.statusCode).toBe(status);
  expect(errorResponseSchema.parse(res.json()).error.code).toBe(code);
}

const documentCount = () => t.prisma.document.count();

// ── POST /documents ───────────────────────────────────────────────────────────

describe("POST /documents", () => {
  it("commits document, version 1 and a queued extraction, and returns 202", async () => {
    const res = await post("/documents", form({ type: "invoice" }, { bytes: invoicePdf, name: "invoice-001.pdf" }));
    expect(res.statusCode).toBe(202);
    const { document } = uploadResponseSchema.parse(res.json());
    expect(document).toMatchObject({
      type: "invoice",
      title: "invoice-001",
      currentVersion: 1,
      status: "queued",
      progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, gaps: 0 },
    });

    // The bytes are stored as uploaded (in the PdfStore, keyed by sha256), with one queued extraction that no worker has claimed.
    const version = await t.prisma.documentVersion.findFirstOrThrow({
      where: { documentId: document.id },
      include: { extractions: true },
    });
    expect(version.sha256).toBe(createHash("sha256").update(invoicePdf).digest("hex"));
    expect(Buffer.from(await t.pdfs.get(version.sha256)).equals(invoicePdf)).toBe(true);
    expect(version.parsedText).toBeNull();
    expect(version.extractions).toEqual([expect.objectContaining({ status: "queued", attempt: 0 })]);

    const list = documentListResponseSchema.parse((await t.app.inject({ url: "/documents?limit=100" })).json());
    expect(list.items.find((i) => i.id === document.id)).toEqual(document);
  });

  it("uses an explicit title when given", async () => {
    const res = await post(
      "/documents",
      form({ type: "lease", title: "  Harbor St lease  " }, { bytes: invoicePdf, name: "x.pdf" }),
    );
    expect(res.statusCode).toBe(202);
    expect(uploadResponseSchema.parse(res.json()).document.title).toBe("Harbor St lease");
  });

  it("rejects an unknown type without writing anything", async () => {
    const before = await documentCount();
    await expectError(
      await post("/documents", form({ type: "receipt" }, { bytes: invoicePdf, name: "invoice-001.pdf" })),
      400,
      "unknown_type",
    );
    expect(await documentCount()).toBe(before);
  });

  it("rejects a missing type", async () => {
    await expectError(
      await post("/documents", form({}, { bytes: invoicePdf, name: "invoice-001.pdf" })),
      400,
      "type_required",
    );
  });

  it("rejects a missing file without writing anything", async () => {
    const before = await documentCount();
    await expectError(await post("/documents", form({ type: "invoice" })), 400, "file_required");
    expect(await documentCount()).toBe(before);
  });

  it("rejects a file that isn't a PDF", async () => {
    await expectError(
      await post("/documents", form({ type: "invoice" }, { bytes: Buffer.from("hello"), name: "notes.pdf" })),
      400,
      "not_a_pdf",
    );
  });

  it("rejects a file over the size limit", async () => {
    const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(MAX_UPLOAD_BYTES)]);
    await expectError(
      await post("/documents", form({ type: "invoice" }, { bytes: big, name: "big.pdf" })),
      413,
      "file_too_large",
    );
  });

  it("rejects a body that isn't multipart", async () => {
    const res = await t.app.inject({ method: "POST", url: "/documents", payload: { type: "invoice" } });
    await expectError(res, 406, "multipart_required");
  });
});

// ── POST /documents/:id/versions ──────────────────────────────────────────────

describe("POST /documents/:id/versions", () => {
  const upload = (id: string, bytes = invoiceV2Pdf) =>
    post(`/documents/${id}/versions`, form({}, { bytes, name: "invoice-001.v2.pdf" }));

  async function extractionsByVersion(documentId: string) {
    const versions = await t.prisma.documentVersion.findMany({
      where: { documentId },
      orderBy: { versionNo: "asc" },
      include: { extractions: { orderBy: { createdAt: "asc" } } },
    });
    return versions.map((v) => ({ versionNo: v.versionNo, statuses: v.extractions.map((e) => e.status) }));
  }

  it("adds version 2 and supersedes the queued v1 extraction", async () => {
    const created = await post("/documents", form({ type: "invoice" }, { bytes: invoicePdf, name: "invoice-001.pdf" }));
    const { id } = uploadResponseSchema.parse(created.json()).document;

    const res = await upload(id);
    expect(res.statusCode).toBe(202);
    expect(uploadResponseSchema.parse(res.json()).document).toMatchObject({
      id, currentVersion: 2, status: "queued",
    });
    expect(await extractionsByVersion(id)).toEqual([
      { versionNo: 1, statuses: ["superseded"] },
      { versionNo: 2, statuses: ["queued"] },
    ]);

    // v1 stays readable, with its own status.
    const v1 = documentDetailSchema.parse((await t.app.inject({ url: `/documents/${id}?version=1` })).json());
    expect(v1).toMatchObject({ version: { versionNo: 1, isCurrent: false }, status: "superseded" });
  });

  it("supersedes an extraction a worker is running, but leaves an extracted one alone", async () => {
    const id = await insertDocument(t.prisma);
    await insertExtraction(t.prisma, await insertVersion(t.prisma, id, 1), "extracted");
    await insertExtraction(t.prisma, await insertVersion(t.prisma, id, 2), "extracting");

    expect((await upload(id)).statusCode).toBe(202);
    expect(await extractionsByVersion(id)).toEqual([
      { versionNo: 1, statuses: ["extracted"] },
      { versionNo: 2, statuses: ["superseded"] },
      { versionNo: 3, statuses: ["queued"] },
    ]);
  });

  it("serializes concurrent uploads: distinct version numbers, one active extraction", async () => {
    const id = await insertDocument(t.prisma);
    await insertExtraction(t.prisma, await insertVersion(t.prisma, id, 1), "queued");

    const results = await Promise.all([upload(id), upload(id), upload(id)]);
    expect(results.map((r) => r.statusCode)).toEqual([202, 202, 202]);

    const byVersion = await extractionsByVersion(id);
    expect(byVersion.map((v) => v.versionNo)).toEqual([1, 2, 3, 4]);
    const active = byVersion.flatMap((v) => v.statuses.map((s) => ({ v: v.versionNo, s })))
      .filter(({ s }) => s === "queued" || s === "extracting");
    expect(active).toEqual([{ v: 4, s: "queued" }]);

    const doc = await t.prisma.document.findUniqueOrThrow({ where: { id }, include: { currentVersion: true } });
    expect(doc.currentVersion?.versionNo).toBe(4);
  });

  it("returns 404 for an unknown document, 400 for a bad id or missing file", async () => {
    await expectError(await upload("00000000-0000-0000-0000-000000000000"), 404, "not_found");
    await expectError(await upload("not-a-uuid"), 400, "validation_error");
    const id = await insertDocument(t.prisma);
    await insertExtraction(t.prisma, await insertVersion(t.prisma, id, 1), "queued");
    await expectError(await post(`/documents/${id}/versions`, form({})), 400, "file_required");
    await expectError(await upload(id, Buffer.from("nope")), 400, "not_a_pdf");
  });
});
