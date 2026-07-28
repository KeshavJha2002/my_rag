# Embedding Failure Modes

## Ownership

Chunks are the source for embedding generation. Embedding records are derived data and can be rebuilt from `chunks`.

## Important Boundaries

- The handler loads chunks before calling the embedding model.
- Embedding generation happens outside a database transaction.
- The handler deletes old vectors, inserts replacement vectors, and updates document-version status in one transaction.
- Provider-backed embedding output is validated before the handler sees vectors.
- Provider retry policy belongs to `ProviderEmbeddingModel`, not the database transaction.

## Expected Failures

- No chunks: the `embed_chunks` job fails.
- Missing model result for a chunk: the job fails before partial success is committed.
- Wrong vector dimensionality: the job fails before inserting the invalid vector.
- PostgreSQL vector cast failure: the transaction rolls back.
- Provider timeout or rate limit: can be classified as retryable and retried before the job fails.
- Exhausted provider retry attempts: surface as retryable provider failure to the caller.
- Permanent provider failure: is not retried by the provider model.

## Idempotency

Retries are safe because records are replaced for one document version and embedding model. `UNIQUE (chunk_id, embedding_model)` prevents duplicate vectors for the same model.

## Remaining Risks

- Current vectors are deterministic fake vectors, not semantic embeddings.
- The schema currently fixes dimensions to 8 for the baseline.
- No real embedding SDK adapter or batching policy exists yet.
