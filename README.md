# AI Document Extractor

PDFs go in, an LLM pulls out values with a verbatim quote as evidence, and a person reviews every value. When a revised version of a document comes in, reviews whose evidence didn't change carry over, and only the changed values go back for review.

This README is the short tour. The full design (tables, SQL, the reasons behind each choice) is in **[ARCHITECTURE.md](ARCHITECTURE.md)**. Repo rules for coding agents are in [CLAUDE.md](CLAUDE.md).

---

## 1. Run it

You need Docker and an Anthropic API key.

```sh
cp .env.example .env        # then set ANTHROPIC_API_KEY
docker compose up
```

This starts Postgres, Redis, the API, the worker and the web app. It runs the migrations and seeds version 1 of the three sample documents from `fixtures/`, each with a queued extraction.

| Service | URL |
|---|---|
| Web | http://localhost:3000 |
| API | http://localhost:8000 |
| Postgres | `localhost:55432` (user `app`, password `app`, db `extractor`) |
| Redis | `localhost:56379` |

Without a key, the seeded documents end up `failed` with `llm_not_configured`. They don't hang. Add the key, restart, and click **Retry**.

### What to click first

1. Open http://localhost:3000. Each row's **Status** goes `Queued` → `Extracting` → `Review pending · 5 fields` within a few seconds.
2. Open the **invoice**. Each value sits beside the quote it came from. Approve a few and correct one (with a note). A correction must fit the field's type: try `abc` for `total_amount` and Save stays disabled with the expected format.
3. Open the **market report**. `median_household_income` isn't in the document, so it shows as a gap with its reason.
4. Back on the list, use **Upload new version** on the invoice and pick `fixtures/documents/invoice-001.v2.pdf`.
5. Open the invoice again. **Exactly two values need review** (`due_date` and `total_amount`), each showing the old value and its review beside the new one. The other three are marked **carried over** and keep your approvals and correction. The version switcher shows v1, read-only.

To try the failure cases: `docker compose restart worker` or `docker compose exec redis redis-cli FLUSHALL` in the middle of an extraction. Within about a minute the document completes or shows as failed with a Retry button: the 30 s lease has to expire, then the next reconciler pass (every 30 s) picks it up. It never stays stuck in `extracting`.

### Running on the host

```sh
pnpm install
docker compose up -d postgres redis migrate
pnpm dev                     # API :8000, worker, web :3000 (reads .env)
```

| Command | What it does |
|---|---|
| `pnpm turbo build \| test \| lint \| typecheck` | The Turbo pipeline (builds upstream packages and generates the Prisma client first). |
| `pnpm test:integration` | Testcontainers suites for the API and worker against real `postgres:17` and `redis:8`. Needs Docker. |
| `pnpm eval` | Runs the three fixtures through the real LLM and scores them (see §8). About $0.02. |
| `pnpm --filter @extractor/extraction extract fixtures/documents/invoice-001.pdf invoice` | One PDF through the real LLM; prints values, gaps, tokens and cost. |

---

## 2. Monorepo layout

pnpm workspaces + Turborepo. Packages are named `@extractor/<dir>`.

```
apps/
  api/          Fastify. HTTP only: never parses PDFs or calls the LLM.
  worker/       BullMQ consumer + reconciler. Its own process and container.
  web/          Vite + React + TanStack Query, served by nginx.
packages/
  core/         Pure logic, no I/O: evidence check, carry-over matcher, value comparison, format hints.
  db/           Prisma schema, hand-written SQL migrations, seed.
  extraction/   PDF → text (unpdf), prompt built from field definitions, LLM client (Anthropic + fake), queue helper, eval.
  contracts/    zod request/response schemas shared by the API and the web app.
  config/       Shared tsconfig and ESLint config.
```

**Why these boundaries:**
- **API and worker are separate apps.** They restart, scale and fail on their own, which is exactly what "kill a container mid-extraction" tests. An upload can never wait on the LLM, because the API has no LLM code.
- **`core` has no I/O.** The logic most likely to be wrong (evidence matching, carry-over) is unit-tested in milliseconds.
- **`contracts` is shared,** so the API and UI can't drift apart.
- **No further splitting.** More packages would add config, not clearer boundaries.

