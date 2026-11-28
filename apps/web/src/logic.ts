// Pure UI logic, kept out of components so it can be unit-tested.
import type { ExtractedValue, ExtractionStatus, Progress } from "@extractor/contracts";

export const POLL_MS = 2000;

/** Poll only while something on screen is still waiting for the worker. */
export function pollInterval(statuses: readonly ExtractionStatus[] | undefined): number | false {
  return statuses?.some((s) => s === "queued" || s === "extracting") ? POLL_MS : false;
}

export interface ValueSections {
  /** Pending values with an extracted value. */
  pending: ExtractedValue[];
  /** Pending gaps (no extracted value). */
  gaps: ExtractedValue[];
  /** Approved, corrected or carried over. */
  done: ExtractedValue[];
}

/** Splits values into the detail page's sections, keeping the API's field order. */
export function groupValues(values: readonly ExtractedValue[]): ValueSections {
  const sections: ValueSections = { pending: [], gaps: [], done: [] };
  for (const v of values) {
    if (v.reviewState !== "pending") sections.done.push(v);
    else if (v.value === null) sections.gaps.push(v);
    else sections.pending.push(v);
  }
  return sections;
}

/** "3 need review · 1 gap · 2 approved"; zero counts other than "need review" are left out. */
export function progressText(p: Progress): string {
  const parts = [`${p.pending} need review`];
  if (p.gaps) parts.push(`${p.gaps} ${p.gaps === 1 ? "gap" : "gaps"}`);
  if (p.approved) parts.push(`${p.approved} approved`);
  if (p.corrected) parts.push(`${p.corrected} corrected`);
  if (p.carriedOver) parts.push(`${p.carriedOver} carried over`);
  return parts.join(" · ");
}

const GAP_REASONS: Record<NonNullable<ExtractedValue["gapReason"]>, string> = {
  not_found: "Not found in the document",
  evidence_not_in_text: "Rejected: the quote does not appear in the document text",
};

export function gapReasonText(reason: ExtractedValue["gapReason"]): string {
  return reason ? GAP_REASONS[reason] : "No value";
}
