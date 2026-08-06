# Architecture

## Current Runtime Processes

- `@platform/registry-api`: Fastify HTTP process.
- `@platform/ingestion-worker`: one-shot ingestion worker process.
- `@platform/database` migration command: one-shot schema migration process.

The registry API does not run migrations during startup. This keeps request serving separate from schema ownership and avoids multiple API replicas racing to mutate schema.

## Current Shared Packages

- `@platform/config`: validates runtime environment variables.
- `@platform/database`: wraps `node-postgres` and owns migration execution.
- `@platform/object-store`: defines the object-store interface.
- `@platform/pdf`: parses PDF bytes into page-level text.
- `@platform/chunking`: deterministically chunks parsed page text.
- `@platform/context`: constructs token-budgeted context from retrieved chunks.
- `@platform/prompt`: builds prompt messages and citation instructions from query/context.
- `@platform/embeddings`: defines embedding model interfaces and deterministic local embeddings.
- `@platform/generation`: defines structured generation, Grok provider transport, retry classification, and citation validation.
- `@platform/retrieval`: performs exact metadata-filtered vector search.
- `@platform/retries`: provides generic retry and backoff primitives.
- `@platform/streaming`: encodes server-sent events.

## Object Store Adapter

Problem before this component: document registration depends on object metadata, but application code should not know SeaweedFS-specific details or AWS SDK command syntax.

Simpler implementation that fails: calling AWS SDK directly inside route handlers couples HTTP behavior, object-store details, error mapping, and test setup.

Abstraction provided: `ObjectStore` exposes the operations the platform needs. `S3ObjectStore` adapts AWS SDK v3 commands to that interface.

What it hides internally:

- `HeadObjectCommand`
- `GetObjectCommand`
- `HeadBucketCommand`
- S3-compatible endpoint behavior
- S3 missing-object error names
- conversion from AWS SDK response fields to `ObjectMetadata`

Invariants:

- `headObject` returns metadata for one exact bucket/key
- `getObjectStream` returns the object bytes as a Node.js readable stream
- missing objects are mapped to `ObjectNotFoundError`
- health checks use a configured bucket
- route and service code depend on `ObjectStore`, not AWS SDK command classes

Failure modes:

- missing object maps to `ObjectNotFoundError`
- unavailable S3 gateway propagates as an infrastructure error
- a non-streaming S3 body is treated as an adapter error
- missing health bucket makes object-store readiness fail

Security implications:

- S3 credentials are runtime config
- credentials must not be logged
- object-store access control is not authorization; retrieval and registration still need API authz

Manual integration status:

- checked against local SeaweedFS S3 gateway
- created bucket `documents`
- wrote a small PDF-like object
- verified `HeadBucket` and `HeadObject` through `S3ObjectStore`

## End-To-End Registration Check

The command `npm run e2e:register-document` is a local integration check, not a production workflow.

It:

- creates or reuses the configured object-store bucket
- writes a small PDF-like object through S3
- starts the registry API in-process on an ephemeral local port
- calls `POST /v1/documents` over HTTP
- verifies rows in `documents`, `document_versions`, `ingestion_jobs`, and `audit_events`
- deletes its audit/document check rows afterward

It expects PostgreSQL and SeaweedFS to already be running.

## Development Registry Authentication

Problem before this component: registry writes trusted `tenantId` and `createdBy` from the request body, which lets callers choose their tenant and actor identity.

Simpler implementation that fails: body-level identity is not authentication. It cannot establish who made the request, and it lets a caller register documents under another tenant.

Abstraction provided: an `Authenticator` turns request credentials into an `AuthContext`.

Current implementation:

- `ApiKeyAuthenticator` accepts `Authorization: Bearer <api key>`
- matching credentials produce one configured `tenantId` and `actorId`
- document registration uses that context for `tenantId` and `createdBy`
- request bodies no longer include identity fields

Invariants:

- no registry write proceeds without authentication
- tenant and actor identity come from the auth layer
- invalid credentials return `401`

Failure modes:

- missing or wrong bearer token returns `401`
- missing authenticator dependency returns `503`

Security implications:

- this is a development boundary, not production auth
- the API key is a secret and must not be logged
- production authorization still needs scoped roles and tenant membership checks

## PostgreSQL Job Queue

Problem before this component: document registration creates ingestion jobs, but without a durable claim mechanism, workers cannot safely coordinate after crashes or concurrent execution.

Simpler implementation that fails: an in-memory queue loses jobs on process crash and cannot coordinate across multiple worker processes.

