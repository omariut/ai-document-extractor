# Architecture — AI Document Extractor

PDFs go in, an LLM extracts values with verbatim evidence, and a person reviews every value. Revised versions carry over reviews whose evidence didn't change.

**The core rule: Postgres is the only source of truth. Redis only delivers work.** Anything in Redis can be lost and rebuilt from Postgres.

**Scope assumption:** single user, no auth. Anyone who can reach the UI can use the API, the database and the extraction services. Reviews record *what* changed and *when*, not *who*.

---

## 1. Monorepo layout (pnpm workspaces + Turborepo)

```
apps/
  api/          Fastify + zod. HTTP only; never parses PDFs or calls the LLM.
  worker/       BullMQ consumer + reconciler loop. Own process and container.
  web/          Vite + React + TanStack Query, built and served by nginx.
packages/
  core/         Pure domain logic, no I/O:
                  - data-type registry (format hint per data type, value comparator)
                  - evidence validation
                  - carry-over matcher, value/document status derivation
  db/           Prisma schema, SQL migrations, client, seed (reads fixtures/)
  extraction/   PDF → text (unpdf), prompt + schema builder (from field_definitions),
                LLM via LangChain (ChatAnthropic + deterministic fake for tests)
  contracts/    zod request/response schemas shared by api and web
  config/       shared tsconfig and eslint config
```

**Where the boundaries are, and why:**
- **API and worker are separate apps.** They restart, scale and fail independently, which is what the restart and kill-container requirements test.
- **`core` has no I/O.** The risky logic (evidence, carry-over, value comparison) is unit-tested in milliseconds.
- **`contracts` is shared** so the API and the UI can't drift apart.
- **Nothing is split further.** More packages would add config, not clearer boundaries.

**Turbo pipeline (`turbo.json`):**
- `db#generate` runs before `build` and `typecheck`.
- `build` depends on `^build`.
- `test` depends on `^build`. Integration tests are a separate `test:integration` task that needs Docker.
- `lint` and `typecheck` run in parallel and are cached.
- The Dockerfiles use `turbo prune --docker <app>`.

---

## 2. Runtime topology

```
 web ──HTTP (poll)──► api ──txn──► Postgres ◄──txn── worker ──► LLM
                       │                               ▲
                       └─ enqueue(jobId = extraction.id) ─► Redis / BullMQ
                                    reconciler (in worker) ── re-enqueues from Postgres
```

`docker compose up` starts these services:
- `postgres` and `redis` (both with healthchecks)
- `migrate`: one-shot. Runs `prisma migrate deploy`, then the seed. The seed upserts document types and field definitions from `fixtures/expected-fields.json`, and v1 of each document from `fixtures/documents.json`, keyed on `external_id` so re-running it changes nothing. Each seeded version gets a `queued` extraction.
- `api` and `worker`, which wait for `migrate` to complete successfully
- `web`

`ANTHROPIC_API_KEY` comes from `.env`. If it's missing, seeded extractions fail visibly with `error_code = 'llm_not_configured'`. They don't hang.

---

## 3. Schema

### 3.1 Design principle
**Document types and their fields are data. Values are text.**
- **Data:** the open set (`invoice`, `lease`, `market_report`, …) lives in `document_types` and `field_definitions`. Adding a type or a field means inserting rows: no migration, no code change.
- **Values are stored as text** (`value`, `corrected_value`). `data_type` (`string | date | money | number | percent`) is a plain `text` label on the field definition. It tells the LLM which format to use and the UI how to display the value. It doesn't pick a column or drive any DB constraint.
- **Why not typed columns:** an earlier draft had `value_text / value_number / value_currency / value_date`, a CHECK per data type and composite FKs to keep `data_type` consistent across three tables. That meant a lot of validation for something the brief doesn't need. Nothing in the brief requires typed storage, and the hallucination defense (verbatim evidence) works on text. The cost: carry-over compares normalized strings, not real numbers or dates (§3.4).
- **Why not one table per type:** every value of every type is one row in one table, so a single `reviews` table can hold a real foreign key to every value. That's what gives a complete review history across versions. Per-type wide tables would need a migration per type and polymorphic review references.
- **Measured cost of the extra joins:** detail page 0.08 ms, list page 0.7 ms, at both 10k and 1M documents (Postgres 17, `EXPLAIN ANALYZE`). See §11.

