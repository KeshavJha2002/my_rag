# Retry Failure Modes

## Ownership

Retry primitives decide whether and when to re-run an async operation. They do not decide whether the operation is idempotent, whether an error is provider-specific, or whether retrying is safe for a workflow.

## Important Boundaries

- Callers provide the failure classifier.
- Callers provide operation-specific idempotency guarantees.
- Callers can inject `sleep` so tests do not wait in real time.
- Retry code must not be used to hide invalid inputs or permanent bugs.

## Expected Failures

- Permanent failure: stop immediately and throw `PermanentRetryError`.
- Retryable failures past the attempt limit: throw `RetryAttemptsExhaustedError`.
- Bad configuration: invalid attempts or delay values throw before retrying.
- Bad classifier: transient errors may stop too early, or permanent errors may be retried.

## Security Notes

- Retried operations must be idempotent.
- External model and object-store calls must not run while a database transaction is open.
- Error messages stored or logged after retries must not contain credentials, authorization headers, or sensitive prompts.