Abstraction provided: queue functions mutate `ingestion_jobs` state in short transactions.

What it hides internally:

- pending-job selection
- row locking
- worker lease metadata
- attempt increments
- completion transition
- failure transition
- retry backoff
- stale lease recovery

Invariants:

- a claim moves one available pending job to running
- claim uses `FOR UPDATE SKIP LOCKED`
- object-store and parsing work happen after the claim transaction commits
- completion requires matching `locked_by`
- failure clears the lease and either schedules retry or dead-letters
- stale recovery clears expired running leases

Failure modes:

- worker crashes after claim: stale recovery returns the job to pending or dead-letters it
- handler fails: failure transition records error code/message and applies backoff
- max attempts reached: job becomes `dead_lettered`

Security implications:

- workers should use scoped DB credentials later
- `last_error_message` should not store secrets
- job payloads must not bypass tenant authorization during retrieval workflows

## Ingestion Worker Skeleton

The current ingestion worker has a `runOnce` method. It claims one job, calls an injected handler outside the claim transaction, and then marks the job completed or failed.

## Planned Reconciliation Worker

Problem before this component: document registration only records objects that an operator explicitly submits. If a trusted upstream process writes, rewrites, or removes PDFs in the central object store without calling the registry API, PostgreSQL metadata and object-store reality can drift.

Simpler implementation that fails: listing the bucket inside the registry API request path would make user-facing requests depend on slow paginated object-store scans. A one-off script that directly updates tables also gives no durable run history, retry point, or audit trail.

Abstraction to introduce:

- `ObjectStore.listObjects` returns object summaries for one bucket/prefix with pagination
- `reconciliation_runs` records scan ownership, start/end times, cursor/progress, status, and counters
- a reconciliation worker compares listed object metadata with registered database metadata
- changed or newly accepted objects create ingestion jobs through the same durable queue used by registration

What it should hide internally:

- S3-compatible continuation tokens
- page-by-page object listing
- comparison of object metadata such as size, ETag, version ID, and last-modified time
- bounded database batches for discovered, changed, and deleted candidates

Ownership:

- object storage owns original PDF bytes
- `documents` and `document_versions` own registered metadata
- `reconciliation_runs` owns run-level scan history and progress
- `ingestion_jobs` owns downstream work created by reconciliation
- `audit_events` owns operator/system-visible reconciliation decisions

Expected semantics:

- discovered: an object appears in the object store but has no matching registered document/version row
- changed: a registered object still exists, but object identity metadata differs from the latest known version
- deleted: a registered object is no longer observed in the configured bucket/prefix during a completed scan

Invariants:

- object-store listing happens outside database transactions
- each listed page or bounded object batch is persisted in a short transaction
- reconciliation may create registration-like metadata and ingestion jobs, but does not parse PDFs directly
- job creation is idempotent through stable idempotency keys derived from bucket, key, observed version metadata, and intended stage
- repeated reconciliation runs should converge on the same database state when the object store is unchanged
- deleted handling must not remove derived rows immediately; derived data cleanup should be explicit and reversible at first

Failure modes:

- listing can return partial pages before the worker crashes
- object metadata can be weak or absent depending on S3 gateway behavior
- object changes during a scan can produce temporarily inconsistent observations
- a failed run must remain visible in `reconciliation_runs`
- stale run recovery must avoid two active workers owning the same reconciliation scope

Security implications:

- reconciliation is a privileged system workflow
- discovered objects should not become queryable without an authorization policy and tenant/classification assignment
- audit events must distinguish operator registration from system discovery
- object keys and metadata may reveal sensitive information and should be treated as security-relevant logs

## PDF Extraction

Problem before this component: document registration creates durable `extract_pdf` jobs, but no worker can turn object-store bytes into database-owned parsed text.

Simpler implementation that fails: storing one whole-document text blob loses page boundaries, makes citation validation harder, and makes retries awkward because partial output can be duplicated.

Abstraction provided:

- `PdfParser` converts PDF bytes into `{ parserVersion, pageCount, pages[] }`
- `parsed_pages` stores one row per document version and page number
- `buildExtractPdfHandler` coordinates metadata lookup, object download, parsing, and derived-data persistence

What it hides internally:

- `pdfjs-dist` loading tasks
- per-page text extraction
- text-item flattening and whitespace normalization
- stream-to-buffer conversion

Invariants:

