# Enterprise RAG Platform

This repository is a TypeScript/npm-workspaces monorepo for building the pre-LLM layers of an enterprise document intelligence and RAG platform from first principles.

The goal is not to call a real LLM yet. The goal is to simulate and test the layers that exist before generation:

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
- `@platform/generation`: deterministic structured answer and citation validation boundary.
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

`POST /v1/query` currently simulates the pre-LLM RAG path:

1. Authenticate with development API key.
2. Derive tenant and actor from auth context.
3. Embed query text with deterministic local embeddings.
4. Run ACL-filtered vector retrieval.
5. Optionally run keyword retrieval.
6. Optionally merge vector and keyword results.
7. Optionally rerank results.
8. Construct token-budgeted context.
9. Build a prompt-shaped artifact.
10. Return a deterministic structured answer with validated citations.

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

## PDF Inspection Benchmark

To inspect your own PDF and save the result:

```bash
npm run inspect:pdf --workspace=@platform/ingestion-worker -- \
  "$(pwd)/DockerInternals.pdf" \
  "Explain docker shim" >> prompt_output.json
```

If PostgreSQL is running on the alternate local port used in the benchmark setup, include `DATABASE_URL`:

```bash
DATABASE_URL=postgres://rag_user:local_password@localhost:55432/rag_platform \
npm run inspect:pdf --workspace=@platform/ingestion-worker -- \
  "$(pwd)/DockerInternals.pdf" \
  "Explain docker shim" >> prompt_output.json
```

`>> prompt_output.json` appends the inspection JSON to the file. Use `> prompt_output.json` if you want to overwrite it instead.

The command below was run against a real local PDF:

```bash
DATABASE_URL=postgres://rag_user:local_password@localhost:55432/rag_platform \
npm run inspect:pdf --workspace=@platform/ingestion-worker -- \
"/mnt/c/users/jhak7/desktop/projects/dev/enterprise_rag_platform/Day 1 — Docker Internals.pdf" \
"Docker internals containers namespaces cgroups images"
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

The ingested object from this benchmark was kept for API queries:

```txt
bucket: documents
objectKey: inspect/inspect-Day-1-Docker-Internals-1785257581336.pdf
documentId: f539bae1-9a3b-47ad-b449-d42763b379b5
documentVersionId: dae8a518-cea2-487b-9fc8-ac5cf3a9b475
```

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
- Prompt/generation packages exist only to validate context/citation contracts; this project is currently focused on the pre-LLM RAG layer.
