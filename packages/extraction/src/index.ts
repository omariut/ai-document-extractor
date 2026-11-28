// PDF → text, prompt + schema builder, LLM providers (Anthropic via LangChain + fake).
export { ExtractionError, type ExtractionErrorCode } from "./errors.js";
export {
  extract,
  MAX_TEXT_CHARS,
  type ExtractedField,
  type ExtractInput,
  type ExtractionResult,
  type LlmCallRecord,
} from "./extract.js";
export { FakeChatModel, fakeProvider, type FakeReply } from "./fake.js";
export { createAnthropicProvider, DEFAULT_MODEL, type LlmProvider } from "./model.js";
export { parsePdf } from "./pdf.js";
export { costUsd, PRICES_PER_MILLION } from "./pricing.js";
export { buildPrompt, SYSTEM_PROMPT, type FieldToExtract, type Prompt } from "./prompt.js";
export {
  createExtractionQueue,
  enqueueExtraction,
  EXTRACTION_QUEUE,
  extractionJobSchema,
  producerConnection,
  workerConnection,
  type ExtractionJob,
} from "./queue.js";