- object storage remains the source of truth
- object-store reads and PDF parsing happen outside database transactions
- parsed pages are derived and can be deleted/rebuilt
- retries are idempotent because the handler deletes existing parsed pages for the document version before inserting replacement rows in one transaction
- parsed page rows are unique by `(document_version_id, page_number)`
- successful extraction advances `document_versions.status` to `chunking`
- the one-shot worker command claims at most one job and exits

Failure modes:

- missing document version makes the job fail
- missing object makes the job fail through `ObjectNotFoundError`
- invalid or unsupported PDF bytes fail with `PdfParseError`
- worker crash after parsing but before persistence leaves no partial parsed-page transaction
- worker crash during persistence rolls back the delete/insert/update transaction

Security implications:

- parsed text may contain sensitive document content and must be tenant-scoped in later retrieval queries
- parser errors must not leak object-store credentials or authorization headers
- PDF parsing is CPU and memory work; large-file limits are still needed before production use
- continuous polling and graceful shutdown are intentionally deferred until one-shot extraction is proven locally

## Deterministic Chunking

Problem before this component: parsed pages can be too large for embedding and retrieval. Later citations also need chunks to retain page-range metadata.

Simpler implementation that fails: splitting on arbitrary request-time boundaries makes embeddings non-repeatable and makes rebuilds hard to compare.

Abstraction provided:

- `DocumentChunker` converts parsed page text into ordered chunks
- `DeterministicTextChunker` provides stable character-window chunking with overlap
- `chunks` stores one row per document version and chunk index
- `buildChunkDocumentHandler` coordinates parsed-page loading, chunking, persistence, and next-job creation

Invariants:

- chunking reads only `parsed_pages`
- chunk rows are derived and can be deleted/rebuilt
- retries are idempotent because the handler replaces chunks for the document version inside one transaction
- chunk order is stable through `chunk_index`
- each chunk stores `start_page`, `end_page`, `chunker_version`, and `text_sha256`
- successful chunking advances `document_versions.status` to `embedding`
- successful chunking creates one pending `embed_chunks` job with an idempotency key

Failure modes:

- no parsed pages makes chunking fail
- invalid chunker configuration fails at construction
- crash during chunk persistence rolls back delete/insert/update/job creation
- chunk-size choices can hurt retrieval quality even when mechanically correct

Security implications:

- chunks contain sensitive document text and must remain tenant-scoped later
- authorization filters must be applied before vector retrieval candidates are selected
- content hashes are for determinism and deduplication checks, not access control

## Embedding Persistence

Problem before this component: chunks exist as text, but retrieval needs numeric vectors that can be compared by distance.

Simpler implementation that fails: computing embeddings on every query or worker retry wastes model calls and makes reproducibility difficult.

Abstraction provided:

- `EmbeddingModel` converts chunk text into vectors
- `DeterministicEmbeddingModel` gives repeatable local vectors without external API calls
- `embedding_records` stores one vector per chunk and embedding model
- `buildEmbedChunksHandler` coordinates chunk loading, embedding generation, vector persistence, and version status update

Invariants:

- embedding model calls happen outside database transactions
- embedding records are derived and can be rebuilt from `chunks`
- retries replace records for the same document version and model
- stored vector dimensions must match the model dimensions
- current baseline stores 8-dimensional vectors using pgvector
- successful embedding advances `document_versions.status` to `indexed`

Failure modes:

- no chunks makes embedding fail
- missing vectors from the model make embedding fail
- wrong vector dimensions make embedding fail
- model/API failures will follow queue retry policy once a real model adapter is introduced
- crash during persistence rolls back vector insertions and status update

Security implications:

- vectors are derived from sensitive text and must follow the same tenant access controls
- embedding model inputs may leave the system boundary once a real provider is introduced
- model API keys must never be logged
- retrieval authorization must be applied before vector search candidates are selected

## Exact Vector Retrieval

Problem before this component: embeddings are persisted, but there is no way to retrieve the nearest chunks for a query vector.

Simpler implementation that fails: selecting top-k vectors globally and filtering unauthorized rows afterward can leak cross-tenant candidates and reduce result quality for the authorized tenant.

Abstraction provided:

- `exactVectorSearch` accepts a query vector, tenant scope, embedding model, limit, optional classifications, optional ACL subjects, and optional document-version scope
- PostgreSQL computes cosine distance with pgvector's `<=>` operator
- candidate filtering and ranking happen in one parameterized SQL query

Invariants:

