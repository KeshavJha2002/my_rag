export type RetryDecision = "retryable" | "permanent";

export interface RetryFailureContext {
  readonly error: unknown;
  readonly attempt: number;
}

export type RetryClassifier = (context: RetryFailureContext) => RetryDecision;

export type Sleep = (delayMs: number) => Promise<void>;

export type Jitter = (context: {
  readonly attempt: number;
  readonly delayMs: number;
}) => number;

export interface BackoffOptions {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly jitter?: Jitter;
}

export interface RetryOptions extends BackoffOptions {
  readonly maxAttempts: number;
  readonly classifyError: RetryClassifier;
  readonly sleep?: Sleep;
}

export class PermanentRetryError extends Error {
  public readonly cause: unknown;
  public readonly attempt: number;

  public constructor(error: unknown, attempt: number) {
    super("Operation failed with a permanent error");
    this.name = "PermanentRetryError";
    this.cause = error;
    this.attempt = attempt;
  }
}

export class RetryAttemptsExhaustedError extends Error {
  public readonly cause: unknown;
  public readonly attempts: number;

  public constructor(error: unknown, attempts: number) {
    super("Operation failed after exhausting retry attempts");
    this.name = "RetryAttemptsExhaustedError";
    this.cause = error;
    this.attempts = attempts;
  }
}

export function calculateExponentialBackoffMs(
  attempt: number,
  options: BackoffOptions,
): number {
  assertPositiveInteger("attempt", attempt);
  assertNonNegativeInteger("baseDelayMs", options.baseDelayMs);
  assertNonNegativeInteger("maxDelayMs", options.maxDelayMs);

  if (options.baseDelayMs > options.maxDelayMs) {
    throw new Error("baseDelayMs must be less than or equal to maxDelayMs");
  }

  const multiplier = 2 ** (attempt - 1);
  const cappedDelayMs = Math.min(options.baseDelayMs * multiplier, options.maxDelayMs);

  if (options.jitter === undefined) {
    return cappedDelayMs;
  }

  const jitteredDelayMs = options.jitter({ attempt, delayMs: cappedDelayMs });
  assertNonNegativeInteger("jitteredDelayMs", jitteredDelayMs);
  return Math.min(jitteredDelayMs, options.maxDelayMs);
}

export async function retry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  assertPositiveInteger("maxAttempts", options.maxAttempts);

  const sleep = options.sleep ?? defaultSleep;

  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      const decision = options.classifyError({ error, attempt });

      if (decision === "permanent") {
        throw new PermanentRetryError(error, attempt);
      }

      if (attempt === options.maxAttempts) {
        throw new RetryAttemptsExhaustedError(error, attempt);
      }

      const delayMs = calculateExponentialBackoffMs(attempt, options);
      await sleep(delayMs);
    }
  }

  throw new Error("unreachable retry state");
}

function defaultSleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
}
