# Query API Failure Modes

## Ownership

The query API coordinates authentication, query embedding, retrieval, context construction, prompt construction, deterministic generation, and the stage-level streaming response. It does not own embeddings, chunks, prompts, generated-answer validation, SSE encoding, or document metadata.

## Important Boundaries

- Tenant scope comes from authentication.
- Query text is embedded inside trusted server code.
- Retrieval filters are applied inside SQL by `exactVectorSearch`.
- Prompt construction happens only after authorized retrieval and context construction.
- Generated output is validated before the route returns an answer.
- Streaming requests authenticate and validate before stream headers are written.
- After stream headers are written, errors must be sent as events instead of HTTP status changes.

## Expected Failures

- Missing dependencies: `503`.
- Invalid body: `400`.
- Missing or invalid credentials: `401`.
- Invalid generated citations: `502 invalid_model_output`.
- Embedding, retrieval, prompt construction, or unexpected generation failure: `500`.
- Streaming post-header failure: `event: error` with a generic `query_failed` payload.

## Security Notes

- Do not accept tenant ID from request bodies.
- Do not accept client-submitted query vectors for ordinary clients.
- Returned chunks, context blocks, prompts, and answers can contain sensitive document text and need the same authorization treatment as source documents.
- Streamed events expose the same sensitive data as the non-streaming response.
