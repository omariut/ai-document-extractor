// PDF → text, prompt + tool-schema builder, LLM client (Anthropic + fake).
import type { DataType } from "@extractor/core";

export interface FieldToExtract {
  fieldKey: string;
  label: string;
  dataType: DataType;
  hint?: string;
}