### 3.2 Tables

```sql
CREATE TYPE extraction_status AS ENUM ('queued','extracting','extracted','failed','superseded');
CREATE TYPE change_kind       AS ENUM ('new','unchanged','changed');
CREATE TYPE review_action     AS ENUM ('approve','correct');

-- ── Type definitions (data, seeded from fixtures/expected-fields.json) ──────────
CREATE TABLE document_types (
  key          text PRIMARY KEY,                 -- 'invoice'
  name         text NOT NULL,                    -- 'Invoice'
  description  text,                             -- context for the prompt
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE field_definitions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_type  text NOT NULL REFERENCES document_types(key),
  field_key      text NOT NULL,                  -- 'total_amount'
  data_type      text NOT NULL,                  -- 'money': format hint for prompt + UI (zod-checked at seed)
  label          text NOT NULL,                  -- 'Total amount'
  hint           text,                           -- 'Final amount due, incl. tax'
  position       int  NOT NULL,
  deprecated_at  timestamptz,                    -- retire, never delete
  UNIQUE (document_type, field_key)
);

-- ── Documents & immutable versions ───────────────────────────────────────────
CREATE TABLE documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id         text UNIQUE,               -- 'doc-invoice-001' (seed key)
  document_type       text NOT NULL REFERENCES document_types(key),  -- fixed for life
  title               text NOT NULL,
  current_version_id  uuid UNIQUE,               -- FK added below; a version is current for at most one document
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE document_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid NOT NULL REFERENCES documents(id),
  version_no   int  NOT NULL,
  sha256       text  NOT NULL,                  -- key of the PDF file in the PdfStore (PDF_DIR)
  parsed_text  text,                             -- written once by the worker
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_no)
);
ALTER TABLE documents ADD FOREIGN KEY (current_version_id) REFERENCES document_versions(id);
CREATE INDEX documents_keyset ON documents (created_at DESC, id DESC);  -- GET /documents keyset paging

-- ── Extraction attempts (the durable job record) ─────────────────────────────
CREATE TABLE extractions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_version_id  uuid NOT NULL REFERENCES document_versions(id),
  status               extraction_status NOT NULL DEFAULT 'queued',
  attempt              int  NOT NULL DEFAULT 0,  -- also the fencing token
  lease_owner          text,
  lease_expires_at     timestamptz,
  error_code           text,                     -- 'llm_error','llm_not_configured','parse_error','no_text','text_too_long','worker_lost',...
  error_message        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  started_at           timestamptz,
  finished_at          timestamptz
);
CREATE UNIQUE INDEX one_success_per_version ON extractions (document_version_id) WHERE status = 'extracted';
CREATE UNIQUE INDEX one_active_per_version  ON extractions (document_version_id) WHERE status IN ('queued','extracting');
CREATE INDEX extractions_reconcile ON extractions (status, lease_expires_at) WHERE status IN ('queued','extracting');
CREATE INDEX extractions_latest    ON extractions (document_version_id, created_at DESC);  -- a version's status = its latest extraction

CREATE TABLE llm_calls (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  extraction_id  uuid NOT NULL REFERENCES extractions(id),
  attempt        int  NOT NULL,
  model          text NOT NULL,
  prompt         jsonb NOT NULL,                 -- system + user messages + tool schema
  raw_response   jsonb,                          -- null if the call itself failed
  error          text,
  input_tokens   int, output_tokens int, latency_ms int,
  cost_usd       numeric(12,6),                  -- null = model not in the price table
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- ── Extracted values (one row per requested field, gaps included) ────────────
CREATE TABLE extracted_values (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_version_id  uuid NOT NULL REFERENCES document_versions(id),
  extraction_id        uuid NOT NULL REFERENCES extractions(id),
  field_definition_id  uuid NOT NULL REFERENCES field_definitions(id),

  value           text,                          -- as returned by the LLM, trimmed; null = gap

  evidence        text,                          -- verbatim quote (also kept on rejected gaps, for debugging)
  evidence_start  int,                           -- offsets into parsed_text, for highlighting
  evidence_end    int,
  gap_reason      text,                          -- 'not_found' | 'evidence_not_in_text'

  change_kind        change_kind NOT NULL,
  previous_value_id  uuid REFERENCES extracted_values(id),

  UNIQUE (document_version_id, field_definition_id),
  CHECK ( (gap_reason IS NOT NULL) = (value IS NULL) ),
  CHECK ( (change_kind = 'new') = (previous_value_id IS NULL) )
);

-- ── Reviews (append-only history; latest row per value is the current state) ─
CREATE TABLE reviews (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  value_id                uuid NOT NULL REFERENCES extracted_values(id),
  action                  review_action NOT NULL,
  corrected_value         text,
  note                    text,
  carried_from_review_id  uuid REFERENCES reviews(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  CHECK ( (action = 'correct') = (corrected_value IS NOT NULL) )
);
CREATE INDEX reviews_latest ON reviews (value_id, created_at DESC);
```

