# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Working notes for Claude Code in this repo. Keep this file short; the design lives in `ARCHITECTURE.md`.

## What this is
Take-home for Lomi Labs (brief: `README.md` at commit `c207d74`, due **2026-11-28 23:59 UTC**). PDFs → LLM extraction with verbatim evidence → human review → re-extraction with review carry-over. Single user, no auth, no reviewer identity: keep it simple.

## Read first
- `README.md`: the project README for a new engineer (run it, layout, schema, coordination, decisions, cuts, eval). The original brief is `git show c207d74:README.md`; requirements marked "we test them" are non-negotiable.
- `ARCHITECTURE.md`: the agreed design (schema, coordination, carry-over, API, UI). If code and that doc disagree, fix one of them in the same PR.
- `fixtures/`: sample PDFs, `documents.json` (seed v1 only), `expected-fields.json` (source for `field_definitions`).

## Invariants: never break these
1. **Postgres is the only source of truth.** Redis carries `{ extractionId }` jobs and nothing else. Never store values, statuses or results only in Redis.
2. **Uploads never wait on parsing or the LLM.** The API commits rows, enqueues as a best effort, and returns `202`.
3. **Values are written only in the fenced commit transaction** (`status='extracting' AND attempt=$myAttempt`, under the document-row lock). There's no other write path for `extracted_values`.
4. **Versions are immutable.** Evidence validation and highlighting for version N use N's own `parsed_text`.
5. **Evidence must appear verbatim** (whitespace-collapsed only) in that version's text. Otherwise the field is a gap with a reason. Never keep an unverified value, and never guess.
6. **Reviews are append-only.** Never update or delete a review or an extracted value. Corrections are new review rows.
7. **Document types and fields are data** (`document_types`, `field_definitions`). Never hard-code a field list or add a per-type table. Data-type behaviour lives only in the registry in `packages/core`.
8. **Every LLM call's prompt and raw response is stored in `llm_calls`**, including failed calls.

## Layout
- `apps/api` (Fastify): HTTP only.
- `apps/worker`: BullMQ consumer + reconciler.
- `apps/web`: Vite + React.
- `packages/core`: pure logic, no I/O.
- `packages/db`: Prisma schema and migrations.
- `packages/extraction`: PDF parsing, prompts, LLM client.
- `packages/contracts`: zod schemas shared by api and web.
- `packages/config`: shared tsconfig bases and ESLint config.

Workspace packages are named `@extractor/<dir>` (e.g. `@extractor/core`).

## Commands
<!-- Keep these accurate as packages gain scripts. -->
- `docker compose up`: the full stack, with migrations and seed. Web on :3000, API on :8000; Postgres on host :55432, Redis on host :56379.
- `pnpm turbo build | test | lint | typecheck` (Turbo builds upstream packages and runs `db:generate` first).
- One package: `pnpm turbo test --filter=@extractor/core`.
- One test: `pnpm --filter @extractor/core exec vitest run src/index.test.ts -t "<name>"` (Vitest everywhere).
- `pnpm test:integration`: Testcontainers suites (needs Docker, uncached). `apps/api` and `apps/worker` run `*.int.test.ts` against a migrated, seeded `postgres:17` (the worker also gets `redis:8`); `pnpm test` excludes them.
- Prisma client: `pnpm --filter @extractor/db db:generate` (output in `packages/db/src/generated`).
- `pnpm --filter @extractor/extraction extract fixtures/documents/invoice-001.pdf invoice`: runs one PDF through the real LLM (needs `ANTHROPIC_API_KEY` in `.env`) and prints values, gaps, tokens and cost. Costs about $0.01 per run. With `LANGSMITH_TRACING=true` in `.env`, each run is traced to LangSmith.
- `pnpm eval` (or `LLM_MODEL=claude-haiku-5-5 pnpm eval`): runs the 3 fixtures through the real LLM and scores them against `packages/extraction/eval/expected-values.json` (per-field pass/fail, tokens, cost, time). About $0.02 with Sonnet. Not part of CI.
- `pnpm db:demo` (dev only, after `pnpm build`, with `DATABASE_URL` from `.env`): fills the 3 seeded v1 documents with fake extraction results and real quotes, bypassing the worker. Safe to rerun; compose never runs it.
- Running apps on the host (`pnpm dev`): copy `.env.example` to `.env`; it points at compose's Postgres/Redis host ports.

## Conventions
- TypeScript strict. zod at every boundary (HTTP, LLM output, env).
- Tricky SQL (claims, fenced commits, list and progress queries) is raw SQL through Prisma `$queryRaw`, not ORM `include` chains.
- CHECK constraints and partial unique indexes are hand-written in the SQL migrations (`packages/db/prisma/migrations`), because Prisma's DSL can't express them. Edit the SQL, not just `schema.prisma`.
- LLM: Anthropic through LangChain (`@langchain/anthropic`), `LLM_MODEL` defaulting to `claude-sonnet-5-5`, structured output with `method: "jsonSchema"`. Don't set `temperature` or force a tool: Sonnet 5.5 rejects both. Tests use the fake provider (`fakeProvider`) and never call the real API.
- Tests: unit tests for `packages/core`; integration tests with Testcontainers for coordination (duplicates, fencing, `FLUSHALL`, supersede, carry-over).

## Git workflow
- **Never commit, push or open a PR without the user's explicit approval**, even when the task names a branch or PR. Finish the work, show the changes and checks, then ask.
- Never commit to `main`. One branch per **substantial** unit of work (e.g. a whole layer or feature, not a single file). Merge through PRs.
- Push to `origin` (`omariut/ai-document-extractor`) and open PRs against its `main`. **Never** push or open PRs against `upstream` (Lomi-Labs).
- Don't merge PRs; the user merges.
- End commit messages with the `Co-Authored-By` trailer.

## Working with the user
- Give a clear verdict first, backed by evidence (benchmarks, `EXPLAIN ANALYZE`, tests). Concede where they're right.
- When asked to focus on one area, change only that area.
- Prefer minimal scope; don't add features nobody asked for. Document deliberate cuts in the README.
