import type { LlmCallRecord } from "./extract.js";

/**
 * Stable codes the worker stores in `extractions.error_code`.
 * - llm_not_configured: no API key, so the model was never called
 * - no_text / text_too_long: the parsed text can't be sent (checked before any call)
 * - parse_error: the PDF could not be read
 * - llm_error: the call failed or the answer didn't fit the schema
 */
export type ExtractionErrorCode =
  | "llm_not_configured"
  | "no_text"
  | "text_too_long"
  | "parse_error"
  | "llm_error";

export class ExtractionError extends Error {
  override readonly name = "ExtractionError";

  constructor(
    readonly code: ExtractionErrorCode,
    message: string,
    /** Present when the model was called, so failed calls can still go to llm_calls. */
    readonly call?: LlmCallRecord,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}
