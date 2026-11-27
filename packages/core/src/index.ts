// Pure domain logic (no I/O). The data-type registry, evidence validation and
// carry-over matching land here; this is the closed set of value shapes.
export const DATA_TYPES = ["string", "date", "money", "number", "percent"] as const;
export type DataType = (typeof DATA_TYPES)[number];

export function isDataType(value: string): value is DataType {
  return (DATA_TYPES as readonly string[]).includes(value);
}