- tenant filtering is in the SQL `WHERE` clause
- classification filtering is in the SQL `WHERE` clause
- optional document-version filtering is in the SQL `WHERE` clause
- only `indexed` document versions are retrievable
- embedding model must match the query vector's model
- `LIMIT` is applied after authorized candidate filtering and distance ordering
- current retrieval is exact scan, not ANN

Failure modes:

- empty query vectors are rejected before SQL
- invalid vector dimensions fail at pgvector cast/query time
- exact scan will become slow as embedding volume grows
- classification filters that are too narrow can return no rows
- document-version filters that point to unindexed or unauthorized versions return no rows

Security implications:

- authorization scope must be query input, not a post-processing step
- tenant and document ACL predicates must be applied in SQL before distance ordering and `LIMIT`
- future direct query-vector submission must only be allowed for trusted clients using compatible model/dimensions
- retrieval results contain document text and citation metadata, so returned rows need the same access controls as source documents

## Upcoming Authorization And ACL Layer

Problem before this component: the current development API key derives one tenant identity, and exact retrieval filters by tenant. That prevents accidental cross-tenant search in the current local flow, but it does not express which users, service accounts, roles, or groups may read each document.

Simpler implementation that fails: retrieving the top-k vectors for a tenant and then filtering unauthorized documents in application code can leak ranked cross-ACL candidates through timing, scores, counts, logs, or prompt construction. It can also return poor results because `LIMIT` may be spent on rows that the caller cannot read.

Abstraction to introduce:

- an authorization context derived from authenticated credentials
- document ACL metadata stored with document/version metadata
- a retrieval filter object that represents the caller's allowed tenant, roles, groups, subjects, and classification ceilings
- SQL generation that applies authorization predicates before vector ranking

What it should hide internally:

- token/session parsing
- tenant membership checks
- role and group expansion
- document ACL predicate construction
- future policy-engine integration if the local rules become too complex

Invariants:

- request bodies must not supply tenant identity, actor identity, or authorization scopes
- authorization scope is derived before retrieval starts
- retrieval SQL filters by tenant and ACL metadata before `ORDER BY embedding <=> query_vector`
- `LIMIT` is applied only after authorized candidate filtering
- prompt construction, streaming events, and generation receive only authorized chunks
- object-store access is not sufficient authorization for query results

Failure modes:

- missing or invalid credentials return `401`
- authenticated callers without document access return empty retrieval results, not cross-document candidates
- stale ACL metadata can overexpose or underexpose documents until reconciliation or metadata updates repair it
- ACL predicates that do not match retrieval indexes can make vector search slow

Security implications:

- document text, chunks, embeddings, prompts, generated answers, logs, traces, and streamed events all inherit document sensitivity
- classification and ACL fields must be treated as security metadata, not convenience filters
- authorization failures should avoid revealing whether a specific document exists outside the caller's scope
- future direct query-vector submission must still use server-derived authorization filters

## Query API Baseline

Problem before this component: exact retrieval, context construction, and generation exist as packages, but callers need one authorized HTTP workflow that coordinates them.

Simpler implementation that fails: accepting tenant IDs or query vectors from ordinary clients would bypass the authentication boundary or allow incompatible vectors. Returning raw generation text would also skip output validation.

Abstraction provided:

- `POST /v1/query` validates query text, limit, and optional classification filters
- the route authenticates the caller and derives tenant scope from `AuthContext`
- the route embeds query text with the configured `EmbeddingModel`
- the route calls `exactVectorSearch`
- the route constructs budgeted context
- the route builds a prompt and returns a validated structured answer

Invariants:

- request bodies do not include tenant identity
- invalid request bodies are rejected before embedding
- unauthenticated requests return `401`
- query dependencies are injected explicitly
- prompt construction and generation happen only after authorized retrieval and context construction

Failure modes:

- missing query dependencies return `503`
- embedding model failure returns `500`
- retrieval database failure returns `500`
- malformed generation output returns `502 invalid_model_output`
- empty result sets return `200` with an empty context and deterministic fallback answer

Security implications:

- authorization scope comes from authentication, not request JSON
- returned chunks contain document text
- production document ACLs must be enforced inside retrieval SQL before ranking, not after query results are returned
- direct query-vector submission remains deferred to trusted clients only

## Context Construction

Problem before this component: retrieval can return more text than a model context window should receive, and citations need stable metadata alongside selected text.

Simpler implementation that fails: passing all retrieved chunks to generation can exceed model limits and makes answer citations harder to validate.

Abstraction provided:

