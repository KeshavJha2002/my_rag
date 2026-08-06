# Decisions

## 2026-07-25: Migrations Run As A Separate Command

Decision: schema migrations are executed by `npm run db:migrate`, not by API startup code.

Reasoning:

- API startup should not perform schema mutation.
- Multiple API instances starting simultaneously could race.
- Failed migrations should stop deployment before serving traffic.
- Schema history belongs in PostgreSQL, not in process memory.

Current implementation:

- migration SQL files live in `migrations/`
- applied files are recorded in `schema_migrations`
- checksums detect edited applied migrations
- one migration file is applied per transaction
- local execution uses `npm run db:migrate`

Open question:

- We still need an automated integration test wrapper for the migration command against local Docker PostgreSQL.

## 2026-07-26: PDF Extraction Stores Rebuildable Page Rows

Decision: PDF extraction writes one `parsed_pages` row per document version and page number.

Reasoning:

- page boundaries are needed for later citations
- parsed pages are derived data, so retries should replace them instead of appending duplicates
- object-store reads and parser work must not happen while holding database locks
- a parser version must be recorded so extraction can be rebuilt when parser behavior changes

Current implementation:

- `@platform/object-store` exposes `getObjectStream`
- `@platform/pdf` wraps `pdfjs-dist`
- migration `005_parsed_pages.sql` owns the parsed-page table
- the `extract_pdf` handler reads object bytes and parses them outside a transaction
- the handler deletes and reinserts parsed pages, then moves the version to `chunking` in one transaction

Open question:

- Add file-size limits and streaming parse safeguards before using untrusted large PDFs.

## 2026-07-26: Chunking Is Deterministic Derived Data

Decision: chunking is a separate ingestion stage that reads `parsed_pages` and writes rebuildable `chunks`.

Reasoning:

- embedding should operate on bounded chunks, not whole documents
- chunk boundaries must be reproducible across retries and rebuilds
- page ranges must be preserved for later citations
- changing the chunking algorithm should be visible through `chunker_version`

Current implementation:

- `@platform/chunking` owns `DocumentChunker` and `DeterministicTextChunker`
- migration `006_chunks.sql` owns the `chunks` table
- the `chunk_document` handler replaces chunks in one transaction
- successful chunking advances document versions to `embedding`
- successful chunking creates an idempotent `embed_chunks` job

Open question:

- Character-count chunking is simple and teachable, but token-aware chunking will be needed before LLM context budgeting and embedding model limits matter.

## 2026-07-26: Embeddings Start With A Deterministic Local Model

Decision: implement embedding persistence with a deterministic fake model before introducing external model calls.

Reasoning:

- vector persistence and idempotency can be tested without network calls
- pgvector behavior can be proven independently from provider behavior
- external embedding APIs introduce retries, batching, rate limits, cost, and secrets, which should be isolated later

Current implementation:

- `@platform/embeddings` owns `EmbeddingModel` and `DeterministicEmbeddingModel`
- migration `007_embedding_records.sql` stores `vector(8)` records
- the `embed_chunks` handler calls the model outside a database transaction
- embedding persistence deletes/reinserts records for one document version and model in one transaction
- successful embedding advances document versions to `indexed`

Open question:

- Move from fixed 8-dimensional fake vectors to provider-specific dimensions when adding a real embedding adapter.

## 2026-07-26: Retrieval Starts With Exact pgvector Search

Decision: implement exact vector search in PostgreSQL before adding ANN indexes or a specialized vector database.

Reasoning:

- exact search is the correctness baseline for later ANN comparisons
- PostgreSQL already owns tenant and document metadata
- authorization filters must be applied before top-k selection
- the current dataset is small enough that exact search is simpler and easier to inspect

Current implementation:

- `@platform/retrieval` owns `exactVectorSearch`
- search joins `embedding_records`, `chunks`, `document_versions`, and `documents`
- SQL filters by tenant, classification, indexed status, and embedding model
- pgvector `<=>` computes cosine distance
- tests assert the filtering predicates are part of the SQL query

