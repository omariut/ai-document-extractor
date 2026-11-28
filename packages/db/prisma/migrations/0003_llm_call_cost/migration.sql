-- Cost of each LLM call in USD (ARCHITECTURE.md §5). NULL when the model has no
-- entry in the price table, or when the call failed before any usage was reported.
ALTER TABLE "llm_calls" ADD COLUMN "cost_usd" DECIMAL(12,6);
