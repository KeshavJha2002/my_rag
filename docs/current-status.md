# Current Status

Last updated: 2026-08-02

## Implemented

- npm workspaces are configured from the root `package.json`.
- Workspace packages currently detected by npm:
  - `@platform/registry-api`
  - `@platform/config`
  - `@platform/database`
  - `@platform/object-store`
  - `@platform/pdf`
  - `@platform/chunking`
  - `@platform/context`
  - `@platform/prompt`
  - `@platform/embeddings`
  - `@platform/evaluation`
  - `@platform/generation`
  - `@platform/hybrid`
  - `@platform/reranking`
  - `@platform/retrieval`
  - `@platform/retries`
  - `@platform/streaming`
- `@platform/registry-api` exposes a `buildApp` factory.
- Registry API server startup and graceful shutdown are implemented.
- Liveness and readiness routes are implemented.
- Readiness returns `503` when shutdown has started.
- Readiness checks PostgreSQL through an injected dependency with a short timeout.
- `POST /v1/documents` validates registration requests and registers existing PDF objects through injected dependencies.
- Registry document registration requires a development API key.
- Registry document registration derives `tenantId` and `createdBy` from authenticated context instead of the request body.
- Document registration verifies object metadata before opening a database transaction.
- Document registration creates document metadata, a queued document version, a pending ingestion job, and an audit event in one transaction.
- `@platform/config` validates local runtime settings with Zod.
- `@platform/database` includes a separate migration runner command.
- Applied migrations are tracked in `schema_migrations` with filename and checksum.
- A separate `node-postgres` exercise command demonstrates `Pool`, parameterized queries, `RETURNING`, `PoolClient`, transactions, rollback, release, and pool shutdown.
- `@platform/object-store` includes an AWS SDK v3 adapter for S3-compatible object stores.
- `@platform/object-store` can read object bodies as Node.js streams through `getObjectStream`.
- `@platform/object-store` can list objects with prefix, cursor, page size, object metadata, and next cursor through `listObjects`.
- `@platform/pdf` parses PDF bytes into a deterministic page-text representation using `pdfjs-dist`.
- Migration `005_parsed_pages.sql` stores page-level extracted text as rebuildable derived data.
- `@platform/ingestion-worker` includes an `extract_pdf` handler that reads a registered object, parses page text, replaces prior parsed pages for that document version, and advances the document version to `chunking`.
- `@platform/ingestion-worker` has a one-shot `run:once` command that wires PostgreSQL, SeaweedFS S3, `PdfJsParser`, chunking, and embedding handlers.
- `@platform/chunking` implements deterministic text chunking with stable chunk indexes, page ranges, overlap, and SHA-256 content hashes.
- Migration `006_chunks.sql` stores chunk text as rebuildable derived data.
- `@platform/ingestion-worker` includes a `chunk_document` handler that reads `parsed_pages`, replaces prior `chunks`, advances the document version to `embedding`, and creates an idempotent `embed_chunks` job.
- `@platform/embeddings` includes a deterministic fake embedding model for local tests and persistence checks.
- `@platform/embeddings` includes a non-default provider adapter boundary with output validation, retryable/permanent failure classification, and optional retry policy.
- Migration `007_embedding_records.sql` stores vectors in PostgreSQL using pgvector.
- `@platform/ingestion-worker` includes an `embed_chunks` handler that reads `chunks`, generates embeddings outside a transaction, replaces prior embedding rows for the model, and advances the document version to `indexed`.
- `@platform/ingestion-worker` includes `ingest:pdf`, a local command that uploads one PDF, registers metadata, runs extraction/chunking/embedding, and prints ingestion metrics without querying.
- `@platform/retrieval` implements exact pgvector cosine search over embedded chunks.
- Exact retrieval applies tenant, classification, model, indexed-version, optional document-version, and ACL filters inside SQL before ranking and limiting candidates.
- `@platform/ingestion-worker` includes `query:rag`, a local read-only query inspection command that can search the authorized corpus or one specified `documentVersionId`.
- `@platform/context` constructs token-budgeted context blocks from retrieved chunks while preserving citation metadata.
- `@platform/context` exposes an injectable `Tokenizer` boundary and keeps `WhitespaceTokenizer` as the deterministic default.
- `@platform/prompt` converts query text and constructed context into explicit prompt messages, context blocks, required citation IDs, and an output contract.
- `@platform/hybrid` implements deterministic keyword tokenization, keyword candidate scoring, and vector/keyword result merging.
- `@platform/reranking` implements a reranker interface and deterministic local reranker that preserves citation metadata.
- `@platform/evaluation` implements deterministic citation precision, context recall, and exact-answer-match primitives.
- `@platform/generation` defines a generation model interface, validates structured answer output, rejects citations that do not exist in the constructed context, and includes a Grok/xAI chat-completions adapter with classified provider failures and optional retry policy.
- `@platform/retries` implements standalone retry primitives with exponential backoff, optional jitter, injected sleep, permanent failure handling, and exhausted-attempt handling.
- `@platform/streaming` encodes JSON server-sent events for streaming HTTP responses.
- `POST /v1/query` authenticates callers, embeds query text with the configured embedding model, runs ACL-filtered vector or hybrid retrieval, optionally reranks candidates, constructs budgeted context, builds a prompt-shaped artifact, and returns a validated structured answer with citations.
- The registry API composition root can use deterministic local generation or Grok generation via `GENERATION_PROVIDER`.
- `POST /v1/query/stream` exposes the same deterministic query flow as server-sent events for retrieval completion, context construction, prompt construction, and final answer completion.
- A local end-to-end ingestion pipeline check validates PDF extraction, chunking, embedding persistence, and exact retrieval against PostgreSQL and SeaweedFS.
- The registry API composition root wires the S3 adapter into document registration.
- The S3 adapter has been manually checked against local SeaweedFS using `CreateBucket`, `PutObject`, `HeadBucket`, and `HeadObject`.
- A local end-to-end registration check command starts the registry API in-process, calls `POST /v1/documents`, verifies PostgreSQL rows, and cleans up its check data.
- `@platform/database` includes PostgreSQL-backed ingestion job queue primitives.
- Queue claims use `FOR UPDATE SKIP LOCKED` and worker leases.
- Queue failure handling supports retry backoff, dead-lettering, and stale lease recovery.
- `@platform/ingestion-worker` includes a minimal `runOnce` worker loop that claims one job, invokes an injected handler, and completes or fails the job.
- `@platform/ingestion-worker` includes `runUntilStopped` plus `npm run run:worker --workspace=@platform/ingestion-worker` for continuous polling with signal-driven graceful shutdown.
- PostgreSQL and SeaweedFS services are described in `docker-compose.yaml`.
- TypeScript typechecking, build, and test scripts run across workspaces.