- `constructContext` accepts retrieved chunk candidates and a token budget
- token counting uses an injected `Tokenizer` boundary with deterministic whitespace counting as the local default
- selected blocks preserve document IDs, chunk IDs, page ranges, scores, and citation IDs

Invariants:

- context construction does not call a model
- selected blocks preserve retrieval order
- selection stops before exceeding the token budget
- empty text candidates are ignored
- each selected block gets a stable citation ID for the constructed context

Failure modes:

- invalid token budgets throw before construction
- approximate token estimates can differ from real model tokenization
- a small budget can produce an empty context

Security implications:

- context blocks contain retrieved document text
- context construction must only receive already-authorized retrieval candidates
- citation IDs are local references, not authorization proofs

## Prompt Construction

Problem before this component: generation can consume constructed context directly, but the actual model-facing instructions are implicit and hard to inspect.

Simpler implementation that fails: building prompt strings inline in the query route mixes HTTP coordination, prompt policy, citation formatting, and output-contract instructions.

Abstraction provided:

- `buildGenerationPrompt` accepts query text and constructed context
- prompt messages separate system instructions from the user query/context payload
- prompt context blocks expose citation IDs, document IDs, chunk IDs, page ranges, and text
- the output contract states that generation should produce JSON with `answer` and `citations`

Invariants:

- prompt construction is deterministic
- prompt construction does not call a model
- empty queries are rejected
- required citation IDs come from selected context blocks only
- prompt citation IDs are request-local and must still be validated after generation

Failure modes:

- empty query text throws before generation
- prompt text can exceed a provider-specific model window until the default tokenizer is replaced with one compatible with the chosen model
- prompt injection inside retrieved document text remains possible and must be handled by stronger prompting and downstream validation

Security implications:

- prompts contain sensitive retrieved document text
- prompts should not be logged in production by default
- prompt instructions reduce but do not eliminate unsupported-answer or injection risk

## Structured Generation

Problem before this component: query retrieval can assemble context, but there is no answer object contract or citation validation boundary.

Simpler implementation that fails: returning raw model text gives callers no reliable citation structure and allows unsupported citations to pass through.

Abstraction provided:

- `GenerationModel` accepts a constructed prompt
- `GeneratedAnswerSchema` validates structured output shape
- `validateGeneratedAnswer` checks cited context IDs against the selected context blocks
- `DeterministicGenerationModel` provides a local no-network baseline
- `ProviderGenerationModel` lets a provider client satisfy the same answer contract

Invariants:

- generation receives a prompt built from constructed context, not arbitrary retrieved rows
- generated answers must be non-empty strings
- generated citations must reference existing context block citation IDs
- citation validation runs before the API returns an answer
- deterministic generation remains the default local baseline
- provider generation is enabled explicitly by runtime configuration

Failure modes:

- malformed generation output fails validation
- unknown citation IDs return an invalid model output error at the API boundary
- empty context produces a deterministic fallback answer with no citations
- provider transport, provider rate limits, and malformed provider JSON are handled before citation validation

Security implications:

- cited IDs prove only that the model referenced selected context, not that the caller is authorized
- generation input contains sensitive context text
- provider API keys must stay in runtime configuration and be redacted from logs
- provider output is untrusted even when strict structured output is requested

## Generation Provider Boundary

Problem before this component: a real LLM call needs to fit the existing `GenerationModel` interface without spreading provider SDK request shapes through the query route.

Simpler implementation that fails: calling a provider SDK directly from the route couples HTTP coordination to model transport, makes tests depend on network behavior, and gives no consistent place to classify provider failures.

Abstraction provided:

- `ProviderGenerationModel` implements `GenerationModel`
- `StructuredGenerationProviderClient` is injected into that model
- provider input receives model name, prompt version, messages, and output contract
- generation failures can be classified as retryable, invalid output, or permanent
- `GrokChatCompletionsClient` translates the generic prompt to the xAI chat-completions REST API

Invariants:

- provider adapters are explicitly selected through runtime configuration
- the deterministic model remains the local test baseline
- provider output still passes through structured answer and citation validation
- provider SDK details stay outside the query route
- Grok responses must contain JSON content matching the answer/citation schema

Failure modes:

- HTTP `429` and `5xx` responses from Grok are retryable provider failures
- other non-success Grok responses are permanent provider failures
- malformed provider output becomes invalid output during validation
- unexpected provider client failures are treated as permanent unless classified by the provider adapter

Security implications:

- provider prompts contain retrieved document text
- provider API keys must stay in runtime config and out of logs
- provider output remains untrusted until validated

