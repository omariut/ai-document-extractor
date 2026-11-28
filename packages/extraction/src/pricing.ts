/**
 * USD per million tokens, Anthropic first-party rates (checked 2026-11-28).
 * Haiku 5.5's rate is for prompts up to 100K tokens; the text limit keeps us there.
 */
export const PRICES_PER_MILLION: Readonly<Record<string, { input: number; output: number }>> = {
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

/** Cost of one call in USD, or null when the model's price is unknown or tokens are missing. */
export function costUsd(
  model: string,
  inputTokens: number | null,
  outputTokens: number | null,
): number | null {
  const price = PRICES_PER_MILLION[model];
  if (!price || inputTokens === null || outputTokens === null) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}
