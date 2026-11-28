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

export type ValueCheck = { ok: true; value: string } | { ok: false; message: string };

const DECIMAL = /^-?\d+(\.\d+)?$/;
/** "1,250.00" → "1250.00"; commas are only accepted as thousands separators. */
const stripThousands = (s: string): string => (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, "") : s);

/**
 * Checks a reviewer's correction against its field's data type and returns it
 * in the same format the prompt asks the LLM for (FORMAT_HINTS), so corrected
 * and extracted values look alike. Used by both the API and the web form.
 */
export function checkValue(dataType: DataType, raw: string): ValueCheck {
  const s = raw.trim().replace(/\s+/g, " ");
  if (s === "") return { ok: false, message: "Enter a value." };
  const bad = (): ValueCheck => ({
    ok: false,
    message: `Expected ${FORMAT_HINTS[dataType].hint}, e.g. ${FORMAT_HINTS[dataType].example}.`,
  });

  switch (dataType) {
    case "string":
      return { ok: true, value: s };
    case "date": {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      if (!m) return bad();
      const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
      // Rejects 2026-02-30 and friends (Date rolls them over).
      return d.toISOString().slice(0, 10) === s ? { ok: true, value: s } : bad();
    }
    case "money": {
      const m = /^(\S+) ([A-Za-z]{3})$/.exec(s);
      const amount = m ? stripThousands(m[1]!) : "";
      return m && DECIMAL.test(amount) ? { ok: true, value: `${amount} ${m[2]!.toUpperCase()}` } : bad();
    }
    case "number": {
      const n = stripThousands(s);
      return DECIMAL.test(n) ? { ok: true, value: n } : bad();
    }
    case "percent": {
      const n = stripThousands(s.replace(/ ?%$/, ""));
      return DECIMAL.test(n) ? { ok: true, value: n } : bad();
    }
  }
}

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

/**
 * Value comparison for carry-over (ARCHITECTURE.md §3.4): trim, collapse
 * whitespace, lowercase, and drop currency symbols and thousands separators.
 * `$1,250.00 USD` and `1250.00 usd` compare equal.
 */
export function normalizeValue(value: string): string {
  return value.replace(/[$€£,]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** A baseline quote shorter than this (whitespace-collapsed) can't prove "unchanged". */
export const MIN_CARRY_EVIDENCE_LENGTH = 8;

/** The same field's value in the baseline version (the latest earlier extracted one). */
export interface BaselineValue {
  id: string;
  /** Null when the baseline value is a gap. */
  value: string | null;
  evidence: string | null;
}

export type CarryOver =
  | { changeKind: "new"; previousValueId: null; carryReview: false }
  | { changeKind: "unchanged" | "changed"; previousValueId: string; carryReview: boolean };

/**
 * Carry-over matching (ARCHITECTURE.md §6). A value is `unchanged` only when it
 * equals the baseline value and the baseline's own quote still appears verbatim
 * in the new version's text. Only then does the baseline's review carry over
 * (`carryReview`). Everything else goes back to pending.
 */
export function matchCarryOver(newText: string, current: FieldResult, baseline: BaselineValue | null): CarryOver {
  if (!baseline) return { changeKind: "new", previousValueId: null, carryReview: false };
  const previousValueId = baseline.id;

  // A gap has no evidence, so "unchanged" can't be proven: always pending.
  if (baseline.value === null) {
    return { changeKind: current.kind === "gap" ? "unchanged" : "changed", previousValueId, carryReview: false };
  }

  const quote = baseline.evidence?.replace(/\s+/g, " ").trim() ?? "";
  const unchanged =
    current.kind === "value" &&
    normalizeValue(current.value) === normalizeValue(baseline.value) &&
    quote.length >= MIN_CARRY_EVIDENCE_LENGTH &&
    findEvidence(newText, quote) !== null;

  return unchanged
    ? { changeKind: "unchanged", previousValueId, carryReview: true }
    : { changeKind: "changed", previousValueId, carryReview: false };
}
