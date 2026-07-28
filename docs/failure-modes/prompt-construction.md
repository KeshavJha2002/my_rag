# Prompt Construction Failure Modes

## Ownership

Prompt construction converts query text and constructed context into model-facing messages and citation requirements. It does not own retrieval, authorization, model execution, or answer validation.

## Important Boundaries

- Prompt construction is deterministic.
- Prompt construction does not call an LLM.
- Prompt context blocks are copied from already-authorized constructed context.
- Required citation IDs are request-local references.

## Expected Failures

- Empty query: prompt construction throws.
- Oversized prompt: future provider calls may reject the request until tokenizer-aware budgeting is added.
- Prompt injection in retrieved text: instructions can be weakened by malicious document content and must be mitigated by stronger prompt boundaries plus output validation.

## Security Notes

- Prompts contain sensitive retrieved document text.
- Do not log prompts by default in production.
- Prompt instructions are not authorization checks.
