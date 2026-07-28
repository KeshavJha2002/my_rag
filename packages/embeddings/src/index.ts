import { createHash } from "node:crypto";
import {
  PermanentRetryError,
  RetryAttemptsExhaustedError,
  retry,
  type Jitter,
  type Sleep,
} from "@platform/retries";

export type EmbeddingInput = {
  id: string;
  text: string;
};

export type EmbeddingVector = {
  id: string;
  vector: number[];
};

export type EmbeddingModel = {
  modelName: string;
  dimensions: number;
  embed(input: { items: EmbeddingInput[] }): Promise<EmbeddingVector[]>;
};

export type EmbeddingFailureKind = "retryable" | "invalid_output" | "permanent";

type EmbeddingErrorOptions = {
  cause?: unknown;
};

export class EmbeddingError extends Error {
  readonly failureKind: EmbeddingFailureKind;
  readonly retryable: boolean;

  constructor(message: string, input: { failureKind: EmbeddingFailureKind; retryable: boolean; cause?: unknown }) {
    super(message);
    if (input.cause !== undefined) {
      this.cause = input.cause;
    }
    this.name = new.target.name;
    this.failureKind = input.failureKind;
    this.retryable = input.retryable;
  }
}

export class RetryableEmbeddingProviderError extends EmbeddingError {
  constructor(message: string, options: EmbeddingErrorOptions = {}) {
    super(message, {
      failureKind: "retryable",
      retryable: true,
      ...options,
    });
  }
}

export class PermanentEmbeddingProviderError extends EmbeddingError {
  constructor(message: string, options: EmbeddingErrorOptions = {}) {
    super(message, {
      failureKind: "permanent",
      retryable: false,
      ...options,
    });
  }
}

export class InvalidEmbeddingOutputError extends EmbeddingError {
  constructor(message: string, options: EmbeddingErrorOptions = {}) {
    super(message, {
      failureKind: "invalid_output",
      retryable: false,
      ...options,
    });
  }
}

export function classifyEmbeddingError(error: unknown): EmbeddingFailureKind | undefined {
  if (error instanceof EmbeddingError) {
    return error.failureKind;
  }

  return undefined;
}

export type EmbeddingProviderInput = {
  modelName: string;
  dimensions: number;
  items: EmbeddingInput[];
};

export type EmbeddingProviderClient = {
  providerName: string;
  embed(input: EmbeddingProviderInput): Promise<unknown>;
};

export type EmbeddingRetryPolicy = {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  sleep?: Sleep;
  jitter?: Jitter;
};

function byteAt(bytes: Uint8Array, index: number): number {
  return bytes[index] ?? 0;
}

export class DeterministicEmbeddingModel implements EmbeddingModel {
  readonly modelName: string;
  readonly dimensions: number;

  constructor(input: { modelName?: string; dimensions: number }) {
    if (input.dimensions < 1) {
      throw new Error("dimensions must be at least 1");
    }

    this.modelName = input.modelName ?? `deterministic-hash-embedding:${input.dimensions}`;
    this.dimensions = input.dimensions;
  }

  async embed(input: { items: EmbeddingInput[] }): Promise<EmbeddingVector[]> {
    return input.items.map((item) => {
      const digest = createHash("sha256").update(item.text).digest();
      const vector: number[] = [];

      for (let index = 0; index < this.dimensions; index += 1) {
        const positive = byteAt(digest, index % digest.byteLength);
        const negative = byteAt(digest, (index + this.dimensions) % digest.byteLength);
        vector.push(Number(((positive - negative) / 255).toFixed(6)));
      }

      return {
        id: item.id,
        vector,
      };
    });
  }
}

export class ProviderEmbeddingModel implements EmbeddingModel {
  readonly modelName: string;
  readonly dimensions: number;
  readonly providerName: string;
  private readonly client: EmbeddingProviderClient;
  private readonly retryPolicy: EmbeddingRetryPolicy | undefined;

  constructor(input: {
    modelName: string;
    dimensions: number;
    client: EmbeddingProviderClient;
    retryPolicy?: EmbeddingRetryPolicy;
  }) {
    if (input.dimensions < 1) {
      throw new Error("dimensions must be at least 1");
    }

    this.modelName = input.modelName;
    this.dimensions = input.dimensions;
    this.providerName = input.client.providerName;
    this.client = input.client;
    this.retryPolicy = input.retryPolicy;
  }

  async embed(input: { items: EmbeddingInput[] }): Promise<EmbeddingVector[]> {
    const providerInput = {
      modelName: this.modelName,
      dimensions: this.dimensions,
      items: input.items,
    };

    if (this.retryPolicy === undefined) {
      return this.callClient(providerInput);
    }

    try {
      return await retry(() => this.callClient(providerInput), {
        ...this.retryPolicy,
        classifyError: ({ error }) => {
          return classifyEmbeddingError(error) === "retryable" ? "retryable" : "permanent";
        },
      });
    } catch (error) {
      if (error instanceof PermanentRetryError && error.cause instanceof EmbeddingError) {
        throw error.cause;
      }

      if (error instanceof RetryAttemptsExhaustedError) {
        throw new RetryableEmbeddingProviderError("Embedding provider retry attempts exhausted", {
          cause: error,
        });
      }

      throw new PermanentEmbeddingProviderError("Embedding provider call failed", {
        cause: error,
      });
    }
  }

  private async callClient(input: EmbeddingProviderInput): Promise<EmbeddingVector[]> {
    try {
      return validateEmbeddingVectors({
        output: await this.client.embed(input),
        expectedItems: input.items,
        dimensions: this.dimensions,
      });
    } catch (error) {
      if (error instanceof EmbeddingError) {
        throw error;
      }

      throw new PermanentEmbeddingProviderError("Embedding provider call failed", {
        cause: error,
      });
    }
  }
}

export function validateEmbeddingVectors(input: {
  output: unknown;
  expectedItems: readonly EmbeddingInput[];
  dimensions: number;
}): EmbeddingVector[] {
  if (!Array.isArray(input.output)) {
    throw new InvalidEmbeddingOutputError("Embedding provider output must be an array");
  }

  if (input.output.length !== input.expectedItems.length) {
    throw new InvalidEmbeddingOutputError("Embedding provider output length must match input item length");
  }

  const expectedIds = new Set(input.expectedItems.map((item) => item.id));

  return input.output.map((item) => {
    if (typeof item !== "object" || item === null) {
      throw new InvalidEmbeddingOutputError("Embedding provider output item must be an object");
    }

    const candidate = item as { id?: unknown; vector?: unknown };

    if (typeof candidate.id !== "string" || !expectedIds.has(candidate.id)) {
      throw new InvalidEmbeddingOutputError("Embedding provider output item has an unexpected id");
    }

    if (!Array.isArray(candidate.vector) || candidate.vector.length !== input.dimensions) {
      throw new InvalidEmbeddingOutputError("Embedding provider output vector has the wrong dimensionality");
    }

    const vector = candidate.vector.map((value) => {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new InvalidEmbeddingOutputError("Embedding provider output vector must contain finite numbers");
      }

      return value;
    });

    return {
      id: candidate.id,
      vector,
    };
  });
}

export function vectorToPgLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
