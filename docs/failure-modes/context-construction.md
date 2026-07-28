# Context Construction Failure Modes

## Ownership

Context construction reads retrieved chunks and produces request-local context blocks. It does not own persisted data.

## Important Boundaries

- Retrieval authorization must already have happened.
- Context construction does not call an LLM.
- Citation IDs are assigned to selected blocks for the current request only.

## Expected Failures

- Invalid token budget: construction throws.
- Budget too small: no blocks may be selected.
- Approximate token estimate: real model token count may differ.

## Security Notes

- Context blocks contain sensitive document text.
- Do not use citation IDs as authorization checks.
- Never construct context from unfiltered cross-tenant candidates.
