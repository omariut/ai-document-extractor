import { describe, expect, it } from "vitest";
import { DATA_TYPES, FORMAT_HINTS, findEvidence, isDataType, validateField } from "./index.js";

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