Open question:

- Add measurement before deciding whether to create pgvector ANN indexes.

## 2026-07-27: Query API Coordinates The First Non-Streaming RAG Flow

Decision: the first query-plane HTTP route coordinates authenticated retrieval, context construction, prompt construction, and deterministic structured generation.

Reasoning:

- retrieval correctness and authorization should be proven before provider-specific LLM work
- deterministic embeddings keep the route testable without external model calls
- deterministic generation keeps structured output and citation validation testable before network model calls

Current implementation:

- `POST /v1/query` validates query input with Zod
- authentication derives tenant scope
- query text is embedded with the injected `EmbeddingModel`
- exact retrieval returns chunk text, page ranges, document IDs, and scores
- context construction applies a token budget
- prompt construction builds explicit model-facing messages
- deterministic generation returns validated answers and citations

Open question:

- Add a real provider adapter only after prompt shape, output validation, and error mapping are stable.

## 2026-07-27: Context Construction Precedes Generation

Decision: build token-budgeted context blocks before introducing an LLM adapter.

Reasoning:

- prompt construction should have a deterministic input contract
- citation metadata must be preserved before generation
- context budgeting can be tested without model calls
- approximate token counting is enough to establish the workflow boundary

Current implementation:

- `@platform/context` owns `estimateTokens` and `constructContext`
- `POST /v1/query` returns both retrieved chunks and constructed context
- context blocks include citation IDs, page ranges, document IDs, chunk IDs, scores, and estimated token counts

Open question:

- Replace whitespace token estimates with a tokenizer compatible with the selected generation model.

## 2026-07-27: Generation Starts With Structured Output Validation

Decision: introduce a deterministic generation model and citation validation before using a real LLM.

Reasoning:

- answer shape should be explicit before integrating provider APIs
- citation validation is easier to test with deterministic output
- model failures and invalid citations need a defined API behavior
- streaming should wait until the non-streaming response contract is stable

Current implementation:

- `@platform/generation` owns `GenerationModel`, `GeneratedAnswerSchema`, and citation validation
- `DeterministicGenerationModel` returns a local answer from the first context block
- `POST /v1/query` returns a validated `answer`
- invalid generated citations map to `502 invalid_model_output`

Open question:

- Add prompt construction and a real provider adapter after the structured output contract is stable.

## 2026-07-27: Prompt Construction Is A Separate Boundary

Decision: prompt construction lives in `@platform/prompt` instead of being assembled inline in the query route or generation model.

Reasoning:

- prompts are policy-bearing inputs and should be inspectable
- citation formatting should be deterministic and tested without a model call
- provider-specific adapters can later translate the same prompt structure into API-specific message formats
- keeping prompts out of the route keeps HTTP coordination separate from model input construction

Current implementation:

- `buildGenerationPrompt` accepts query text and constructed context
- prompt output includes system/user messages, context blocks, required citation IDs, and an output contract
- `GenerationModel.generate` now receives a `GenerationPrompt`
- `POST /v1/query` returns the prompt object for learning/debugging in the current local baseline

Open question:

- Decide whether production responses should omit prompt internals by default once observability and redaction policy are introduced.

## 2026-07-27: Provider Generation Is Behind An Injected Boundary

Decision: add a provider-generation adapter boundary without making a real provider SDK the default model.

Reasoning:

- the deterministic model should remain the local correctness baseline
- route code should not know provider SDK request shapes
- prompt translation, provider transport, and error classification need a stable place to live
- provider output still needs the same structured answer and citation validation

Current implementation:

- `ProviderGenerationModel` implements `GenerationModel`
- provider clients implement `StructuredGenerationProviderClient`
- provider failures can be represented as retryable, invalid output, or permanent
- unexpected provider client failures are wrapped as permanent provider errors for now

Open question:

- Decide whether provider-specific clients should use direct REST calls or official SDKs after more providers are introduced.

## 2026-08-02: Grok Is The First Optional Real Generation Provider

Decision: wire Grok/xAI chat completions as an optional generation provider while keeping deterministic generation as the default.