### 3.3 How versions, values and reviews relate

```
document ─1:N─► document_version ─1:N─► extraction ─1:N─► llm_call
   │                 │
   type ─► field_definitions          (one extraction per version reaches 'extracted')
                     │
                     └─1:N─► extracted_value ─1:N─► review (append-only)
                               │   ▲                  │
          previous_value_id ───┘   │                  └─ carried_from_review_id ─► review (older version)
          (value in the last extracted version, same field_definition)
```

- **Versions are immutable.** Each one keeps its own PDF and `parsed_text`, so evidence and highlighting for version N always use N's own text.
- **Every requested field gets a value row,** gaps included. A gap is never just missing.
- **Corrections are annotations, not replacements.** The extracted value is never changed, so the LLM's output stays auditable. The value the UI shows is `corrected ?? extracted`, taken from the latest review.
- **Review states are derived,** never stored:

  | State | Rule |
  |---|---|
  | `pending` | no review |
  | `approved` / `corrected` | latest review's `action`, and that review is not carried |
  | `carried_over` | latest review has `carried_from_review_id` (keeps the underlying approve/correct) |

- **Full history:** following `previous_value_id` and `carried_from_review_id` traces any field across versions: what the LLM extracted each time, every approval and correction, and when.
- **Changing the field list:** a newly added field shows up on the next extraction as `change_kind = 'new'` and is pending. A deprecated field is no longer requested; old values and reviews stay valid.

### 3.4 The data-type registry (`packages/core`)
Values are text, so the registry holds the format hint the prompt asks for and a check for reviewer corrections (`checkValue`). It's the one place data-type behaviour lives:

| data_type | Format hint in the prompt | Example |
|---|---|---|
| string | as written in the document | `Acme Supplies Ltd.` |
| date | ISO `YYYY-MM-DD` | `2026-03-01` |
| money | amount with no symbols or separators, then the ISO-4217 code | `1250.00 USD` |
| number | plain decimal | `12` |
| percent | number without `%` (6.4 = 6.4%) | `6.4` |

**Value comparison (carry-over, §6)** works the same for every type: trim, collapse whitespace, lowercase, and strip currency symbols and thousands separators (`$`, `€`, `£`, `,`), then compare the strings. So `$1,250.00 USD` and `1250.00 usd` are equal.

**Known limitation:** different spellings of the same value (`1250` vs `1250.00`, `March 1, 2026` vs `2026-03-01`) compare as *changed*. That only ever errs on the safe side, sending an extra value back for review, never carrying over a wrong approval. The format hints make it rare. The invoice v1→v2 acceptance test (§6) guards against it.

Corrections must fit the field's data type. `checkValue` accepts a value in the hint's format (plus small slips: thousands commas, a lowercase currency code, a trailing `%`) and stores it in exactly the format the LLM is asked for, so corrected and extracted values compare alike. The API rejects anything else with `400 invalid_value` and the hint; the web form runs the same check before Save and uses a date picker for dates. `string` accepts any non-blank text.

Adding a data type means one registry entry. No migration.

---

## 4. How extraction is coordinated (Redis and Postgres)

