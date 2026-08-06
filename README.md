# Pre-LLM RAG Platform

This repository is a TypeScript/npm-workspaces monorepo for building an enterprise document intelligence and RAG platform from first principles.

The local default still uses deterministic models so ingestion, retrieval, prompting, and citation validation are cheap and reproducible. A Grok/xAI chat-completions adapter is also wired behind the same generation interface for real structured LLM answers when `GENERATION_PROVIDER=grok` is configured.

- object storage as source of truth
- document registration
- durable ingestion jobs
- PDF extraction
- deterministic chunking
- deterministic embedding simulation
- vector persistence in PostgreSQL/pgvector
- ACL-aware vector and keyword retrieval
- hybrid result merging
- deterministic reranking
- token-budgeted context construction
- prompt construction
- deterministic or Grok-backed structured generation
- citation and evaluation primitives
- reconciliation comparison logic

## Architecture

```mermaid
flowchart LR
  operator[Operator] --> api[Registry API]
  api --> auth[Development API-key auth]
  api --> s3[SeaweedFS S3 gateway]
  api --> pg[(PostgreSQL + pgvector)]

  s3 --> worker[Ingestion worker]
  pg --> worker
  worker --> pdf[PDF parser]
  pdf --> pages[parsed_pages]
  pages --> chunks[chunks]
  chunks --> embeddings[deterministic embeddings]
  embeddings --> vectors[embedding_records]
  vectors --> pg

  user[Query caller] --> api
  api --> retriever[ACL-filtered retrieval]
  retriever --> vector[exact vector search]
  retriever --> keyword[keyword search]
  vector --> hybrid[hybrid merge]
  keyword --> hybrid
  hybrid --> rerank[deterministic rerank]
  rerank --> context[token-budgeted context]
  context --> prompt[prompt construction]
  prompt --> generation[deterministic or Grok generation]
```

## Runtime Processes

- `@platform/registry-api`: Fastify HTTP API for health checks, document registration, and query simulation.
- `@platform/ingestion-worker`: one-shot and continuous worker commands for ingestion jobs.
- `@platform/database`: migration runner and database playground commands.

Migrations are intentionally run outside API startup.

## Infrastructure

`docker-compose.yaml` defines:

- PostgreSQL with pgvector: `pgvector/pgvector:pg17`
- SeaweedFS master
- SeaweedFS volume
- SeaweedFS filer
- SeaweedFS S3 gateway

The application talks to SeaweedFS only through the S3-compatible adapter.

## Packages

- `@platform/config`: Zod-validated environment configuration.
- `@platform/database`: `node-postgres` pool, transactions, migrations, and job queue primitives.
- `@platform/object-store`: provider-neutral object-store interface and AWS SDK v3 S3 adapter.
- `@platform/pdf`: PDF byte parsing into page-level text.
- `@platform/chunking`: deterministic page-text chunking.
- `@platform/embeddings`: deterministic embedding simulation and provider boundary.
- `@platform/retrieval`: exact pgvector search and PostgreSQL full-text keyword search.
- `@platform/hybrid`: deterministic vector/keyword result merging.
- `@platform/reranking`: deterministic reranking boundary.
- `@platform/context`: token-budgeted context construction with injectable tokenizer.
- `@platform/prompt`: prompt-shaped simulation artifact construction.
- `@platform/generation`: deterministic structured answers, Grok chat-completions adapter, retry classification, and citation validation boundary.
- `@platform/evaluation`: citation precision, context recall, and exact answer match.
- `@platform/reconciliation`: object-store vs registry comparison primitives.
- `@platform/retries`: retry/backoff primitives.
- `@platform/streaming`: server-sent event encoding.

## Data Model

Current migrations:

- `001_enable_extensions.sql`: PostgreSQL extensions, including pgvector support.
- `002_documents.sql`: `documents` and `document_versions`.
- `003_ingestion_jobs.sql`: PostgreSQL-backed durable job queue.
- `004_audit_events.sql`: audit log table.
- `005_parsed_pages.sql`: rebuildable page-level PDF extraction output.
- `006_chunks.sql`: rebuildable deterministic chunks.
- `007_embedding_records.sql`: pgvector-backed embedding records.
- `008_document_acl.sql`: document ACL entries used by retrieval filters.
- `009_reconciliation_runs.sql`: reconciliation run tracking.

Original PDFs in object storage are the source of truth. Parsed pages, chunks, embeddings, retrieval indexes, and evaluation outputs are derived and rebuildable.

## Query Simulation

`POST /v1/query` runs the current RAG query path:

1. Authenticate with development API key.
2. Derive tenant and actor from auth context.
3. Embed query text with deterministic local embeddings.
4. Run ACL-filtered vector retrieval.
5. Optionally run keyword retrieval.
6. Optionally merge vector and keyword results.
7. Optionally rerank results.
8. Construct token-budgeted context.
9. Build a prompt-shaped artifact.
10. Return a structured answer with validated citations. The default answer is deterministic; with `GENERATION_PROVIDER=grok`, the answer comes from Grok/xAI through the provider boundary.

