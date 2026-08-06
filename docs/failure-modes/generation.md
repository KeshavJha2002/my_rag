# Generation Failure Modes

## Ownership

Generation consumes a constructed prompt and returns structured output. It does not own retrieval, authorization, prompt construction, or persisted documents.

## Important Boundaries

- Generated output is treated as untrusted until validated.
- Citation IDs must match selected context blocks.
- The default wired model is deterministic and local.
- Grok provider behavior is behind an injected provider client boundary.
- Prompt text is input to generation, but citation validation still checks the original constructed context.

## Expected Failures

- Malformed output: structured validation fails.
- Unknown citation ID: citation validation fails.
- Empty context: deterministic fallback answer returns no citations.
- Retryable provider failure: can be retried by `ProviderGenerationModel` when retry policy is configured.
- Grok HTTP `429` and `5xx`: retryable provider failures.
- Grok HTTP `4xx` other than `429`: permanent provider failures.
- Unexpected provider client failure: currently wraps as permanent provider failure.
- Malformed provider output: fails structured validation as invalid output.
- Non-JSON structured content from Grok: invalid generation output.

## Security Notes

- Model output cannot grant access to documents.
- Citation IDs are request-local references.
- Provider prompts contain sensitive retrieved text and must be logged carefully or not at all.
- Provider API keys must not appear in thrown errors or structured logs.
- Strict JSON-schema output reduces parser ambiguity but does not make the generated answer trusted.
