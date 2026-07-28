# Streaming Failure Modes

## Ownership

Streaming owns the wire envelope for incremental HTTP responses. It does not own retrieval, generation, authorization, or retry policy.

## Important Boundaries

- Event names are protocol identifiers and cannot contain newlines.
- Event payloads are JSON-encoded.
- Authentication and request validation happen before opening the stream.
- Once headers are written, the route cannot switch to a JSON error response.

## Expected Failures

- Invalid event name: encoder throws before writing a malformed frame.
- Query stage failure after headers: the route emits `event: error`.
- Client disconnect: explicit cancellation handling is not implemented yet.
- Large payloads: current events can include chunks, context, prompts, and answer data.

## Security Notes

- Streamed data is sensitive whenever retrieved document text is sensitive.
- Prompts should not be streamed in a production response without a redaction and observability decision.
- SSE is a response protocol, not an authorization mechanism.
