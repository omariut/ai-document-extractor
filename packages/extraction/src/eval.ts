// Dev evaluator: runs each fixture through the real LLM (LLM_MODEL) and scores
// the result against eval/expected-values.json. No DB, no queue, no CI gating.
// Usage: pnpm eval   (or LLM_MODEL=claude-haiku-5-5 pnpm eval)
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { FieldResult } from "@extractor/core";
import { awaitAllCallbacks } from "@langchain/core/callbacks/promises";
import { z } from "zod";
import { fieldPasses } from "./eval-compare.js";
import { loadFieldDefinitions, repoRoot } from "./fixtures.js";
import { createAnthropicProvider, extract, ExtractionError, parsePdf } from "./index.js";

const expectedValuesSchema = z.object({
  fixtures: z.array(
    z.object({
      file: z.string(),
      type: z.string(),
      /** null = the field is not in the document and must come back as a gap. */
      expected: z.record(z.string(), z.string().nullable()),
    }),
  ),
});

function show(result: FieldResult | undefined): string {
  if (!result) return "(missing)";
  return result.kind === "value" ? result.value : `gap (${result.gapReason})`;
}

async function main(): Promise<number> {
  const { fixtures } = expectedValuesSchema.parse(
    JSON.parse(
      await readFile(resolve(repoRoot, "packages/extraction/eval/expected-values.json"), "utf8"),
    ),
  );
  const definitions = await loadFieldDefinitions();
  const provider = createAnthropicProvider();

  let passed = 0;
  let total = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;
  let costKnown = true;
  const started = performance.now();

  for (const fixture of fixtures) {
    const fields = definitions[fixture.type];
    if (!fields) throw new Error(`Unknown document type "${fixture.type}" in ${fixture.file}`);
    const keys = fields.map((f) => f.fieldKey).sort().join(",");
    if (Object.keys(fixture.expected).sort().join(",") !== keys) {
      throw new Error(`${fixture.file}: expected values must list exactly these fields: ${keys}`);
    }

    let results = new Map<string, FieldResult>();
    let header: string;
    try {
      const text = await parsePdf(new Uint8Array(await readFile(resolve(repoRoot, fixture.file))));
      const result = await extract({ documentType: fixture.type, fields, text, provider });
      results = new Map(result.fields.map((f) => [f.fieldKey, f]));
      inputTokens += result.call.inputTokens ?? 0;
      outputTokens += result.call.outputTokens ?? 0;
      if (result.call.costUsd === null) costKnown = false;
      else cost += result.call.costUsd;
      header = `${(result.call.latencyMs / 1000).toFixed(1)}s`;
    } catch (error) {
      // One failed document fails its fields; the run carries on.
      if (!(error instanceof ExtractionError)) throw error;
      header = `ERROR ${error.code}: ${error.message}`;
      inputTokens += error.call?.inputTokens ?? 0;
      outputTokens += error.call?.outputTokens ?? 0;
    }

    console.log(`\n${fixture.type} (${basename(fixture.file)})  ${header}`);
    const width = Math.max(...fields.map((f) => f.fieldKey.length));
    for (const field of fields) {
      const expected = fixture.expected[field.fieldKey] ?? null;
      const got = results.get(field.fieldKey);
      const ok = fieldPasses(field.dataType, expected, got);
      total += 1;
      if (ok) passed += 1;
      console.log(
        `  ${ok ? "PASS" : "FAIL"}  ${field.fieldKey.padEnd(width)}  expected ${(expected ?? "gap").padEnd(30)}  got ${show(got)}`,
      );
    }
  }

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const pct = total === 0 ? 0 : Math.round((passed / total) * 100);
  const costText = costKnown ? `$${cost.toFixed(4)}` : "cost unknown";
  console.log(
    `\nmodel ${provider.model} · ${passed}/${total} passed (${pct}%) · ` +
      `${inputTokens.toLocaleString("en-US")} in / ${outputTokens.toLocaleString("en-US")} out tokens · ` +
      `${costText} · ${seconds}s`,
  );
  return 0;
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof ExtractionError ? `${error.code}: ${error.message}` : error);
    return 1;
  })
  // Flush LangSmith traces (if enabled) before exiting.
  .then(async (code) => {
    await awaitAllCallbacks();
    process.exit(code);
  });