Reasoning:

- the RAG pipeline now has retrieval, context construction, prompt construction, output validation, and citation validation boundaries
- adding the provider at the generation boundary demonstrates the final call chain without changing ingestion or retrieval correctness baselines
- deterministic generation remains necessary for cheap, reproducible tests
- direct REST keeps the first provider adapter small and exposes the underlying HTTP and structured-output contract

Current implementation:

- `@platform/generation` includes `GrokChatCompletionsClient`
- the client posts chat-completion messages to `GROK_BASE_URL`
- the request asks for strict JSON-schema output with `answer` and `citations`
- HTTP `429` and `5xx` responses are classified as retryable
- other non-success responses are classified as permanent provider failures
- malformed provider responses are classified as invalid generation output
- `apps/registry-api` selects deterministic or Grok generation from `GENERATION_PROVIDER`

Open question:

- Add token-by-token provider streaming after the non-streaming Grok path is manually exercised with real PDFs and a real API key.

## 2026-07-27: Query Streaming Starts With Stage-Level SSE

Decision: expose a server-sent event route for query progress before implementing token-by-token model streaming.

Reasoning:

- SSE gives clients a simple browser-compatible streaming protocol
- stage-level events are deterministic and testable with the current local models
- authentication and request validation can still happen before response headers are written
- provider token streaming should wait until a real provider adapter exists

Current implementation:

- `@platform/streaming` owns SSE event encoding
- `POST /v1/query/stream` emits `retrieval.completed`, `context.completed`, `prompt.completed`, and `answer.completed`
- post-header failures emit an `error` event instead of changing HTTP status

Open question:

- Define client disconnect handling and a stable public event schema before treating streaming as production API surface.

## 2026-07-28: Production Authorization Must Filter Before Retrieval Ranking

Decision: the upcoming authorization phase will store document ACL metadata and apply tenant, role/group/subject, and classification predicates inside retrieval SQL before vector distance ordering and limiting.

Reasoning:

- retrieving first and filtering later can leak unauthorized candidates through scores, counts, timing, traces, prompts, or streaming events
- post-filtering wastes top-k slots on documents the caller cannot read
- PostgreSQL already joins document metadata, versions, chunks, and embeddings, so exact retrieval can enforce the first ACL baseline in one parameterized query
- object-store access and API authentication are not enough to prove read authorization for query results

Current implementation:

- the development authenticator derives tenant and actor identity from one configured API key
- exact retrieval already filters by tenant, classification, indexed status, and embedding model before ranking
- no document-level ACL metadata, role model, group model, or per-user scope expansion exists yet

Open question:

- Choose the smallest ACL shape for the first migration: likely document-level visibility metadata plus allowed subjects/groups, with role expansion kept in application code until a policy engine is justified.

## 2026-07-27: Retry Logic Starts As A Standalone Primitive

Decision: implement generic retry/backoff primitives before wiring retries into provider, object-store, or worker code.

Reasoning:

- retries require explicit failure classification
- tests should not sleep in real time
- idempotency must be evaluated at each call site before adding retries
- external calls must not be retried while holding database transactions

Current implementation:

- `@platform/retries` owns `retry`, exponential backoff calculation, optional jitter, and injected sleep
- permanent failures and exhausted attempts have distinct error classes

Open question:

- Provider-backed generation and embedding models are now the first retry call sites. Object-store retries remain deferred until object-store-specific failure classification exists.

## 2026-07-28: Provider Calls Own Their Retry Boundary

Decision: wire optional retry policy into provider-backed embedding and generation models, not into HTTP routes or database handlers.

Reasoning:

- retry classification depends on provider transport behavior
- route code should not know provider retry/backoff details
- external provider calls must stay outside database transactions
- deterministic models should remain no-retry local baselines

Current implementation:

- `ProviderGenerationModel` accepts an optional retry policy
- `ProviderEmbeddingModel` accepts an optional retry policy
- retryable provider errors are retried with `@platform/retries`
- permanent and invalid-output errors are not retried
- exhausted attempts are surfaced as retryable provider failures

