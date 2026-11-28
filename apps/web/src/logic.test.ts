import type { ExtractedValue } from "@extractor/contracts";
import { describe, expect, it } from "vitest";
import {
  gapReasonText,
  groupValues,
  pollInterval,
  POLL_MS,
  progressText,
  reviewText,
  versionNumbers,
} from "./logic";

function value(fieldKey: string, over: Partial<ExtractedValue> = {}): ExtractedValue {
  return {
    id: crypto.randomUUID(),
    fieldKey,
    label: fieldKey,
    dataType: "string",
    hint: null,
    value: "x",
    evidence: "x",
    evidenceStart: 0,
    evidenceEnd: 1,
    gapReason: null,
    changeKind: "new",
    reviewState: "pending",
    latestReview: null,
    currentValue: "x",
    previous: null,
    ...over,
  };
}

describe("pollInterval", () => {
  it("polls while anything is queued or extracting", () => {
    expect(pollInterval(["extracted", "queued"])).toBe(POLL_MS);
    expect(pollInterval(["extracting"])).toBe(POLL_MS);
  });

  it("stops when everything is settled or nothing is loaded", () => {
    expect(pollInterval(["extracted", "failed", "superseded"])).toBe(false);
    expect(pollInterval([])).toBe(false);
    expect(pollInterval(undefined)).toBe(false);
  });
});

describe("groupValues", () => {
  it("puts pending values, pending gaps and reviewed values in their sections, in order", () => {
    const values = [
      value("a"),
      value("gap", { value: null, currentValue: null, gapReason: "not_found" }),
      value("approved", { reviewState: "approved" }),
      value("b"),
      // A corrected gap is done, not a gap any more.
      value("fixed_gap", { value: null, gapReason: "not_found", reviewState: "corrected" }),
      value("carried", { reviewState: "carried_over" }),
    ];
    const s = groupValues(values);
    expect(s.pending.map((v) => v.fieldKey)).toEqual(["a", "b"]);
    expect(s.gaps.map((v) => v.fieldKey)).toEqual(["gap"]);
    expect(s.done.map((v) => v.fieldKey)).toEqual(["approved", "fixed_gap", "carried"]);
    expect(s.changed).toEqual([]);
  });

  it("puts pending changed values first in their own section; a changed gap stays a gap", () => {
    const s = groupValues([
      value("same"),
      value("total", { changeKind: "changed" }),
      value("lost", { changeKind: "changed", value: null, gapReason: "not_found" }),
      value("reviewed", { changeKind: "changed", reviewState: "approved" }),
    ]);
    expect(s.changed.map((v) => v.fieldKey)).toEqual(["total"]);
    expect(s.pending.map((v) => v.fieldKey)).toEqual(["same"]);
    expect(s.gaps.map((v) => v.fieldKey)).toEqual(["lost"]);
    expect(s.done.map((v) => v.fieldKey)).toEqual(["reviewed"]);
  });
});

describe("reviewText", () => {
  const review = { id: crypto.randomUUID(), note: null, carriedFromReviewId: null, createdAt: new Date().toISOString() };
  it("describes the previous review", () => {
    expect(reviewText(null)).toBe("not reviewed");
    expect(reviewText({ ...review, action: "approve", correctedValue: null })).toBe("approved");
    expect(reviewText({ ...review, action: "correct", correctedValue: "5230.29 USD" })).toBe("corrected to “5230.29 USD”");
  });
});

describe("versionNumbers", () => {
  it("lists versions newest first", () => {
    expect(versionNumbers(3)).toEqual([3, 2, 1]);
    expect(versionNumbers(1)).toEqual([1]);
  });
});

describe("progressText", () => {
  it("always shows the review count and leaves out other zeros", () => {
    expect(progressText({ pending: 0, approved: 0, corrected: 0, carriedOver: 0, gaps: 0 })).toBe(
      "0 need review",
    );
    expect(progressText({ pending: 3, approved: 2, corrected: 1, carriedOver: 4, gaps: 1 })).toBe(
      "3 need review · 1 gap · 2 approved · 1 corrected · 4 carried over",
    );
    expect(progressText({ pending: 1, approved: 0, corrected: 0, carriedOver: 0, gaps: 2 })).toBe(
      "1 need review · 2 gaps",
    );
  });
});

describe("gapReasonText", () => {
  it("explains each gap reason", () => {
    expect(gapReasonText("not_found")).toMatch(/not found/i);
    expect(gapReasonText("evidence_not_in_text")).toMatch(/quote/i);
  });
});
