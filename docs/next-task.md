# Next Task

## Completed Learning Exercise

The small `node-postgres` exercise is implemented as:

```bash
npm run db:exercise
```

It covers `Pool`, parameterized queries, `RETURNING`, typed result rows, `PoolClient`, explicit transactions, rollback, releasing connections, and closing the pool.

## Completed Project Step

The first real ingestion handlers are implemented for `extract_pdf` and `chunk_document`.

Extraction:

- loads document version metadata
- reads the PDF through `ObjectStore.getObjectStream`
- parses page text through `PdfParser`
- replaces derived `parsed_pages` rows in one short transaction
- advances the document version to `chunking`
- creates an idempotent `chunk_document` job

Chunking:

- loads ordered `parsed_pages`
- creates deterministic text chunks
- replaces derived `chunks` rows in one short transaction
- advances the document version to `embedding`
- creates an idempotent `embed_chunks` job

## One-Shot Extraction Command

The one-shot command is:

```bash
npm run run:once --workspace=@platform/ingestion-worker
```

It claims at most one pending `extract_pdf` or `chunk_document` job and exits.

## Integration Check

The local integration check is:

```bash
npm run e2e:ingestion-pipeline
```

It writes a small valid PDF to SeaweedFS, inserts a registered document/version/job into PostgreSQL, runs the worker once for extraction, once for chunking, and once for embedding, then verifies `parsed_pages`, `chunks`, `embedding_records`, and indexed document-version status.

## Completed Query Flow

The minimal query route is implemented as `POST /v1/query`.

It:

- authenticates the caller
- embeds query text
- applies tenant-scoped exact retrieval
- constructs token-budgeted context
- builds explicit prompt messages
- returns a structured answer with validated citations
- uses deterministic generation by default or Grok when `GENERATION_PROVIDER=grok`

## Completed Local Ingest/Query Split

PDF ingestion and query inspection are separate local commands:

```bash
npm run ingest:pdf --workspace=@platform/ingestion-worker -- "/absolute/path/file.pdf"
```

```bash
npm run query:rag --workspace=@platform/ingestion-worker -- \
  "query text" \
  --document-version-id "<documentVersionId>"
```

`ingest:pdf` mutates object storage and PostgreSQL. `query:rag` is read-only apart from opening a database connection and can either search the authorized corpus or a specified indexed document version.

## Smallest Next Project Step

Implement the reconciliation worker database mutation loop before automatic cleanup.

The next slice should:

- use the existing paginated `ObjectStore.listObjects`
- use the existing `reconciliation_runs` migration
- define run states such as `running`, `completed`, and `failed`
- record reconciliation scope, worker ID, cursor/progress, counters, timestamps, and sanitized error summary
- use `@platform/reconciliation` to compare object-store summaries with registered `documents` and `document_versions`
- create ingestion jobs only for changed objects that have enough registered metadata to process safely
- write audit events for system reconciliation decisions

Transaction rules:

- do not hold a database transaction while calling `listObjects`
- process each object-store page or bounded batch in a short transaction
- create metadata changes, ingestion jobs, and audit events together
- use stable idempotency keys so rerunning the same page cannot duplicate jobs

Do not implement automatic deletion of derived rows in the first slice. Deleted objects should be represented as metadata state or audit observations until the cleanup policy is explicit.

## Completed Object Listing And Reconciliation Comparison Baseline

Implemented:

- `ObjectStore.listObjects`
- S3 `ListObjectsV2Command` adapter
- `reconciliation_runs` migration
- `@platform/reconciliation` discovered/changed/unchanged/deleted comparison

## Completed Provider Retry Slice

Provider-backed generation and embedding models now support optional retry policy.

Implemented boundaries:

- retryable provider errors retry
- permanent provider errors stop immediately
- invalid provider output does not retry
- exhausted attempts remain classified as retryable provider failure
- deterministic local models remain the default test/server baseline

## Completed Grok Generation Slice

The registry API can now use Grok/xAI for the final structured answer:

```bash
GENERATION_PROVIDER=grok \
GROK_API_KEY="$XAI_API_KEY" \
GROK_MODEL=grok-4.5 \
npm run dev:registry
```

The implementation keeps the same prompt, output schema, retry, and citation-validation boundaries as deterministic generation. The next smallest provider step is a live smoke test against a known ingested PDF with a real API key, followed by token-level provider streaming only after the non-streaming behavior is stable.

## Completed Continuous Worker Slice

The continuous worker command is:

```bash
npm run run:worker --workspace=@platform/ingestion-worker
```

It loops around `runOnce`, sleeps only after idle results, and stops claiming new work after `SIGTERM` or `SIGINT`.

## Completed Streaming Slice

The stage-level streaming route is implemented as `POST /v1/query/stream`.

It emits:

- `retrieval.completed`
- `context.completed`
- `prompt.completed`
- `answer.completed`
- `error` for failures after headers are written

This is not token-by-token model streaming yet.
