import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ExtractionError } from "./errors.js";

export const DEFAULT_MODEL = "claude-sonnet-5-5";

/** A LangChain chat model plus the model name we record and price. */
export interface LlmProvider {
  model: string;
  chat: BaseChatModel;
}

/**
 * The real provider. Reads ANTHROPIC_API_KEY and LLM_MODEL (default
 * claude-sonnet-5-5). Temperature and thinking are left at the model's
 * defaults: Sonnet 5.5 rejects non-default sampling values.
 */
export function createAnthropicProvider(env: NodeJS.ProcessEnv = process.env): LlmProvider {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    throw new ExtractionError(
      "llm_not_configured",
      "ANTHROPIC_API_KEY is not set, so extraction can't call the LLM.",
    );
  }
  const model = env.LLM_MODEL?.trim() || DEFAULT_MODEL;
  // maxTokens stays well under the SDK's non-streaming timeout limit.
  return { model, chat: new ChatAnthropic({ apiKey, model, maxTokens: 16_000 }) };
}
