import type { FieldResult } from "@extractor/core";
import { describe, expect, it } from "vitest";
import { fieldPasses } from "./eval-compare.js";

const value = (v: string): FieldResult => ({
  kind: "value",
  value: v,
  evidence: v,
  evidenceStart: 0,
  evidenceEnd: v.length,
});
const gap: FieldResult = { kind: "gap", gapReason: "not_found", detail: "", evidence: null };

describe("fieldPasses", () => {
  it("compares money as numbers and checks the currency", () => {
    expect(fieldPasses("money", "1985 USD", value("1985.00 USD"))).toBe(true);
    expect(fieldPasses("money", "5230.29 USD", value("5,230.29 USD"))).toBe(true);
    expect(fieldPasses("money", "1985 USD", value("1985.00 EUR"))).toBe(false);
    expect(fieldPasses("money", "1985 USD", value("1985.00"))).toBe(false);
    expect(fieldPasses("money", "1985 USD", value("2540 USD"))).toBe(false);
  });

  it("compares numbers and percents as numbers", () => {
    expect(fieldPasses("number", "24", value("24.0"))).toBe(true);
    expect(fieldPasses("percent", "4.2", value("4.20%"))).toBe(true);
    expect(fieldPasses("percent", "4.2", value("4.9"))).toBe(false);
    expect(fieldPasses("number", "24", value("twenty-four"))).toBe(false);
  });

  it("compares dates exactly and strings loosely", () => {
    expect(fieldPasses("date", "2025-03-01", value("2025-03-01"))).toBe(true);
    expect(fieldPasses("date", "2025-03-01", value("March 1, 2025"))).toBe(false);
    expect(fieldPasses("string", "Dana Okafor", value("  dana   OKAFOR "))).toBe(true);
    expect(fieldPasses("string", "Dana Okafor", value("Harborview Residential LP"))).toBe(false);
  });

  it("passes an expected gap only when the result is a gap", () => {
    expect(fieldPasses("money", null, gap)).toBe(true);
    expect(fieldPasses("money", null, value("90000 USD"))).toBe(false);
    expect(fieldPasses("money", "1985 USD", gap)).toBe(false);
    expect(fieldPasses("money", "1985 USD", undefined)).toBe(false);
  });
});