Turbo: `db:generate` runs before `build` and `typecheck`; `build` and `test` depend on `^build`; `lint` and `typecheck` are cached; integration tests are a separate uncached task. The Docker image uses `turbo prune`.

---

## 3. Schema

Full DDL: [ARCHITECTURE.md §3](ARCHITECTURE.md#3-schema).

```
document ─1:N─► document_version ─1:N─► extraction ─1:N─► llm_call
   │                 │
   type ─► field_definitions        (at most one extraction per version reaches 'extracted')
                     │
                     └─1:N─► extracted_value ─1:N─► review (append-only)
                               │                       │
          previous_value_id ───┘                       └─ carried_from_review_id
          (same field in the previous version)            (the review it was copied from)
```

- **Document types and fields are data** (`document_types`, `field_definitions`, seeded from `fixtures/expected-fields.json`). A new type or field is a row insert, not a migration. All values of all types live in one `extracted_values` table, so `reviews` has one real foreign key and full history.
- **Versions are immutable.** Each one keeps its own PDF and `parsed_text`.
- **PDFs live on a Docker volume, not in Postgres.** `document_versions.sha256` is the key; the file is written before the row commits, so a committed row always has its file. Bytes in the database would bloat backups, WAL and replicas as documents pile up. The store is a small interface (`put`/`get` in `packages/db/src/pdf-store.ts`), so moving to S3/GCS swaps one module. Evidence checks for version N always use N's text, even after N+1 exists.
- **An extraction is the durable job record:** status, attempt counter (also the fencing token), lease, error. Its `llm_calls` keep every prompt and raw response, failures included, with tokens and cost.
- **Every requested field gets a value row.** A gap is a row with `value = null` and a `gap_reason`, never a missing row.
- **Reviews are append-only.** A correction is a new review row beside the value; the LLM's value is never changed. The UI shows `corrected ?? extracted`. Review state (`pending`, `approved`, `corrected`, `carried_over`) is derived from the latest review, never stored.
- **Values are stored as text.** `data_type` (`string | date | money | number | percent`) is a format hint for the prompt and the UI. Typed columns were designed and dropped: nothing in the brief needs them, and the evidence check works on text.
- **Corrections are checked against the data type.** `checkValue` in `packages/core` accepts the hint's format plus small slips (thousands commas, a lowercase currency code, a trailing `%`) and stores the value in the same format the LLM is asked for, so corrected and extracted values compare alike. A date must be a real date. The API rejects anything else with `400 invalid_value`; the review form runs the same check before Save and uses a date picker for dates.

---

## 4. How extraction is coordinated

**Postgres is the only source of truth. Redis only delivers work.** A Redis job carries `{ extractionId }` and nothing else, so anything in Redis can be lost and rebuilt from Postgres.

| Postgres | Redis |
|---|---|
| Documents, versions (with each PDF's sha256), parsed text | BullMQ job `{ extractionId }` |
| Extraction status, attempts, leases, errors | Delivery and worker concurrency |
| Values, reviews, LLM prompts and responses | Nothing a user can see |

1. **Upload:** the PDF is written to the `pdfs` Docker volume, named by its sha256. Then one transaction inserts the version, makes it current, supersedes any in-flight extraction of an older version, and inserts a `queued` extraction. The API returns `202`, then enqueues (job id = extraction id) as a best effort. If Redis is down, the `queued` row is still there.
2. **Claim:** the worker moves the row to `extracting` with a 30 s lease and bumps `attempt`. If no row matches (duplicate delivery, superseded, already done), it drops the job. The lease is renewed every 10 s.
3. **Extract:** parse the PDF (stored once), build the prompt from the field definitions, call the LLM, store the call in `llm_calls`, check each field's evidence.
4. **Commit:** one transaction locks the document row, then sets `extracted` only `WHERE status='extracting' AND attempt=$myAttempt`. If that matches nothing (lease lost or superseded), the result is thrown away. Otherwise carry-over runs and the values are inserted. This is the only place values are written.
5. **Reconciler** (in the worker, on boot and every 30 s): re-enqueues `queued` extractions that have no Redis job, and requeues `extracting` ones whose lease expired (up to 3 attempts, then `failed` with `worker_lost`).

**When things fail:**

| What happens | Result |
|---|---|
| Worker restarted or killed mid-extraction | Lease expires, reconciler requeues, extraction completes. |
| `FLUSHALL` + restart | All jobs are gone; the reconciler re-enqueues from Postgres. An extraction that was mid-flight recovers in about a minute (30 s lease expiry + up to 30 s until the next reconciler pass). No value or review is lost, because none were in Redis. |
| Same version extracted twice (retry, crash, double click) | Only one commit can pass the fencing check; `UNIQUE (version, field)` and "one `extracted` per version" back it up in the database. |
| LLM or parse error | Extraction is `failed` with an `error_code` shown in the UI. **Retry** adds a new `queued` extraction; the failed one stays as history. |
| PDF has no text layer (e.g. a scan) | Fails with `no_text` before any LLM call. OCR is a cut. |
| Text longer than 100,000 characters | Fails with `text_too_long` before any LLM call. We don't cut the text, because fields in the dropped part would come back as false "not found" gaps. |
| Redis down during upload | Rows are committed; the reconciler delivers once Redis is back. |

---

## 5. Decisions the brief left open

| Question | Choice | Why |
|---|---|---|
| Correction: replace or annotate? | **Annotate.** A correction is a new review row; the extracted value never changes. | The LLM's output stays auditable, and reviews stay append-only. |
| New version while the old one is extracting? | **Supersede.** The new version becomes current; the old extraction is marked `superseded`, and if its worker finishes anyway, the fenced commit discards the result. | The newest upload wins and nobody reviews a stale version. The superseded version stays stored. |
| What does "unchanged" mean? | Same normalized value **and** the previous version's quote still appears verbatim in the new text (at least 8 characters). | It compares content, not position, so text shifting around doesn't matter. It doesn't need the LLM to pick the same quote twice. It errs toward re-review, never toward carrying over a wrong approval. Gaps never carry over. |
| Store parsed text or re-parse? | **Store it** on the version, written once. | Version N's evidence and highlighting always use N's exact text. |
| One status or two on the list? | **One Status column:** `Queued`, `Extracting`, `Failed`, `Review pending · N fields` (links to the document, with a gap count) or `All reviewed`. | Extraction status and review progress answer one question: what does this document need from me? Review state only exists once it's extracted. The header counts total documents, files to review and failed extractions. |
| Poll, stream or refresh? | **Poll every 2 s, only while a visible document is `queued` or `extracting`.** | Status changes a few times per document, for a single user. SSE would add pub/sub and reconnect logic for nothing. |
| Where do retries live? | **Postgres.** BullMQ has `attempts: 1`; LangChain's built-in retries handle transient LLM errors inside the job. | One place owns retry state, and it survives a Redis flush. |
| Reviews on an old version? | **Rejected with `409`.** Old versions stay readable. | Carry-over reads the baseline under a lock; allowing edits to it would race. |
| LLM provider and model | Anthropic via LangChain, structured output; `LLM_MODEL` defaults to Claude Sonnet 5.5. | We already had a key. Haiku also scored 16/16 at ~13× lower cost on our small eval (§8), so a deploy could set `LLM_MODEL=claude-haiku-5-5`, after a bigger eval. |
| How do we know the extraction is good? | **An evaluator** (`pnpm eval`), even though the brief doesn't ask for one. It runs the fixtures through the real LLM and checks every field against expected values, gaps included (§8). | Any LLM feature needs evals. Without one, a prompt or model change is a guess. Ours is small (3 documents), so it's a smoke test for now, not proof of accuracy (§8). |
| Hallucination defense | Evidence must appear verbatim (only whitespace collapsed) in that version's text, or the field becomes a gap with `evidence_not_in_text`. | Required by the brief, and cheap to check. |

---

## 6. Tests

What's most likely to break is tested hardest:

- **`core` unit tests:** evidence matching (line breaks, an invented quote becomes a gap), value comparison, the carry-over matrix, correction checks per data type.
- **API integration tests** (Testcontainers Postgres): uploads, supersede under concurrency, read endpoints, reviews (`409` on old versions, `400 invalid_value` for a correction that doesn't fit its type), retry, enqueue after the response.
- **Worker integration tests** (Testcontainers Postgres + Redis, fake LLM): duplicate delivery gives one set of values, a zombie worker's commit is rejected, `FLUSHALL` recovery, expired lease requeued then failed after 3 attempts, LLM failure → retry → extracted, invoice v1 → v2 gives exactly 2 changed + 3 carried over, chains across 3 versions, superseded versions skipped.
- **Extraction and web unit tests:** prompt/schema building, error mapping, eval scoring, UI grouping, polling, row status, tab and search logic.

Tests never call the real LLM; they use a fake provider.

---

## 7. Cut for time, and what's next

**Cut:**
- Auth and multiple users. Reviews record what and when, not who.
- A side pane with the document text and the quote highlighted, and rendering the PDF itself. Each value shows its quote instead.
- Version-history, parsed-text and value-history endpoints. `GET /documents/:id?version=n` covers what the UI needs.
- Typed value storage, and type checks on the LLM's own values (values are text; only reviewer corrections are checked).
- The planned `chaos.sh` script (kill worker + `FLUSHALL` against the running stack). The same scenarios are covered by the worker integration tests and were checked by hand on compose.
- OCR for scanned PDFs (they fail as `no_text`), SSE, and deployment.
- The UI list shows the first 100 documents; the API itself is keyset-paginated.

**Next:**
1. The chaos script in CI against the compose stack.
2. The highlighted-text side pane.
3. Switch the default model to Haiku once the eval set has harder cases.
4. Grow the eval set from reviewer corrections (they're labelled data).

---

## 8. Eval results

`pnpm eval` runs the three fixtures through the real LLM and checks every field against `packages/extraction/eval/expected-values.json` (including that `median_household_income` comes back as a gap). Run on 2026-11-28:

| Model | Fields correct | Cost (3 docs) | Time |
|---|---|---|---|
| Claude Sonnet 5.5 (default) | 16 / 16 | $0.0203 | 7.7 s |
| Claude Haiku 5.5 | 16 / 16 | $0.0015 | 15.2 s |

**Read this with care: 16/16 does not mean the models are perfect.** The eval has only 3 one-page documents and 16 fields, each run once. That's a smoke test, not a measure of accuracy. It shows the pipeline works end to end and that Haiku isn't obviously worse, but it can't separate the two models or predict how they do on longer, messier or scanned documents. With the deadline we didn't build a bigger set. The next step is more documents, harder cases (tables, multi-page, near-duplicate values) and several runs per model.

Haiku was about 13× cheaper and about 2× slower in this run.

---

## 9. At 10,000 documents

**The schema isn't the bottleneck.** Measured on Postgres 17 with synthetic data (`EXPLAIN ANALYZE`): the detail page takes 0.08 ms and the list page with progress counts 0.7 ms, at both 10k and 1M documents. Details in [ARCHITECTURE.md §11](ARCHITECTURE.md#11-at-10000-documents-and-beyond).

What would change:
- **LLM throughput and cost.** 10k documents at ~10 s each is ~28 hours one at a time. Raise worker concurrency, use BullMQ's rate limiter for provider limits, track spend per document, and use Haiku.
- **Storage.** Move PDFs from the Docker volume to object storage (S3/GCS), so api and worker can run on separate hosts; the keys stay the same. Move `parsed_text` to its own table.
- **`llm_calls` grows fastest.** Partition by month and archive raw responses.
- **Progress counts.** Keep the list query in raw SQL, or store counts on the version row.
- **Search by field value** is the weak spot of one generic values table (~5 ms at 1M). If it becomes a feature, add per-type materialized views.
- **Prompt regressions.** With more document types, run the eval on every prompt change, using corrected reviews as test cases.