Retrieval filters are applied in SQL before ranking and limiting. This matters: post-filtering top-k results can leak cross-tenant or unauthorized candidates and can also drop better authorized candidates.

Example request:

```bash
curl -s http://localhost:3000/v1/query \
  -H 'authorization: Bearer local_registry_api_key' \
  -H 'content-type: application/json' \
  -d '{
    "query": "What does the handbook say?",
    "limit": 5,
    "contextMaxTokens": 1200,
    "classifications": ["internal"],
    "retrievalMode": "hybrid",
    "rerank": true
  }'
```

Streaming uses stage-level server-sent events:

```bash
curl -N http://localhost:3000/v1/query/stream \
  -H 'authorization: Bearer local_registry_api_key' \
  -H 'content-type: application/json' \
  -d '{"query":"What does the handbook say?","retrievalMode":"hybrid","rerank":true}'
```

This is not token-by-token model streaming.

## Optional Grok Generation

The registry API defaults to deterministic local generation:

```bash
GENERATION_PROVIDER=deterministic npm run dev:registry
```

To call Grok/xAI for the final answer, configure the provider at process startup:

```bash
GENERATION_PROVIDER=grok \
GROK_API_KEY="$XAI_API_KEY" \
GROK_MODEL=grok-4.5 \
npm run dev:registry
```

The Grok adapter calls the xAI chat-completions REST API at `GROK_BASE_URL`, which defaults to `https://api.x.ai/v1`. It requests strict JSON-schema output with:

```json
{
  "answer": "string",
  "citations": [{ "citationId": "ctx-1" }]
}
```

The provider output is still treated as untrusted. The API validates the JSON shape and rejects citations that do not reference one of the selected context blocks.

## Local Setup

Install dependencies:

```bash
npm install
```

Start infrastructure:

```bash
docker-compose up -d
```

Apply migrations:

```bash
npm run db:migrate
```

Run the registry API:

```bash
npm run dev:registry
```

Run one ingestion job and exit:

```bash
npm run run:once --workspace=@platform/ingestion-worker
```

Run the continuous ingestion worker:

```bash
npm run run:worker --workspace=@platform/ingestion-worker
```

Stop infrastructure:

```bash
docker-compose down
```

## Useful Checks

```bash
npm run typecheck --workspaces
npm run build --workspaces
npm run test --workspaces
docker-compose config
```

Integration checks require Docker services to be running:

```bash
npm run e2e:register-document
npm run e2e:ingestion-pipeline
```

Database playground:

```bash
npm run db:exercise
```

## PDF Ingestion And Query Inspection

Ingestion and query are separate workflows. This mirrors the real platform boundary:

- ingestion mutates object storage and PostgreSQL derived state
- query reads already-indexed chunks and constructs retrieval/context output
- repeated queries do not create duplicate documents

Start Docker services and apply migrations first:

```bash
docker-compose up -d
npm run db:migrate
```

Ingest one PDF:

```bash
npm run ingest:pdf --workspace=@platform/ingestion-worker -- \
  "$(pwd)/DockerInternals.pdf" > ingest_output.json
```

`ingest_output.json` contains the IDs and ingestion metrics:

```json
{
  "status": "ok",
  "document": {
    "documentId": "...",
    "documentVersionId": "...",
    "bucket": "documents",
    "objectKey": "ingest/ingest-DockerInternals-....pdf"
  },
  "metrics": {
    "pageCount": 32,
    "chunkCount": 29,
    "embeddingCount": 29,
    "embeddingDimensions": 8
  }
}
```

Use `document.documentVersionId` to query only this ingested PDF:

```bash
npm run query:rag --workspace=@platform/ingestion-worker -- \
  "Explain docker shim" \
  --document-version-id "<documentVersionId from ingest_output.json>" > prompt_output.json
```

`prompt_output.json` contains:

- query embedding vector and vector norm
- retrieved chunks with chunk IDs, chunk indexes, page ranges, scores, and previews
- context blocks with citation IDs and token estimates
- retrieval/context metrics

Query the whole authorized local corpus by omitting the document-version filter:

```bash
npm run query:rag --workspace=@platform/ingestion-worker -- \
  "Explain docker shim" > prompt_output.json
```

If PostgreSQL is running on a non-default local port, include `DATABASE_URL` on either command.

Ingest:

```bash
DATABASE_URL=postgres://rag_user:local_password@localhost:55432/rag_platform \
npm run ingest:pdf --workspace=@platform/ingestion-worker -- \
  "$(pwd)/DockerInternals.pdf" > ingest_output.json
```

Query:

```bash
DATABASE_URL=postgres://rag_user:local_password@localhost:55432/rag_platform \
npm run query:rag --workspace=@platform/ingestion-worker -- \
  "Explain docker shim" \
  --document-version-id "<documentVersionId>" > prompt_output.json
```

