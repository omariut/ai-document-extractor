import { describe, expect, it } from "vitest";
import {
  dataTypeSchema,
  documentListQuerySchema,
  documentParamsSchema,
  documentSummarySchema,
  healthResponseSchema,
} from "./index.js";

describe("contracts", () => {
  it("parses a health response", () => {
    expect(healthResponseSchema.parse({ status: "ok" })).toEqual({ status: "ok" });
  });
  it("reuses the core data-type registry", () => {
    expect(dataTypeSchema.safeParse("percent").success).toBe(true);
    expect(dataTypeSchema.safeParse("address").success).toBe(false);
  });
});

describe("document contracts", () => {
  const zeros = { pending: 0, approved: 0, corrected: 0, carriedOver: 0, gaps: 0 };
  const summary = {
    id: "8f1c2a4e-3b5d-4c6e-9f70-1a2b3c4d5e6f",
    type: "invoice",
    title: "Invoice",
    currentVersion: 1,
    status: "queued",
    progress: zeros,
    createdAt: "2026-11-27T10:00:00.000Z",
  };

  it("parses a queued document summary", () => {
    expect(documentSummarySchema.parse(summary)).toEqual(summary);
  });

  it("never reports a current document as superseded", () => {
    expect(documentSummarySchema.safeParse({ ...summary, status: "superseded" }).success).toBe(false);
  });

  it("coerces and bounds list query params", () => {
    expect(documentListQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(documentListQuerySchema.parse({ limit: "10" })).toEqual({ limit: 10 });
    expect(documentListQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
  });

  it("rejects a non-uuid document id", () => {
    expect(documentParamsSchema.safeParse({ id: "doc-invoice-001" }).success).toBe(false);
  });
});
