// Dev CLI: runs one PDF through the real LLM and prints the result. No DB, no queue.
// Usage (from the repo root): pnpm --filter @extractor/extraction extract <pdf> <document-type>
// Relative PDF paths resolve from the repo root.
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDataType } from "@extractor/core";
import { awaitAllCallbacks } from "@langchain/core/callbacks/promises";
import { z } from "zod";
import {
  createAnthropicProvider,
  extract,
  ExtractionError,
  parsePdf,
  type FieldToExtract,
} from "./index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const expectedFieldsSchema = z.record(
  z.string(),
  z.array(z.object({ field: z.string(), type: z.string().refine(isDataType) })),
);

/** Same labels as the seed (packages/db/src/seed.ts). */
function humanize(key: string): string {
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

async function main(): Promise<void> {
  const [pdfArg, documentType] = process.argv.slice(2);
  if (!pdfArg || !documentType) {
    console.error("Usage: extract <pdf> <document-type>");
    process.exit(2);
  }
  const expected = expectedFieldsSchema.parse(
    JSON.parse(await readFile(resolve(repoRoot, "fixtures/expected-fields.json"), "utf8")),
  );
  const defs = expected[documentType];
  if (!defs) {
    console.error(
      `Unknown document type "${documentType}". Known: ${Object.keys(expected).join(", ")}`,
    );
    process.exit(2);
  }
  const fields: FieldToExtract[] = defs.map((d, position) => ({
    fieldKey: d.field,
    label: humanize(d.field),
    dataType: d.type as FieldToExtract["dataType"],
    position,
  }));

  const text = await parsePdf(new Uint8Array(await readFile(resolve(repoRoot, pdfArg))));
  const result = await extract({
    documentType,
    fields,
    text,
    provider: createAnthropicProvider(),
  });

  for (const f of result.fields) {
    if (f.kind === "value") {
      console.log(`✔ ${f.fieldKey} = ${f.value}`);
      console.log(`    evidence [${f.evidenceStart}-${f.evidenceEnd}]: ${JSON.stringify(f.evidence)}`);
    } else {
      console.log(`✘ ${f.fieldKey}: gap (${f.gapReason}) ${f.detail}`);
      if (f.evidence) console.log(`    rejected evidence: ${JSON.stringify(f.evidence)}`);
    }
  }
  const { call } = result;
  const cost = call.costUsd === null ? "unknown" : `$${call.costUsd.toFixed(5)}`;
  console.log(
    `\nmodel ${call.model} · ${call.inputTokens} in / ${call.outputTokens} out tokens · ${cost} · ${call.latencyMs} ms`,
  );
}

main()
  .then(() => 0, (error: unknown) => {
    if (error instanceof ExtractionError) {
      console.error(`${error.code}: ${error.message}`);
      if (error.call) console.error(JSON.stringify(error.call.rawResponse, null, 2));
    } else {
      console.error(error);
    }
    return 1;
  })
  // Flush LangSmith traces before exiting; they are sent in the background.
  .then(async (code) => {
    await awaitAllCallbacks();
    if (process.env.LANGSMITH_TRACING === "true") {
      console.log(`trace sent to LangSmith project "${process.env.LANGSMITH_PROJECT ?? "default"}"`);
    }
    process.exit(code);
  });
