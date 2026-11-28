import {
  BaseChatModel,
  type BaseChatModelParams,
} from "@langchain/core/language_models/chat_models";
import {
  assembleStructuredOutputPipeline,
  createContentParser,
} from "@langchain/core/language_models/structured_output";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import type { LlmProvider } from "./model.js";

export interface FakeReply {
  /** The model's text answer (JSON for structured output). */
  text: string;
  inputTokens?: number;
  outputTokens?: number;
}

/**
 * A deterministic chat model for tests: replies with fixed text and usage.
 * Structured output goes through LangChain's real JSON-schema parser, the
 * same one ChatAnthropic uses with method "jsonSchema".
 */
export class FakeChatModel extends BaseChatModel {
  readonly calls: BaseMessage[][] = [];

  constructor(
    private readonly reply: FakeReply | (() => FakeReply),
    params: BaseChatModelParams = {},
  ) {
    super(params);
  }

  _llmType(): string {
    return "fake";
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls.push(messages);
    const reply = typeof this.reply === "function" ? this.reply() : this.reply;
    const inputTokens = reply.inputTokens ?? 1000;
    const outputTokens = reply.outputTokens ?? 200;
    const message = new AIMessage({
      content: reply.text,
      response_metadata: { stop_reason: "end_turn" },
      usage_metadata: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
      },
    });
    return { generations: [{ text: reply.text, message }] };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override withStructuredOutput(schema: any, config?: any): any {
    return assembleStructuredOutputPipeline(this, createContentParser(schema), config?.includeRaw);
  }
}

export function fakeProvider(
  reply: FakeReply | (() => FakeReply),
  model = "claude-sonnet-5-5",
): LlmProvider & { chat: FakeChatModel } {
  return { model, chat: new FakeChatModel(reply) };
}
