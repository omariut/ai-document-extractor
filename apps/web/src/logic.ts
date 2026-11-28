// Pure UI logic, kept out of components so it can be unit-tested.
import type { DocumentSummary, ExtractedValue, ExtractionStatus, Progress } from "@extractor/contracts";

export const POLL_MS = 2000;

/** Poll only while something on screen is still waiting for the worker. */
export function pollInterval(statuses: readonly ExtractionStatus[] | undefined): number | false {
  return statuses?.some((s) => s === "queued" || s === "extracting") ? POLL_MS : false;
}

export interface ValueSections {
  /** Pending values whose value changed since the previous version (shown first). */
  changed: ExtractedValue[];
  /** Other pending values with an extracted value. */
  pending: ExtractedValue[];
  /** Pending gaps (no extracted value). */
  gaps: ExtractedValue[];
  /** Approved, corrected or carried over. */
  done: ExtractedValue[];
}

/** Splits values into the detail page's sections, keeping the API's field order. */
export function groupValues(values: readonly ExtractedValue[]): ValueSections {
  const sections: ValueSections = { changed: [], pending: [], gaps: [], done: [] };
  for (const v of values) {
    if (v.reviewState !== "pending") sections.done.push(v);
    else if (v.value === null) sections.gaps.push(v);
    else if (v.changeKind === "changed") sections.changed.push(v);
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

/** A review in a few words: "approved" or "corrected to …". */
export function reviewText(review: ExtractedValue["latestReview"]): string {
  if (!review) return "not reviewed";
  return review.action === "approve" ? "approved" : `corrected to “${review.correctedValue}”`;
}

/** Version numbers for the switcher, newest first (versions are numbered 1..current). */
export function versionNumbers(current: number): number[] {
  return Array.from({ length: current }, (_, i) => current - i);
}

/** One status per list row: the extraction state, then the review state once extracted. */
export type RowStatus = "queued" | "extracting" | "failed" | "review_pending" | "reviewed";

export function rowStatus(doc: DocumentSummary): RowStatus {
  if (doc.status !== "extracted") return doc.status;
  return doc.progress.pending > 0 ? "review_pending" : "reviewed";
}

export type LibraryTab = "all" | "review" | "failed";

/** An extracted document with at least one unreviewed field. */
export function needsReview(doc: DocumentSummary): boolean {
  return doc.status === "extracted" && doc.progress.pending > 0;
}

/** Documents shown under a tab, narrowed by a case-insensitive title/type search. */
export function filterDocuments(docs: readonly DocumentSummary[], tab: LibraryTab, search: string): DocumentSummary[] {
  const q = search.trim().toLowerCase();
  return docs.filter(
    (d) =>
      (tab === "all" || (tab === "review" ? needsReview(d) : d.status === "failed")) &&
      (!q || d.title.toLowerCase().includes(q) || d.type.toLowerCase().includes(q)),
  );
}

export interface LibraryStats {
  total: number;
  needsReview: number;
  failed: number;
  extracted: number;
}

export function libraryStats(docs: readonly DocumentSummary[]): LibraryStats {
  const stats: LibraryStats = { total: docs.length, needsReview: 0, failed: 0, extracted: 0 };
  for (const d of docs) {
    if (d.status === "failed") stats.failed++;
    if (d.status === "extracted") stats.extracted++;
    if (needsReview(d)) stats.needsReview++;
  }
  return stats;
}