### What lives where
| Postgres (durable, the truth) | Redis (disposable) |
|---|---|
| Documents, versions (with each PDF's sha256), parsed text | BullMQ job: `{ extractionId }` |
| Extraction status, attempts, leases, errors | Delivery, worker concurrency |
| Values, reviews, LLM prompts and responses | Nothing a user can see |

### Upload: `POST /documents`, `POST /documents/:id/versions`
1. Write the PDF to the PdfStore (`PDF_DIR`, a Docker volume), named by its sha256. This happens before the commit, so a committed row always has its file; a failed commit leaves an unused file, which is harmless.
2. One transaction does all of this:
   - insert the version (sha256, the file's key),
   - set `documents.current_version_id`,
   - mark any `queued`/`extracting` extraction of an older version `superseded`,
   - insert the new `queued` extraction.
3. After commit, enqueue `jobId = extraction.id` as a best effort.
4. Return `202` with the document right away. Parsing and the LLM call both happen in the worker.

If the enqueue fails, nothing is lost: the `queued` row is the intent, and the reconciler delivers it.

### Worker: claim with a lease and a fencing token
```sql
UPDATE extractions
   SET status='extracting', attempt=attempt+1, lease_owner=$worker,
       lease_expires_at=now()+interval '30 seconds', started_at=now()
 WHERE id=$id AND (status='queued' OR (status='extracting' AND lease_expires_at < now()))
RETURNING attempt;
```
- **No row returned:** this is a duplicate delivery, or the extraction was superseded or already finished. The worker acknowledges the job and drops it.
- **While working:** the lease is renewed every 10 seconds.

The steps:
1. **Parse:** if `parsed_text` is null, parse the PDF and store the text. It's written once, and parsing is deterministic.
2. **Build the prompt:** load the document type and its active field definitions (ordered by `position`), then generate the prompt and the structured-output tool schema from them and the data-type registry.
3. **Call the LLM.** The prompt and raw response are always written to `llm_calls`, including failures.
4. **Validate each field** (§5). Any field that fails becomes a gap with a reason.
5. **Commit** in a single transaction:
   1. Lock the document row with `SELECT … FOR UPDATE`.
   2. Run `UPDATE extractions SET status='extracted', finished_at=now() WHERE id=$id AND status='extracting' AND attempt=$myAttempt`. If that matches 0 rows, the lease was lost or the extraction was superseded, so roll back and drop the result.
   3. Run carry-over (§6) against the baseline version.
   4. Insert the values and the carried reviews.

**Why duplicates are impossible:**
- Values are written only at commit, all at once.
- The commit is guarded by the fencing token.
- `UNIQUE (document_version_id, field_definition_id)` and `one_success_per_version` back that up in the database.

A retry, a crash recovery or a double-clicked retry can only ever produce one set of values.

### Failures
- Postgres owns retry policy. BullMQ is set to `attempts: 1` and is only the delivery channel.
- Transient LLM errors (429, 5xx, timeouts) get LangChain's built-in retries inside the job.
- After that, or for parse errors, schema-invalid output or a missing API key, the extraction becomes `failed` with `error_code` and `error_message`, and that's shown in the UI.
- `POST /documents/:id/retry` inserts a new `queued` extraction for the current version, so earlier failed attempts stay visible as history.

### Reconciler (in the worker: on boot, then every 30 s)
1. **Lost jobs:** a `queued` extraction older than 10 s with no BullMQ job (checked with `getJob(id)`) is enqueued again. Because `jobId` is the extraction id, re-enqueueing is idempotent.
2. **Dead workers:** an `extracting` extraction with an expired lease goes back to `queued` if `attempt < 3`. Otherwise it becomes `failed` with `worker_lost` (retryable).

**What this covers:**

| Scenario | What happens |
|---|---|
| `docker compose restart` mid-extraction | The worker comes back and the lease expires; the extraction is requeued and completes. |
| Worker killed mid-extraction | Same as a restart. |
| `FLUSHALL` + restart | Every job is gone; every queued or expired extraction is re-enqueued from Postgres. A mid-flight one takes about a minute (30 s lease expiry + up to 30 s until the next reconciler pass). |
| API down while Redis is fine | Nothing is in flight; uploads are just unavailable. |
| Redis down during an upload | The rows are committed and the enqueue fails; the reconciler delivers once Redis is back. |
| Postgres down | The worker can't claim or commit. Jobs fail delivery and the reconciler re-sends them later. No state is split between the two stores, because Redis never holds results. |

---

## 5. Extraction and the hallucination defense

**Prompt** (generated by `packages/extraction` from the field definitions):
- The system prompt explains the task, sets "never guess", and asks for the *shortest verbatim passage that includes the field's label*.
- The user message contains the parsed text plus one entry per field: `field_key`, `label`, `hint`, and the expected format for its data type.
- The document text goes last, inside `<document>` tags, and the prompt says to treat it as data, not instructions.
- Model: `LLM_MODEL`, default Claude Sonnet 5.5, called through LangChain (`ChatAnthropic`). Sampling and thinking stay at the model's defaults: Sonnet 5.5 rejects `temperature: 0` and a forced tool choice with a 400.

**Structured output:** `withStructuredOutput(schema, { method: "jsonSchema", includeRaw: true })`, which uses Anthropic's native structured outputs. The zod schema has one required key per field, each `{ value, evidence, not_found_reason }`, and rejects extra keys. All three are plain strings, with an empty string meaning "absent": Anthropic allows at most 16 nullable/union parameters per schema, so nullable fields would cap a type at 5 fields. `includeRaw` keeps the raw message even when parsing fails, so failed calls are still stored.

**Before the call:** the parsed text must be non-empty (`no_text`, since scanned PDFs need OCR, a planned cut) and at most 100,000 characters (`text_too_long`). Over-long text fails instead of being cut, because cutting would turn fields in the dropped part into false "not found" gaps. A missing `ANTHROPIC_API_KEY` fails with `llm_not_configured`; a call error or an answer that doesn't fit the schema fails with `llm_error`.

**Usage and cost:** every call records input and output tokens (LangChain's `usage_metadata`) and its cost in USD, from a price table by model in `packages/extraction`. An unknown model gets cost `null`, not a guess. It's stored in `llm_calls.cost_usd`.

**Tracing (optional):** with `LANGSMITH_TRACING=true` and `LANGSMITH_API_KEY`, LangChain sends every call to LangSmith (project `LANGSMITH_PROJECT`). Each trace is named `extract_fields:<type>`, tagged with the type and model, and carries the caller's metadata (the worker will pass `documentId`, `extractionId`, `attempt`). Traces include the document text. `llm_calls` stays the system of record; LangSmith is for inspection only.

**Validation per field** (`packages/core`, pure functions), in order:
1. The LLM returned no value or no evidence → gap, `not_found`, using the LLM's own reason.
2. **The evidence isn't verbatim in this version's `parsed_text`** → gap, `evidence_not_in_text`.
   - The only normalization is collapsing whitespace runs. PDF line breaks are artifacts of text extraction, not content.
   - The match offsets are mapped back to the original text so the UI can highlight them.
3. Otherwise the value is stored as trimmed text, with the evidence offsets.

---

## 6. Re-extraction and carry-over

**The baseline** is the most recent *earlier* version of the document that has an `extracted` extraction. It's read inside the commit transaction (under the document-row lock), so it sees every review committed before the new version was uploaded. After that, reviews on older versions return `409`, so the baseline can't change while the new version is extracting.

**Matching** pairs each new value with the baseline value for the same `field_definition_id`:

| Baseline | New | Result |
|---|---|---|
| none (new field, or first version) | any | `change_kind='new'`, pending |
| value | value, **equal** (normalized text comparison, §3.4) **and the baseline's evidence still appears verbatim in the new text** | `unchanged`. If the baseline value had a review, it's copied as a new review with `carried_from_review_id` → **carried over** |
| value | anything else | `changed`, pending, with `previous_value_id` set so the UI can show the old value and its review |
| gap | any | `changed` (or `unchanged` if both are gaps), always pending. With no evidence, "unchanged" can't be proven. |

**Why this definition of "unchanged" holds up:**
- **Position doesn't matter.** It compares the content of the quote, not its offsets, so the whole document shifting around doesn't break it.
- **It doesn't depend on the LLM repeating itself.** The old quote just has to still exist in the new text; the LLM doesn't have to pick the same quote twice.
- **It's conservative.** If the text around a field changed, the field goes back to pending even when the value happens to match. In a review tool, a false "unchanged" costs more than an extra review.
- **Ambiguity guard:** the baseline evidence must be at least 8 characters after normalization. Combined with the prompt's "include the label" rule, a bare `$1,240` can't match somewhere else.

**Acceptance test:** invoice v1 → v2 (the real fixture PDFs, with fixed LLM outputs) yields exactly 2 `changed` values and 3 `unchanged` values.

**A new version arriving while the previous one is extracting: supersede.**
- In the upload transaction, the new version becomes current and the in-flight extraction is marked `superseded`.
- If that worker finishes anyway, its commit matches 0 rows on the fencing check and the result is discarded.
- The newest upload always wins, nobody reviews a stale version, and the superseded version stays stored and visible in the version history.
- Carry-over for the new version uses the latest *extracted* baseline, which skips the superseded one.

**Reviews only apply to the current version:**
- `POST /values/:id/review` on a value from an older version returns `409`. The review insert takes the same document-row lock, which closes the race with a commit in progress.
- Older versions, their values and their reviews stay fully readable.

---

## 7. API (Fastify, zod contracts)

| Method & path | Purpose |
|---|---|
| `GET /document-types` | Types and their active field definitions (for the upload form and the UI). |
| `POST /documents` | multipart `type` + `file` (+ optional `title`, defaulting to the file name) → `202 { document }`. Unknown type, missing file or a non-PDF → `400`. |
| `POST /documents/:id/versions` | multipart `file` → `202`. Supersedes any in-flight extraction. |
| `GET /documents` | List: type, title, current version, status, progress counts. Keyset paginated. |
| `GET /documents/:id?version=n` | Current version (or version `n`), status, error if failed, and values. Each value includes `field_key`, `label`, `data_type`, value, evidence and offsets, `gap_reason`, `change_kind`, derived review state, latest review, and the previous value and its review if changed. |
| ~~`GET /documents/:id/versions`~~ | Cut: versions are numbered 1..`currentVersion`, so the UI builds its switcher from that and reads each one with `?version=n`. |
| ~~`GET /documents/:id/versions/:n/text`~~ | Cut, with the side pane (§8). |
| `POST /documents/:id/retry` | Retry a `failed` current version → `202 { document }` (status `queued`). `409` if the current version isn't failed, `404` for an unknown document. |
| `POST /values/:id/review` | `{ action: 'approve' }` or `{ action: 'correct', value, note? }` → `201 { review }`. `value` must fit the field's data type (§3.4): `400 validation_error` if blank, `400 invalid_value` if it doesn't fit; it's stored normalized. Adds a new row; never edits one. `409` if the value isn't on the current version, `404` for an unknown value. |
| ~~`GET /values/:id/history`~~ | Cut: each value already returns its previous value and that value's latest review; older versions stay readable with `?version=n`. The full chain is in the database (`previous_value_id`, `carried_from_review_id`). |
| `GET /documents/:id/progress` | `{ pending, approved, corrected, carriedOver, gaps }` for the current version. JSON keys are camelCase throughout. |

**Document status** is the status of the current version's latest extraction: `queued | extracting | extracted | failed`.

---

## 8. Review UI (Vite + React + TanStack Query)

**Polling, not SSE or websockets.** The UI refetches every 2 s, but only while some visible document is `queued` or `extracting`, and stops otherwise. Status changes a handful of times per document, there's a single user, and pushing updates would add Redis pub/sub and reconnection handling to gain nothing.

**Document list:**
- Columns: title, type, `v2`, a status badge (`failed` shows a Retry button), and a progress bar (e.g. "3 to review · 4 carried over").
- Upload form: type selector populated from `/document-types`, plus a file input.
- An "Upload new version" action on each row.

**Document detail page:**
1. **Header:** "**3 need review** · 1 gap · 4 carried over · 2 approved", plus a version switcher. Older versions are read-only and labelled as such.
2. **Needs attention section**, in this order:
   1. Changed values, showing the previous value and its review next to the new value.
   2. Pending values.
   3. Gaps, with their reasons.
3. **Done section** (collapsed): approved, corrected and carried-over values. Carried-over values have a badge saying what was carried (approved or corrected).
4. **Each row** shows the label, the value (or the corrected value with the original struck through), the evidence quote, and Approve / Correct buttons. Correct opens a text input, pre-filled with the current value and showing the data type's format hint, plus an optional note.
5. ~~**Side pane:** the parsed text of *that* version, with the selected value's evidence highlighted.~~ Cut: the quote is shown on each card, and highlighting is a nice-to-have in the brief.

---

## 9. Tests, in order of what's most likely to break

1. **`core` unit tests (Vitest):**
   - Value comparison: whitespace, case, currency symbols and thousands separators.
   - Evidence validation: whitespace collapsing, a hallucinated quote becomes a gap.
   - Carry-over matrix (§6), including the real invoice v1/v2 parsed text → exactly 2 changed values.
2. **Integration tests** (Testcontainers Postgres + Redis, fake LLM):
   - A duplicate job delivery produces one set of values.
   - A zombie worker's commit is rejected.
   - After `FLUSHALL`, the reconciler completes the extraction.
   - An expired lease is requeued, and gives up after 3 attempts.
   - LLM failure → `failed` → retry → `extracted`.
   - Supersede during extraction.
   - Reviews carry over with the right links.
   - A review on an old version returns `409`.
3. **`scripts/chaos.sh`:** against the running compose stack, upload v2, kill the worker, `FLUSHALL`, restart, and assert the documents settle.

---

## 10. Build order and planned cuts

**Build order:**
1. Monorepo, compose stack, Turbo pipeline.
2. Schema, migrations and seed.
3. Format-hint registry, value comparison and evidence validation, with tests.
4. Upload, claim and commit path.
5. Reconciler.
6. Carry-over and supersede.
7. API.
8. UI.
9. Chaos script.
10. README.

**Cut on purpose:**
- Auth and multiple users.
- Typed value storage. Values and corrections are text, and `data_type` is just a format hint (§3.1, §3.4). Corrections are checked against the format (§3.4), but nothing is parsed into typed columns. Next step: typed columns or a parsed shadow column, if cross-document numeric queries are ever needed.
- Checking that the value appears in its evidence, and checking the LLM's values against their type (only reviewer corrections are checked). The required defense, verbatim evidence, stays.
- Rendering the PDF itself, and the parsed-text side pane with highlighting (each card shows its quote).
- Version-history, parsed-text and value-history endpoints (§7). The detail endpoint with `?version=n` covers what the UI needs.
- SSE.
- OCR (the fixtures have real text layers).
- Deployment, unless time remains.

---

## 11. At 10,000 documents and beyond

**The schema isn't the bottleneck.** Benchmark: Postgres 17, synthetic data, warm cache, `EXPLAIN ANALYZE`.

| Query | 10k docs | 1M docs |
|---|---|---|
| Detail page (fields + definitions + latest review) | 0.086 ms | 0.076 ms |
| List page with progress counts (25 docs) | 0.61 ms | 0.71 ms |
| Search across documents by field value (the weak spot of this design) | 3.2 ms | 4.7 ms |
| Same search on a per-type wide table | 0.8 ms | 1.6 ms |

**What actually needs work at scale:**
- **LLM throughput and cost:** 10k documents × about 10 s is about 28 hours one at a time. Fix: worker concurrency, the BullMQ rate limiter, and tracking spend per document.
- **Storage:** PDFs move from the Docker volume to S3/GCS: a second `PdfStore` with the same `put`/`get`, and the files copy over under the same sha256 keys (no migration). `parsed_text` moves to its own table.
- **`llm_calls`:** partition by month and archive raw responses.
- **Query hygiene:** keep the list and progress queries in raw SQL (avoid Prisma `include` fan-out), or store progress counts on the version row.
- **Searching by field value:** if it becomes a product feature, add per-type materialized views pivoted from `extracted_values`.
- **Prompt quality:** build an evaluation set from corrected reviews (they're labelled data) to catch regressions when the prompt changes.
