import { describe, expect, it } from "vitest";

import {
  PermanentRetryError,
  RetryAttemptsExhaustedError,
  calculateExponentialBackoffMs,
  retry,
} from "./index.js";

describe("calculateExponentialBackoffMs", () => {
  it("doubles delay until the cap is reached", () => {
    const options = { baseDelayMs: 100, maxDelayMs: 500 };

    expect(calculateExponentialBackoffMs(1, options)).toBe(100);
    expect(calculateExponentialBackoffMs(2, options)).toBe(200);
    expect(calculateExponentialBackoffMs(3, options)).toBe(400);
    expect(calculateExponentialBackoffMs(4, options)).toBe(500);
  });

  it("applies deterministic jitter and still respects the cap", () => {
    const delayMs = calculateExponentialBackoffMs(2, {
      baseDelayMs: 100,
      maxDelayMs: 225,
      jitter: ({ delayMs }) => delayMs + 50,
    });

    expect(delayMs).toBe(225);
  });
});

describe("retry", () => {
  it("retries retryable failures until the operation succeeds", async () => {
    const sleeps: number[] = [];
    let calls = 0;

    const result = await retry(
      async () => {
        calls += 1;

        if (calls < 3) {
          throw new Error("transient");
        }

        return "ok";
      },
      {
        maxAttempts: 4,
        baseDelayMs: 10,
        maxDelayMs: 100,
        classifyError: () => "retryable",
        sleep: async (delayMs) => {
          sleeps.push(delayMs);
        },
      },
    );

    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([10, 20]);
  });

  it("stops immediately when classification returns permanent", async () => {
    let calls = 0;
    const sleeps: number[] = [];

    await expect(
      retry(
        async () => {
          calls += 1;
          throw new Error("bad request");
        },
        {
          maxAttempts: 4,
          baseDelayMs: 10,
          maxDelayMs: 100,
          classifyError: () => "permanent",
          sleep: async (delayMs) => {
            sleeps.push(delayMs);
          },
        },
      ),
    ).rejects.toBeInstanceOf(PermanentRetryError);

    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it("throws after max retryable attempts are exhausted", async () => {
    let calls = 0;
    const sleeps: number[] = [];

    await expect(
      retry(
        async () => {
          calls += 1;
          throw new Error("still unavailable");
        },
        {
          maxAttempts: 3,
          baseDelayMs: 5,
          maxDelayMs: 100,
          classifyError: () => "retryable",
          sleep: async (delayMs) => {
            sleeps.push(delayMs);
          },
        },
      ),
    ).rejects.toBeInstanceOf(RetryAttemptsExhaustedError);

    expect(calls).toBe(3);
    expect(sleeps).toEqual([5, 10]);
  });
});
