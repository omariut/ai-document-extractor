// Pure domain logic (no I/O). The data-type registry, evidence validation and
// carry-over matching land here; this is the closed set of value shapes.
export const DATA_TYPES = ["string", "date", "money", "number", "percent"] as const;
export type DataType = (typeof DATA_TYPES)[number];

export function isDataType(value: string): value is DataType {
  return (DATA_TYPES as readonly string[]).includes(value);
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
