import { describe, expect, it } from "vitest";
import {
  DATA_TYPES,
  FORMAT_HINTS,
  type FieldResult,
  checkValue,
  findEvidence,
  isDataType,
  matchCarryOver,
  normalizeValue,
  validateField,
} from "./index.js";

describe("isDataType", () => {
  it("accepts known data types and rejects others", () => {
    expect(isDataType("money")).toBe(true);
    expect(isDataType("address")).toBe(false);
  });
});

describe("findEvidence", () => {
  const text = "Total Due:      $5,230.29\nterm of twenty-four (24)\nmonths, commencing on March 1";

  it("returns offsets of an exact match", () => {
    const span = findEvidence(text, "$5,230.29");
    expect(span && text.slice(span.start, span.end)).toBe("$5,230.29");
  });

  it("matches across collapsed whitespace and maps back to original offsets", () => {
    const span = findEvidence(text, "Total Due: $5,230.29");
    expect(span && text.slice(span.start, span.end)).toBe("Total Due:      $5,230.29");
    const wrapped = findEvidence(text, "  twenty-four (24) months ");
    expect(wrapped && text.slice(wrapped.start, wrapped.end)).toBe("twenty-four (24)\nmonths");
  });

  it("treats regex metacharacters literally", () => {
    expect(findEvidence(text, "(24)")).not.toBeNull();
    expect(findEvidence(text, "$5.230.29")).toBeNull();
  });

  it("rejects paraphrases, case changes and empty quotes", () => {
    expect(findEvidence(text, "commencing March 1")).toBeNull();
    expect(findEvidence(text, "total due:")).toBeNull();
    expect(findEvidence(text, "   ")).toBeNull();
  });
});

describe("FORMAT_HINTS", () => {
  it("has a hint and example for every data type", () => {
    for (const type of DATA_TYPES) {
      expect(FORMAT_HINTS[type].hint).not.toBe("");
      expect(FORMAT_HINTS[type].example).not.toBe("");
    }
  });
});

describe("checkValue", () => {
  const ok = (type: Parameters<typeof checkValue>[0], raw: string) => checkValue(type, raw);

  it("accepts every registry example as is", () => {
    for (const type of DATA_TYPES) {
      expect(ok(type, FORMAT_HINTS[type].example)).toEqual({ ok: true, value: FORMAT_HINTS[type].example });
    }
  });

  it("normalizes to the prompt's format", () => {
    expect(ok("string", "  Acme   Ltd. ")).toEqual({ ok: true, value: "Acme Ltd." });
    expect(ok("money", "1,250.00 usd")).toEqual({ ok: true, value: "1250.00 USD" });
    expect(ok("number", "1,200")).toEqual({ ok: true, value: "1200" });
    expect(ok("percent", "6.4%")).toEqual({ ok: true, value: "6.4" });
    expect(ok("number", "-3.5")).toEqual({ ok: true, value: "-3.5" });
  });

  it("rejects values that don't fit the type, with the format hint", () => {
    expect(ok("date", "March 1, 2026")).toEqual({
      ok: false,
      message: "Expected ISO date YYYY-MM-DD, e.g. 2026-03-01.",
    });
    for (const [type, raw] of [
      ["date", "2026-02-30"],
      ["date", "2026-3-1"],
      ["money", "1250.00"],
      ["money", "$1250.00 USD"],
      ["money", "1250.00 US"],
      ["number", "twelve"],
      ["number", "12,00"],
      ["percent", "abc%"],
      ["string", "   "],
    ] as const) {
      expect(ok(type, raw).ok, `${type} ${raw}`).toBe(false);
    }
  });
});

describe("validateField", () => {
  const text = "Total Due:      $5,230.29\nThe initial term shall be twenty-four (24)\nmonths, commencing on March 1, 2025.";

  it("turns an invented quote into an evidence_not_in_text gap and keeps the quote", () => {
    const result = validateField(text, {
      value: "2025-03-01",
      evidence: "commencing March 1, 2025",
      notFoundReason: null,
    });
    expect(result).toEqual({
      kind: "gap",
      gapReason: "evidence_not_in_text",
      detail: expect.any(String),
      evidence: "commencing March 1, 2025",
    });
  });

  it("matches a quote split across a line break and returns offsets of the original text", () => {
    const result = validateField(text, {
      value: "24",
      evidence: "twenty-four (24) months",
      notFoundReason: null,
    });
    expect(result.kind).toBe("value");
    if (result.kind !== "value") return;
    expect(text.slice(result.evidenceStart, result.evidenceEnd)).toBe("twenty-four (24)\nmonths");
    expect(result.evidenceStart).toBe(text.indexOf("twenty-four"));
    expect(result.evidenceEnd).toBe(text.indexOf("months") + "months".length);
  });

  it("keeps a verified value trimmed, with exact offsets", () => {
    const result = validateField(text, {
      value: "  5230.29 USD ",
      evidence: "Total Due: $5,230.29",
      notFoundReason: null,
    });
    expect(result).toEqual({
      kind: "value",
      value: "5230.29 USD",
      evidence: "Total Due: $5,230.29",
      evidenceStart: 0,
      evidenceEnd: "Total Due:      $5,230.29".length,
    });
  });

  it("makes a not_found gap with the model's reason when there is no value or no evidence", () => {
    expect(
      validateField(text, { value: null, evidence: null, notFoundReason: "Not stated." }),
    ).toEqual({ kind: "gap", gapReason: "not_found", detail: "Not stated.", evidence: null });
    const noEvidence = validateField(text, { value: "24", evidence: "  ", notFoundReason: null });
    expect(noEvidence).toMatchObject({ kind: "gap", gapReason: "not_found", evidence: null });
  });
});

