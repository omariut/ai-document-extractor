import { validateField, type FieldResult } from "@extractor/core";
import type { AIMessage } from "@langchain/core/messages";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import { ExtractionError } from "./errors.js";
import type { LlmProvider } from "./model.js";
import { costUsd } from "./pricing.js";
import { buildPrompt, sortFields, type FieldToExtract, type RawAnswers } from "./prompt.js";

/** About 25k tokens. Longer text fails instead of being cut (cutting would fake "not found" gaps). */
export const MAX_TEXT_CHARS = 100_000;

/** Everything llm_calls needs, for successful and failed calls alike. */
export interface LlmCallRecord {
  model: string;
  prompt: { system: string; user: string; schema: unknown };
  rawResponse: unknown;
  error: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  latencyMs: number;
}

export type ExtractedField = FieldResult & { fieldKey: string };

export interface ExtractionResult {
  fields: ExtractedField[];
  call: LlmCallRecord;
}

export interface ExtractInput {
  documentType: string;
  fields: readonly FieldToExtract[];
  text: string;
  provider: LlmProvider;
  maxTextChars?: number;
  /** Extra metadata on the LangSmith trace (e.g. documentId, extractionId, attempt). */
  traceMetadata?: Record<string, string | number>;
}

export async function extract(input: ExtractInput): Promise<ExtractionResult> {
  const { documentType, fields, text, provider } = input;
  const maxTextChars = input.maxTextChars ?? MAX_TEXT_CHARS;
  if (text.trim() === "") {
    throw new ExtractionError("no_text", "The PDF has no text layer (scanned PDFs need OCR).");
  }
  if (text.length > maxTextChars) {
    throw new ExtractionError(
      "text_too_long",
      `The PDF text is ${text.length} characters; the limit is ${maxTextChars}.`,
    );
  }

  const prompt = buildPrompt(documentType, fields, text);
  const promptRecord = {
    system: prompt.system,
    user: prompt.user,
    schema: z.toJSONSchema(prompt.schema),
  };
  const structured = provider.chat.withStructuredOutput(prompt.schema, {
    name: "record_fields",
    method: "jsonSchema",
    includeRaw: true,
  });

  const started = performance.now();
  let raw: AIMessage;
  let parsed: RawAnswers | null;
  try {
    // Traced to LangSmith when LANGSMITH_TRACING=true (no-op otherwise).
    ({ raw, parsed } = (await structured.invoke(
      [new SystemMessage(prompt.system), new HumanMessage(prompt.user)],
      {
        runName: `extract_fields:${documentType}`,
        tags: ["extraction", documentType, provider.model],
        metadata: {
          documentType,
          model: provider.model,
          fieldCount: fields.length,
          textChars: text.length,
          ...input.traceMetadata,
        },
      },
    )) as { raw: AIMessage; parsed: RawAnswers | null });
  } catch (error) {
    const call = record(provider.model, promptRecord, null, started, String(error));
    throw new ExtractionError("llm_error", `LLM call failed: ${String(error)}`, call, {
      cause: error,
    });
  }

  if (parsed === null) {
    const stopReason = raw.response_metadata?.stop_reason as string | undefined;
    const message = `The LLM answer did not match the field schema (stop_reason: ${stopReason ?? "unknown"}).`;
    throw new ExtractionError(
      "llm_error",
      message,
      record(provider.model, promptRecord, raw, started, message),
    );
  }

  const answers = parsed;
  return {
    fields: sortFields(fields).map((f) => {
      const answer = answers[f.fieldKey];
      const result = validateField(text, {
        value: answer?.value ?? null,
        evidence: answer?.evidence ?? null,
        notFoundReason: answer?.not_found_reason ?? null,
      });
      return { fieldKey: f.fieldKey, ...result };
    }),
    call: record(provider.model, promptRecord, raw, started, null),
  };
}

function record(
  model: string,
  prompt: LlmCallRecord["prompt"],
  raw: AIMessage | null,
  started: number,
  error: string | null,
): LlmCallRecord {
  const inputTokens = raw?.usage_metadata?.input_tokens ?? null;
  const outputTokens = raw?.usage_metadata?.output_tokens ?? null;
  return {
    model,
    prompt,
    rawResponse: raw ? raw.toDict() : null,
    error,
    inputTokens,
    outputTokens,
    costUsd: costUsd(model, inputTokens, outputTokens),
    latencyMs: Math.round(performance.now() - started),
  };
}
