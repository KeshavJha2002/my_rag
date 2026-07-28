# Job Queue Failure Modes

## Worker Crash After Claim

The job remains `running` with `locked_by` and `locked_at` set.

Recovery path: stale lease recovery moves expired running jobs back to `pending` or to `dead_lettered` if attempts are exhausted.

## Handler Failure

The worker catches handler errors and calls the failure transition.

Current behavior:

- records `last_error_code`
- records `last_error_message`
- clears `locked_by` and `locked_at`
- schedules retry with backoff
- moves to `dead_lettered` once attempts reach the configured maximum

## Concurrent Workers

Multiple workers can claim jobs concurrently because selection uses `FOR UPDATE SKIP LOCKED`.

Expected behavior: locked rows are skipped instead of blocking other workers.

## Lost Completion

Completion requires `id`, `status = 'running'`, and matching `locked_by`.

If another worker or recovery path changed the row, completion returns no row and should be treated as a lost lease in a later worker hardening phase.

## Continuous Worker Shutdown

`runUntilStopped` checks a stop predicate between `runOnce` calls.

Expected behavior:

- shutdown does not interrupt a handler in the middle of external work
- shutdown stops the next claim after the current `runOnce` completes
- idle polling sleeps for the configured interval
- completed and failed jobs immediately allow another claim attempt

Remaining risk: a long-running handler can delay graceful shutdown until the force-exit deadline.

## Secret Leakage

`last_error_message` can accidentally persist secrets if raw exception messages are stored.

Current mitigation: none beyond keeping handlers simple. Future work should classify errors and sanitize messages.
