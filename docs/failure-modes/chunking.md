# Chunking Failure Modes

## Ownership

Parsed pages are the input derived data. Chunks are another derived representation and can be rebuilt from `parsed_pages`.

## Important Boundaries

- The chunker is deterministic for a fixed ordered page list and configuration.
- The handler loads parsed pages outside the write transaction.
- The handler deletes old chunks, inserts replacement chunks, updates the document version, and creates the next job in one transaction.

## Expected Failures

- No parsed pages: the `chunk_document` job fails and follows queue retry policy.
- Invalid chunker config: construction fails before jobs are processed.
- Crash before persistence: no chunk rows are written.
- Crash during persistence: PostgreSQL rolls back the transaction.

## Idempotency

Retries are safe because the handler replaces all chunks for one document version inside a single transaction. `UNIQUE (document_version_id, chunk_index)` prevents duplicate chunk indexes.

## Remaining Risks

- Current chunking uses character counts, not tokenizer-aware counts.
- Current chunking does not preserve bounding boxes or semantic section headings.
- Chunk size and overlap are hard-coded in the worker composition root.