## Not Implemented

- Production authentication provider integration.
- Full production authorization policy. Current baseline supports document ACL rows and subject filtering during retrieval, but not roles, groups, or policy administration.
- Full reconciliation worker that mutates metadata and creates jobs from reconciliation decisions.
- Token-level provider streaming is not implemented yet.

## Upcoming Reconciliation Phase

The next ingestion-plane phase is a reconciliation worker that compares the object store against PostgreSQL metadata. Original documents in SeaweedFS remain the source of truth; database rows describe registration and derived processing state.

The first reconciliation baseline should use `ObjectStore.listObjects` with pagination and object metadata. It should record each scan in `reconciliation_runs`, discover unregistered objects, detect changed registered objects by stable object identity metadata, and mark registered objects missing from the object-store listing as deleted or unavailable. The worker should not parse PDFs, chunk text, or generate embeddings directly. Its job is metadata comparison and durable job creation.

Expected semantics:

- discovered: object exists in the configured bucket/prefix but has no matching registered document/version row
- changed: object exists and matches a registered document, but size, ETag, version ID, or last-modified metadata indicates a new object version should be registered for ingestion
- deleted: object was previously registered but is no longer visible in the object-store listing for the configured scope

Transaction boundary:

- object-store listing happens outside database transactions
- each page or bounded batch is reconciled in a short transaction
- ingestion jobs and audit events are created in the same transaction as metadata state changes
- the worker must be safe to rerun after crashes

## Verification

The following commands pass:

```bash
npm run typecheck --workspaces
npm run build --workspaces
npm run test --workspaces
docker-compose config
```

With the local PostgreSQL container running, the following command applies migrations and is idempotent on repeat runs:

```bash
npm run db:migrate
```

With the local PostgreSQL container running, the following command runs the `node-postgres` exercise against temporary database state:

```bash
npm run db:exercise
```

With PostgreSQL and SeaweedFS running, the following command checks document registration through the HTTP API:

```bash
npm run e2e:register-document
```

With PostgreSQL and SeaweedFS running, the following command checks extraction and chunking:

```bash
npm run e2e:ingestion-pipeline
```
