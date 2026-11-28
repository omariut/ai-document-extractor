// Pure domain logic (no I/O). The data-type registry, evidence validation and
// carry-over matching land here; this is the closed set of value shapes.
export const DATA_TYPES = ["string", "date", "money", "number", "percent"] as const;
export type DataType = (typeof DATA_TYPES)[number];

export function isDataType(value: string): value is DataType {
  return (DATA_TYPES as readonly string[]).includes(value);
}

export interface FormatHint {
  /** How the LLM must write the value. */
  hint: string;
  example: string;
}

/**
 * The data-type registry (ARCHITECTURE.md §3.4): the only place data-type
 * behaviour lives. Values are stored as text, so a type only decides the
 * format the prompt asks for and the placeholder the UI shows.
 */
export const FORMAT_HINTS: Record<DataType, FormatHint> = {
  string: { hint: "as written in the document", example: "Acme Supplies Ltd." },
  date: { hint: "ISO date YYYY-MM-DD", example: "2026-03-01" },
  money: {
    hint: "amount with no symbols or separators, then the ISO-4217 currency code",
    example: "1250.00 USD",
  },
  number: { hint: "plain decimal", example: "12" },
  percent: { hint: "number without % (6.4 = 6.4%)", example: "6.4" },
};

export interface EvidenceSpan {
  start: number;
  end: number;
}

/**
 * Finds `quote` verbatim in `text`, treating any run of whitespace as equal to
 * any other (a quote may cross a line break). Case and punctuation must match.
 * Returns offsets into the original `text` (end exclusive) for the first match,
 * or null if the quote is empty or not present.
 */
export function findEvidence(text: string, quote: string): EvidenceSpan | null {
  const words = quote.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const pattern = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const match = new RegExp(pattern).exec(text);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}

export type GapReason = "not_found" | "evidence_not_in_text";

/** One field as the LLM answered it. */
export interface FieldAnswer {
  value: string | null;
  evidence: string | null;
  notFoundReason: string | null;
}

export type FieldResult =
  | { kind: "value"; value: string; evidence: string; evidenceStart: number; evidenceEnd: number }
  | {
      kind: "gap";
      gapReason: GapReason;
      /** Why it is a gap, for the reviewer. */
      detail: string;
      /** The rejected quote, kept for debugging (null when the LLM gave none). */
      evidence: string | null;
    };

/**
 * The hallucination defense (ARCHITECTURE.md §5). A value is kept only when
 * its evidence appears verbatim (whitespace-collapsed) in this version's text.
 */
export function validateField(text: string, answer: FieldAnswer): FieldResult {
  const value = answer.value?.trim() ?? "";
  const evidence = answer.evidence?.trim() ?? "";
  if (value === "" || evidence === "") {
    return {
      kind: "gap",
      gapReason: "not_found",
      detail: answer.notFoundReason?.trim() || "The model did not find this field.",
      evidence: evidence === "" ? null : evidence,
    };
  }
  const span = findEvidence(text, evidence);
  if (!span) {
    return {
      kind: "gap",
      gapReason: "evidence_not_in_text",
      detail: "The quoted evidence does not appear in the document text.",
      evidence,
    };
  }
  return { kind: "value", value, evidence, evidenceStart: span.start, evidenceEnd: span.end };
}