Use `>` to overwrite result files. Avoid `>>` unless you intentionally want to append multiple JSON outputs into one file.

The older `inspect:pdf` command is still available as a single-command smoke test, but it ingests and queries in one run. It is not the recommended way to inspect a stable corpus because repeated runs create multiple indexed copies unless cleanup is enabled.

Cleanup options:

```bash
docker-compose down -v
```

`down -v` deletes the local PostgreSQL and SeaweedFS volumes.

For targeted cleanup of local DockerInternals test documents:

```bash
psql postgres://rag_user:local_password@localhost:5432/rag_platform \
  -c "DELETE FROM documents WHERE logical_name LIKE 'ingest-DockerInternals-%' OR logical_name LIKE 'inspect-DockerInternals-%';"
```

The benchmark below used separate ingestion and query commands against a real local PDF:

```bash
DATABASE_URL=postgres://rag_user:local_password@localhost:55432/rag_platform \
npm run ingest:pdf --workspace=@platform/ingestion-worker -- \
"/mnt/c/users/jhak7/desktop/projects/dev/enterprise_rag_platform/DockerInternals.pdf" \
> ingest_output.json

DATABASE_URL=postgres://rag_user:local_password@localhost:55432/rag_platform \
npm run query:rag --workspace=@platform/ingestion-worker -- \
"Docker internals containers namespaces cgroups images" \
--document-version-id "<documentVersionId from ingest_output.json>" \
> prompt_output.json
```

This uses deterministic simulated embeddings, so retrieval scores measure pipeline mechanics rather than real semantic quality.

Measured result:

| Metric | Value |
| --- | ---: |
| PDF bytes | 156,979 |
| Parsed pages | 32 |
| Extracted characters | 28,879 |
| Chunks created | 29 |
| Chunk characters, min / max / avg | 941 / 1,200 / 1,190.79 |
| Estimated chunk tokens, min / max / avg | 153 / 208 / 184.21 |
| Embeddings stored | 29 |
| Embedding dimensions | 8 |
| Query vector norm | 1.3062 |
| Retrieved chunks | 5 |
| Retrieval scores, min / max / avg | 0.4356 / 0.6059 / 0.53 |
| Context budget tokens | 1,200 |
| Context used tokens | 950 |
| Context blocks | 5 |
| Omitted retrieved candidates | 0 |

Top retrieved chunk indexes for the benchmark query:

| Rank | Chunk index | Page range | Score | What the chunk covers |
| ---: | ---: | --- | ---: | --- |
| 1 | 17 | 19-20 | 0.6059 | Dockerfile/runtime issues, root user, broad `COPY`, mutable tags |
| 2 | 8 | 9-11 | 0.5887 | PID 1, exec form, images and layers |
| 3 | 12 | 14-15 | 0.5448 | Dockerfile cache behavior and `COPY` invalidation |
| 4 | 0 | 1-2 | 0.4660 | Container definition, namespaces, cgroups, Docker components |
| 5 | 16 | 18-19 | 0.4356 | BuildKit mounts, cache mounts, secrets, diagnostics |

## Important Environment Variables

Defaults are local-development values validated by `@platform/config`.

- `DATABASE_URL`
- `OBJECT_STORE_ENDPOINT`
- `OBJECT_STORE_REGION`
- `OBJECT_STORE_ACCESS_KEY_ID`
- `OBJECT_STORE_SECRET_ACCESS_KEY`
- `OBJECT_STORE_HEALTH_BUCKET`
- `OBJECT_STORE_FORCE_PATH_STYLE`
- `REGISTRY_API_KEY`
- `REGISTRY_TENANT_ID`
- `REGISTRY_ACTOR_ID`
- `INGESTION_POLL_INTERVAL_MS`
- `READINESS_TIMEOUT_MS`
- `SHUTDOWN_TIMEOUT_MS`
- `GENERATION_PROVIDER`: `deterministic` or `grok`
- `GROK_API_KEY`
- `GROK_BASE_URL`
- `GROK_MODEL`
- `GROK_RETRY_MAX_ATTEMPTS`
- `GROK_RETRY_BASE_DELAY_MS`
- `GROK_RETRY_MAX_DELAY_MS`

Do not commit `.env`.

## Cleanup Notes

Generated `dist/` folders are ignored and rebuildable:

```bash
npm run build --workspaces
```

`node_modules/` and workspace `node_modules/` folders are dependency state. They are ignored but should not be removed during normal cleanup unless you intend to reinstall dependencies.

## Current Limits

- Authentication is a development API-key authenticator.
- ACL support is a baseline subject-to-document grant model, not a full production authorization system.
- Embeddings are deterministic simulated vectors, not semantic model embeddings.
- Reranking is deterministic query-term coverage, not a cross-encoder.
- Reconciliation comparison exists, but the full reconciliation worker mutation loop is still the next implementation step.
- Grok generation is optional and non-streaming; token-by-token provider streaming is not implemented yet.
- Prompt and generation packages validate context/citation contracts before and after the optional provider call.
