import { describe, expect, it } from "vitest";
import { findEvidence, isDataType } from "./index.js";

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
