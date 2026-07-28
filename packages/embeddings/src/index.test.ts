import { describe, expect, test, vi } from "vitest";
import {
  DeterministicEmbeddingModel,
  InvalidEmbeddingOutputError,
  PermanentEmbeddingProviderError,
  ProviderEmbeddingModel,
  RetryableEmbeddingProviderError,
  classifyEmbeddingError,
  validateEmbeddingVectors,
  vectorToPgLiteral,
} from "./index.js";

describe("DeterministicEmbeddingModel", () => {
  test("returns stable vectors with the configured dimensionality", async () => {
    const model = new DeterministicEmbeddingModel({
      dimensions: 4,
    });

    const first = await model.embed({
      items: [{ id: "chunk-1", text: "hello world" }],
    });
    const second = await model.embed({
      items: [{ id: "chunk-1", text: "hello world" }],
    });

    expect(first).toStrictEqual(second);
    expect(first[0]?.vector).toHaveLength(4);
    expect(first[0]?.id).toBe("chunk-1");
  });

  test("serializes vectors for pgvector parameters", () => {
    expect(vectorToPgLiteral([0.1, -0.2, 0])).toBe("[0.1,-0.2,0]");
  });
});

describe("validateEmbeddingVectors", () => {
  test("accepts provider vectors that match input ids and dimensions", () => {
    expect(
      validateEmbeddingVectors({
        expectedItems: [{ id: "chunk-1", text: "hello world" }],
        dimensions: 3,
        output: [{ id: "chunk-1", vector: [0.1, 0.2, 0.3] }],
      })
    ).toStrictEqual([{ id: "chunk-1", vector: [0.1, 0.2, 0.3] }]);
  });

  test("rejects wrong vector dimensions", () => {
    expect(() =>
      validateEmbeddingVectors({
        expectedItems: [{ id: "chunk-1", text: "hello world" }],
        dimensions: 3,
        output: [{ id: "chunk-1", vector: [0.1, 0.2] }],
      })
    ).toThrow(InvalidEmbeddingOutputError);
  });

  test("rejects unexpected ids", () => {
    expect(() =>
      validateEmbeddingVectors({
        expectedItems: [{ id: "chunk-1", text: "hello world" }],
        dimensions: 2,
        output: [{ id: "other", vector: [0.1, 0.2] }],
      })
    ).toThrow(InvalidEmbeddingOutputError);
  });
});

describe("ProviderEmbeddingModel", () => {
  test("passes embedding items to an injected provider client", async () => {
    const model = new ProviderEmbeddingModel({
      modelName: "real-embedding-model",
      dimensions: 3,
      client: {
        providerName: "example-provider",
        async embed(input) {
          expect(input).toStrictEqual({
            modelName: "real-embedding-model",
            dimensions: 3,
            items: [{ id: "chunk-1", text: "hello world" }],
          });

          return [{ id: "chunk-1", vector: [0.1, 0.2, 0.3] }];
        },
      },
    });

    await expect(
      model.embed({
        items: [{ id: "chunk-1", text: "hello world" }],
      })
    ).resolves.toStrictEqual([{ id: "chunk-1", vector: [0.1, 0.2, 0.3] }]);
    expect(model.providerName).toBe("example-provider");
  });

  test("retries retryable provider failures before returning vectors", async () => {
    const sleep = vi.fn(async () => undefined);
    let attempts = 0;
    const model = new ProviderEmbeddingModel({
      modelName: "real-embedding-model",
      dimensions: 2,
      client: {
        providerName: "example-provider",
        async embed() {
          attempts += 1;

          if (attempts === 1) {
            throw new RetryableEmbeddingProviderError("Rate limited");
          }

          return [{ id: "chunk-1", vector: [0.1, 0.2] }];
        },
      },
      retryPolicy: {
        maxAttempts: 2,
        baseDelayMs: 10,
        maxDelayMs: 100,
        sleep,
      },
    });

    await expect(
      model.embed({
        items: [{ id: "chunk-1", text: "hello world" }],
      })
    ).resolves.toStrictEqual([{ id: "chunk-1", vector: [0.1, 0.2] }]);

    expect(attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(10);
  });

  test("does not retry permanent provider failures", async () => {
    const sleep = vi.fn(async () => undefined);
    let attempts = 0;
    const permanentError = new PermanentEmbeddingProviderError("Bad request");
    const model = new ProviderEmbeddingModel({
      modelName: "real-embedding-model",
      dimensions: 2,
      client: {
        providerName: "example-provider",
        async embed() {
          attempts += 1;
          throw permanentError;
        },
      },
      retryPolicy: {
        maxAttempts: 3,
        baseDelayMs: 10,
        maxDelayMs: 100,
        sleep,
      },
    });

    await expect(
      model.embed({
        items: [{ id: "chunk-1", text: "hello world" }],
      })
    ).rejects.toBe(permanentError);
    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test("classifies exhausted retry attempts as retryable provider failure", async () => {
    const sleep = vi.fn(async () => undefined);
    const model = new ProviderEmbeddingModel({
      modelName: "real-embedding-model",
      dimensions: 2,
      client: {
        providerName: "example-provider",
        async embed() {
          throw new RetryableEmbeddingProviderError("Rate limited");
        },
      },
      retryPolicy: {
        maxAttempts: 2,
        baseDelayMs: 10,
        maxDelayMs: 100,
        sleep,
      },
    });

    try {
      await model.embed({
        items: [{ id: "chunk-1", text: "hello world" }],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(RetryableEmbeddingProviderError);
      expect(classifyEmbeddingError(error)).toBe("retryable");
    }

    expect(sleep).toHaveBeenCalledTimes(1);
  });
});