Open question:

- Add provider-specific SDK clients that map HTTP status codes and SDK error types into the existing retryable/permanent/invalid-output classes.

## 2026-07-28: Embedding Providers Must Validate Output Before Persistence

Decision: provider-backed embeddings validate result count, result IDs, vector dimensionality, and finite numeric vector values before returning vectors to ingestion or query code.

Reasoning:

- persisted vectors are derived data, but bad dimensions can break pgvector writes and retrieval
- provider output is untrusted until checked
- input item IDs are the correlation key between chunks and vectors
- validation can be tested without a real model API

Current implementation:

- `ProviderEmbeddingModel` implements `EmbeddingModel`
- provider clients implement `EmbeddingProviderClient`
- `validateEmbeddingVectors` checks output shape and dimensions
- deterministic embeddings remain the default local model

Open question:

- Define batching limits and provider-specific dimensions when the first real embedding SDK is introduced.

## 2026-07-28: Continuous Worker Polling Wraps The One-Shot Worker

Decision: implement continuous ingestion as a small loop around `runOnce`.

Reasoning:

- `runOnce` already owns claim, handler execution, completion, and failure transitions
- keeping polling outside `runOnce` preserves the tested one-job transaction boundary
- injected sleep and stop predicates make loop behavior testable without real timers
- graceful shutdown should stop new claims but allow the current job attempt to finish

Current implementation:

- `runUntilStopped` loops until a stop predicate returns true
- idle results sleep for the configured poll interval
- completed or failed jobs immediately allow another claim attempt
- `npm run run:worker --workspace=@platform/ingestion-worker` starts a continuous worker process
- `SIGTERM` and `SIGINT` request shutdown and start a force-exit deadline

Open question:

- Add explicit stale-lease recovery cadence inside the continuous worker after deciding how often recovery should run.

## 2026-07-28: Context Budgeting Uses An Injected Tokenizer Boundary

Decision: keep deterministic whitespace token counting as the default, but make token counting an injected `Tokenizer` interface.

Reasoning:

- context construction should not know provider-specific tokenizer APIs
- tests need deterministic token counts
- production budgeting eventually needs a tokenizer compatible with the chosen generation model
- replacing the tokenizer should not change retrieval, prompt construction, or citation validation code

Current implementation:

- `@platform/context` exposes `Tokenizer`
- `WhitespaceTokenizer` is the default local tokenizer
- `constructContext` accepts an optional tokenizer
- `estimateTokens` can count through an injected tokenizer

Open question:

- Choose a real tokenizer when selecting the first production generation model.

## 2026-07-28: Reconciliation Starts With Object-Store Listing Baseline

Decision: the next reconciliation phase should first implement a paginated `ObjectStore.listObjects` baseline and a `reconciliation_runs` table before adding higher-level automation.

Reasoning:

- original PDFs in object storage are the source of truth
- registration alone cannot detect trusted upstream object-store writes, rewrites, or removals
- paginated listing behavior must be understood before building stale-object cleanup or automatic ingestion policy
- reconciliation needs durable run ownership and status so crashes are observable and recoverable
- object-store calls must not happen while holding database transactions

Planned implementation:

- extend `ObjectStore` with `listObjects`
- add a migration for `reconciliation_runs`
- store run status, worker ownership, started/completed timestamps, cursor/progress, counters, and error summary
- compare listed object metadata against registered `documents` and `document_versions`
- record discovered, changed, and deleted observations through short database transactions
- create ingestion jobs only when metadata state changes require downstream derived data rebuilds

Expected semantics:

- discovered means object-store object exists but has no matching registered metadata row
- changed means a registered object exists but observed object metadata differs from the latest known version
- deleted means a previously registered object is absent from a completed listing of the configured scope

Open questions:

- how discovered objects receive tenant, classification, and authorization metadata
- whether deleted objects should become tombstoned immediately or enter a review state first
- whether per-object observations deserve a separate table or can initially be represented by document/version state, ingestion jobs, and audit events