describe("normalizeValue", () => {
  it("ignores case, whitespace, currency symbols and thousands separators", () => {
    expect(normalizeValue("$1,250.00 USD")).toBe(normalizeValue(" 1250.00   usd "));
    expect(normalizeValue("€ 2,350.00 EUR")).toBe("2350.00 eur");
  });

  it("still treats different spellings as different (errs toward review)", () => {
    expect(normalizeValue("1250")).not.toBe(normalizeValue("1250.00"));
  });
});

describe("matchCarryOver", () => {
  const v2Text = "INVOICE\nInvoice Number: INV-2025-0847\nTotal Due:   $5,412.80\nVendor: Meridian Office Supplies LLC";
  const value = (v: string, evidence: string): FieldResult => {
    const span = findEvidence(v2Text, evidence);
    return { kind: "value", value: v, evidence, evidenceStart: span?.start ?? 0, evidenceEnd: span?.end ?? 0 };
  };
  const gap: FieldResult = { kind: "gap", gapReason: "not_found", detail: "Not stated.", evidence: null };
  const base = (v: string | null, evidence: string | null) => ({ id: "old-1", value: v, evidence });

  it("is new when there is no baseline", () => {
    expect(matchCarryOver(v2Text, value("INV-2025-0847", "Invoice Number: INV-2025-0847"), null)).toEqual({
      changeKind: "new",
      previousValueId: null,
      carryReview: false,
    });
    expect(matchCarryOver(v2Text, gap, null).changeKind).toBe("new");
  });

  it("carries the review when the value is equal and the old quote is still in the new text", () => {
    const result = matchCarryOver(
      v2Text,
      value("INV-2025-0847", "INV-2025-0847"), // the LLM picked a different quote this time
      base("inv-2025-0847", "Invoice Number:\nINV-2025-0847"), // old quote, different whitespace
    );
    expect(result).toEqual({ changeKind: "unchanged", previousValueId: "old-1", carryReview: true });
  });

  it("is changed when the value differs", () => {
    expect(
      matchCarryOver(v2Text, value("5412.80 USD", "Total Due:   $5,412.80"), base("5230.29 USD", "Total Due: $5,230.29")),
    ).toEqual({ changeKind: "changed", previousValueId: "old-1", carryReview: false });
  });

  it("is changed when the value is equal but the old quote is gone from the new text", () => {
    const result = matchCarryOver(
      v2Text,
      value("Meridian Office Supplies LLC", "Vendor: Meridian Office Supplies LLC"),
      base("Meridian Office Supplies LLC", "Bill From: Meridian Office Supplies LLC"),
    );
    expect(result).toMatchObject({ changeKind: "changed", carryReview: false });
  });

  it("is changed when the old quote is too short to prove anything", () => {
    const text = "Quantity: 12\nUnits: 12";
    const current: FieldResult = { kind: "value", value: "12", evidence: "Units: 12", evidenceStart: 13, evidenceEnd: 22 };
    expect(matchCarryOver(text, current, base("12", "Quantity: 12")).changeKind).toBe("unchanged");
    expect(matchCarryOver(text, current, base("12", "     12     ")).changeKind).toBe("changed"); // padding doesn't count
    expect(matchCarryOver(text, current, base("12", null)).changeKind).toBe("changed");
  });

  it("is changed when the new value is a gap", () => {
    expect(matchCarryOver(v2Text, gap, base("2025-10-14", "Due Date: October 14, 2025"))).toMatchObject({
      changeKind: "changed",
      carryReview: false,
    });
  });

  it("never carries a review from a baseline gap", () => {
    expect(matchCarryOver(v2Text, gap, base(null, null))).toEqual({
      changeKind: "unchanged",
      previousValueId: "old-1",
      carryReview: false,
    });
    expect(matchCarryOver(v2Text, value("INV-2025-0847", "INV-2025-0847"), base(null, null))).toEqual({
      changeKind: "changed",
      previousValueId: "old-1",
      carryReview: false,
    });
  });
});
