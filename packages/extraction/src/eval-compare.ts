import type { DataType, FieldResult } from "@extractor/core";

/** Splits "1,985.00 USD" / "$1985" / "4.2%" into a number and an optional currency code. */
function parseNumeric(raw: string): { amount: number; currency: string | null } | null {
  const match = /^([A-Z]{3})?\s*(.*?)\s*([A-Z]{3})?$/.exec(raw.trim().toUpperCase());
  if (!match) return null;
  const digits = (match[2] ?? "").replace(/[$,%\s]/g, "");
  if (!/^-?\d*\.?\d+$/.test(digits)) return null;
  return { amount: Number(digits), currency: match[3] ?? match[1] ?? null };
}

function normalizeString(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Whether an extracted field matches the expected value. `expected === null`
 * means the field should be a gap, and only a gap passes.
 */
export function fieldPasses(
  dataType: DataType,
  expected: string | null,
  got: FieldResult | undefined,
): boolean {
  if (expected === null) return got?.kind === "gap";
  if (got?.kind !== "value") return false;
  switch (dataType) {
    case "money":
    case "number":
    case "percent": {
      const e = parseNumeric(expected);
      const g = parseNumeric(got.value);
      if (!e || !g || Math.abs(e.amount - g.amount) > 1e-9) return false;
      // Money must also agree on currency when the expected value names one.
      return dataType !== "money" || e.currency === null || e.currency === g.currency;
    }
    case "date":
      return expected.trim() === got.value.trim();
    case "string":
      return normalizeString(expected) === normalizeString(got.value);
  }
}