## Query Streaming Envelope

Problem before this component: long-running query work has only one final HTTP response, so callers cannot observe progress through retrieval, context construction, prompt construction, and answer generation.

Simpler implementation that fails: inventing ad hoc newline-delimited JSON or partial text chunks before defining event semantics makes clients hard to evolve and errors ambiguous after headers are sent.

Abstraction provided:

- `@platform/streaming` encodes JSON server-sent events
- `POST /v1/query/stream` emits named events for each completed query stage
- the route authenticates and validates before opening the event stream

Invariants:

- invalid bodies still return `400` JSON before streaming starts
- missing or invalid credentials still return `401` JSON before streaming starts
- after headers are sent, failures are reported as an `error` event
- this is stage-level streaming, not token-by-token provider streaming

Failure modes:

- client disconnect handling is still minimal
- post-header errors cannot change the HTTP status code
- large event payloads can expose chunks, context, prompts, and answers just like the non-streaming route

Security implications:

- streamed events contain sensitive retrieved text and prompts
- authentication and authorization scope must be established before writing stream headers
- event data must remain JSON-encoded to avoid malformed SSE frames

## Retry Primitives

Problem before this component: future model and object-store calls will fail transiently, but retries need bounded attempts, explicit classification, and testable waiting behavior.

Simpler implementation that fails: retrying every error in a loop can amplify permanent failures, hide bugs, and make tests slow or flaky.

Abstraction provided:

- `retry` runs an async operation with classified retry decisions
- `calculateExponentialBackoffMs` computes capped backoff
- callers can inject `sleep` and deterministic jitter
- permanent and exhausted failures have distinct error types

Invariants:

- max attempts must be a positive integer
- backoff delays are non-negative and capped
- permanent errors stop immediately
- exhausted retryable errors report the final attempt count

Failure modes:

- wrong classifiers can retry permanent errors or stop transient ones
- retries can increase load during outages without caller-side limits
- retry integration must not wrap database transactions around external calls

Security implications:

- retry error messages must avoid leaking secrets
- retries must be paired with idempotent operations
- provider retries need rate-limit awareness before production use

## Document Registration

Problem before this component: operators need to register documents already present in object storage, but the API had no workflow connecting object metadata, database metadata, ingestion jobs, and audit history.

Simpler implementation that fails: writing a document row without checking object storage can enqueue ingestion for missing or unsupported objects. Checking object storage inside a database transaction keeps database locks open while waiting on an external service.

Abstraction provided: `registerDocument` coordinates one object metadata check followed by one short database transaction.

What it hides internally:

- object metadata lookup
- PDF content-type validation
- document row creation
- document version creation
- current-version pointer update
- ingestion job creation
- audit event creation

Invariants:

- original object storage remains the source of truth
- object metadata is checked before the database transaction
- only `application/pdf` objects are accepted
- document logical names are unique per tenant
- the document version is queued only if an ingestion job is created in the same transaction
- audit event creation is part of the same transaction as metadata registration

Failure modes:

- missing object returns `404`
- non-PDF object returns `415`
- duplicate tenant/logical-name registration returns `409`
- missing app dependencies return `503`
- unexpected database or object-store failures return `500`

Security implications:

- external input is validated with Zod
- SQL writes use parameters
- raw object-store errors are not exposed in HTTP responses
- authorization is not implemented yet, so this route is not production-safe

## Migration Runner

Problem before this component: migration SQL files existed, but there was no version-controlled execution history in the database.

Simpler implementation that fails: manually running SQL files works locally, but it does not tell later processes which files ran, whether a file was edited after application, or what remains pending.

Abstraction provided: the migration runner turns an ordered directory of trusted SQL files into an applied schema history table.

What it hides internally:

- file discovery
- deterministic ordering
- checksum calculation
- applied-history lookup
- drift detection
- one transaction per migration file

Invariants:

- migration filenames must match `NNN_name.sql`
- migration version numbers must be unique
- applied migration files must still exist on disk
- applied migration checksums must not change
- each pending migration is recorded only after its SQL succeeds

Transaction boundary:

- creating the `schema_migrations` table is separate bootstrap work
- each migration file runs in its own database transaction
- metadata insertion for that migration is in the same transaction as the migration SQL

Security implications:

- migration SQL is trusted repository code, not user input
- migration metadata writes use parameterized SQL
- database credentials come from validated runtime config

Local command:

```bash
npm run db:migrate
```
