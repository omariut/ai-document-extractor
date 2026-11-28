// Dev-script helpers (cli.ts, eval.ts): field definitions from fixtures/expected-fields.json.
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDataType } from "@extractor/core";
import { z } from "zod";
import type { FieldToExtract } from "./prompt.js";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const expectedFieldsSchema = z.record(
  z.string(),
  z.array(z.object({ field: z.string(), type: z.string().refine(isDataType) })),
);

/** Same labels as the seed (packages/db/src/seed.ts). */
function humanize(key: string): string {
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Field definitions per document type, shaped like the worker passes them. */
export async function loadFieldDefinitions(): Promise<Record<string, FieldToExtract[]>> {
  const expected = expectedFieldsSchema.parse(
    JSON.parse(await readFile(resolve(repoRoot, "fixtures/expected-fields.json"), "utf8")),
  );
  return Object.fromEntries(
    Object.entries(expected).map(([type, defs]) => [
      type,
      defs.map((d, position) => ({
        fieldKey: d.field,
        label: humanize(d.field),
        dataType: d.type as FieldToExtract["dataType"],
        position,
      })),
    ]),
  );
}
