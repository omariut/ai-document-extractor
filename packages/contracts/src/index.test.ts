import { describe, expect, it } from "vitest";
import { dataTypeSchema, healthResponseSchema } from "./index.js";

describe("contracts", () => {
  it("parses a health response", () => {
    expect(healthResponseSchema.parse({ status: "ok" })).toEqual({ status: "ok" });
  });
  it("reuses the core data-type registry", () => {
    expect(dataTypeSchema.safeParse("percent").success).toBe(true);
    expect(dataTypeSchema.safeParse("address").success).toBe(false);
  });
});
