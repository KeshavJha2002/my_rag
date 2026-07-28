# Retrieval Failure Modes

## Ownership

Retrieval reads derived embeddings and chunks. It does not own document metadata or vectors.

## Important Boundaries

- Tenant and metadata filters must be applied inside SQL.
- Exact search ranks only authorized candidate rows.
- The current retriever accepts query vectors directly inside trusted application code.

## Expected Failures

- Empty query vector: rejected before SQL.
- Wrong vector dimensionality: pgvector query fails.
- Missing embeddings for the selected model: no rows returned.
- Unindexed document versions: excluded from results.
- Large embedding tables: exact scan becomes slow.

## Security Notes

- Never retrieve global top-k and filter by tenant afterward.
- Direct client-submitted query vectors should require model compatibility checks and trusted-client authorization.
- Returned text is sensitive derived document content.
