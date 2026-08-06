import { describe, expect, test, vi } from "vitest";
import {
  CitationValidationError,
  DeterministicGenerationModel,
  GrokChatCompletionsClient,
  InvalidGenerationOutputError,
  PermanentGenerationProviderError,
  ProviderGenerationModel,
  RetryableGenerationProviderError,
  classifyGenerationError,
  type FetchLike,
  generateValidatedAnswer,
  type StructuredGenerationProviderInput,
  validateGeneratedAnswer,
} from "./index.js";
import type { ConstructedContext } from "@platform/context";
import { buildGenerationPrompt } from "@platform/prompt";

const context: ConstructedContext = {
  tokenBudget: 100,
  usedTokens: 6,
  omittedCandidateCount: 0,
  blocks: [
    {
      documentId: "document-id",
      documentVersionId: "document-version-id",
      chunkId: "chunk-id",
      chunkIndex: 0,
      startPage: 1,
      endPage: 1,
      text: "retrieved chunk",
      score: 0.9,
      citationId: "C1",
      estimatedTokens: 6,
    },
  ],
};

describe("validateGeneratedAnswer", () => {
  test("accepts structured answers that cite known context blocks", () => {
    expect(
      validateGeneratedAnswer({
        context,
        output: {
          answer: "The answer is in the retrieved chunk.",
          citations: [{ citationId: "C1" }],
        },
      })
    ).toStrictEqual({
      answer: "The answer is in the retrieved chunk.",
      citations: [{ citationId: "C1" }],
    });
  });

  test("rejects citations that are not present in context", () => {
    expect(() =>
      validateGeneratedAnswer({
        context,
        output: {
          answer: "Unsupported answer.",
          citations: [{ citationId: "C9" }],
        },
      })
    ).toThrow(CitationValidationError);
  });

  test("rejects malformed model output as invalid output", () => {
    expect(() =>
      validateGeneratedAnswer({
        context,
        output: {
          text: "Wrong field name.",
          citations: [{ citationId: "C1" }],
        },
      })
    ).toThrow(InvalidGenerationOutputError);
  });
});

describe("generateValidatedAnswer", () => {
  test("generates deterministic answers from the first context block", async () => {
    const prompt = buildGenerationPrompt({
      query: "What is retrieved?",
      context,
    });

    await expect(
      generateValidatedAnswer({
        generationModel: new DeterministicGenerationModel(),
        prompt,
        context,
      })
    ).resolves.toStrictEqual({
      answer: "Based on C1: retrieved chunk",
      citations: [{ citationId: "C1" }],
    });
  });
});

describe("ProviderGenerationModel", () => {
  test("passes prompt messages to an injected provider client", async () => {
    const calls: StructuredGenerationProviderInput[] = [];
    const prompt = buildGenerationPrompt({
      query: "What is retrieved?",
      context,
    });
    const model = new ProviderGenerationModel({
      modelName: "real-provider-model",
      client: {
        providerName: "example-provider",
        async generateStructured(input) {
          calls.push(input);
          return {
            answer: "Provider answer.",
            citations: [{ citationId: "C1" }],
          };
        },
      },
    });

    await expect(
      generateValidatedAnswer({
        generationModel: model,
        prompt,
        context,
      })
    ).resolves.toStrictEqual({
      answer: "Provider answer.",
      citations: [{ citationId: "C1" }],
    });

    expect(model.providerName).toBe("example-provider");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toStrictEqual({
      modelName: "real-provider-model",
      promptVersion: "rag-answer-prompt-v1",
      messages: prompt.messages,
      outputContract: prompt.outputContract,
    });
  });

  test("preserves provider errors that already carry retry classification", async () => {
    const prompt = buildGenerationPrompt({
      query: "What is retrieved?",
      context,
    });
    const retryableError = new RetryableGenerationProviderError("Rate limited");
    const model = new ProviderGenerationModel({
      modelName: "real-provider-model",
      client: {
        providerName: "example-provider",
        async generateStructured() {
          throw retryableError;
        },
      },
    });

    await expect(model.generate({ prompt })).rejects.toBe(retryableError);
    expect(classifyGenerationError(retryableError)).toBe("retryable");
  });

  test("wraps unexpected provider client failures as permanent provider errors", async () => {
    const prompt = buildGenerationPrompt({
      query: "What is retrieved?",
      context,
    });
    const model = new ProviderGenerationModel({
      modelName: "real-provider-model",
      client: {
        providerName: "example-provider",
        async generateStructured() {
          throw new Error("Unexpected transport implementation error");
        },
      },
    });

    await expect(model.generate({ prompt })).rejects.toThrow(PermanentGenerationProviderError);

    try {
      await model.generate({ prompt });
    } catch (error) {
      expect(classifyGenerationError(error)).toBe("permanent");
    }
  });

  test("classifies invalid model output failures", () => {
    const error = new InvalidGenerationOutputError("Bad JSON shape");

    expect(error.retryable).toBe(false);
    expect(classifyGenerationError(error)).toBe("invalid_output");
  });

  test("retries retryable provider failures before returning structured output", async () => {
    const prompt = buildGenerationPrompt({
      query: "What is retrieved?",
      context,
    });
    const sleep = vi.fn(async () => undefined);
    let attempts = 0;
    const model = new ProviderGenerationModel({
      modelName: "real-provider-model",
      client: {
        providerName: "example-provider",
        async generateStructured() {
          attempts += 1;

          if (attempts === 1) {
            throw new RetryableGenerationProviderError("Rate limited");
          }

          return {
            answer: "Provider answer after retry.",
            citations: [{ citationId: "C1" }],
          };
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
      generateValidatedAnswer({
        generationModel: model,
        prompt,
        context,
      })
    ).resolves.toStrictEqual({
      answer: "Provider answer after retry.",
      citations: [{ citationId: "C1" }],
    });

    expect(attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(10);
  });

  test("does not retry permanent provider failures", async () => {
    const prompt = buildGenerationPrompt({
      query: "What is retrieved?",
      context,
    });
    const sleep = vi.fn(async () => undefined);
    let attempts = 0;
    const permanentError = new PermanentGenerationProviderError("Bad request");
    const model = new ProviderGenerationModel({
      modelName: "real-provider-model",
      client: {
        providerName: "example-provider",
        async generateStructured() {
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

    await expect(model.generate({ prompt })).rejects.toBe(permanentError);
    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test("classifies exhausted retry attempts as retryable provider failure", async () => {
    const prompt = buildGenerationPrompt({
      query: "What is retrieved?",
      context,
    });
    const sleep = vi.fn(async () => undefined);
    const model = new ProviderGenerationModel({
      modelName: "real-provider-model",
      client: {
        providerName: "example-provider",
        async generateStructured() {
          throw new RetryableGenerationProviderError("Rate limited");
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
      await model.generate({ prompt });
    } catch (error) {
      expect(error).toBeInstanceOf(RetryableGenerationProviderError);
      expect(classifyGenerationError(error)).toBe("retryable");
    }

    expect(sleep).toHaveBeenCalledTimes(1);
  });
});

describe("GrokChatCompletionsClient", () => {
  const input: StructuredGenerationProviderInput = {
    modelName: "grok-test",
    promptVersion: "rag-answer-prompt-v1",
    messages: [
      {
        role: "system",
        content: "Return JSON.",
      },
      {
        role: "user",
        content: "Question",
      },
    ],
    outputContract: {
      format: "json",
      requiredFields: ["answer", "citations"],
    },
  };

  test("calls Grok chat completions with structured output schema", async () => {
    const calls: Array<{ url: string; body: unknown; authorization: string | undefined }> = [];
    const fetch: FetchLike = vi.fn(async (url, init) => {
      calls.push({
        url,
        body: JSON.parse(init.body) as unknown,
        authorization: init.headers.authorization,
      });

      return {
        ok: true,
        status: 200,
        async json() {
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answer: "Provider answer",
                    citations: [{ citationId: "C1" }],
                  }),
                },
              },
            ],
          };
        },
      };
    });
    const client = new GrokChatCompletionsClient({
      apiKey: "test-api-key",
      baseUrl: "https://api.x.ai/v1/",
      fetch,
    });

    await expect(client.generateStructured(input)).resolves.toStrictEqual({
      answer: "Provider answer",
      citations: [{ citationId: "C1" }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.x.ai/v1/chat/completions");
    expect(calls[0]?.authorization).toBe("Bearer test-api-key");
    expect(calls[0]?.body).toMatchObject({
      model: "grok-test",
      messages: input.messages,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "rag_answer",
          strict: true,
        },
      },
    });
  });

  test("classifies rate limits as retryable provider errors", async () => {
    const client = new GrokChatCompletionsClient({
      apiKey: "test-api-key",
      baseUrl: "https://api.x.ai/v1",
      fetch: vi.fn(async () => ({
        ok: false,
        status: 429,
        async json() {
          return {};
        },
      })),
    });

    await expect(client.generateStructured(input)).rejects.toThrow(RetryableGenerationProviderError);
  });

  test("classifies bad requests as permanent provider errors", async () => {
    const client = new GrokChatCompletionsClient({
      apiKey: "test-api-key",
      baseUrl: "https://api.x.ai/v1",
      fetch: vi.fn(async () => ({
        ok: false,
        status: 400,
        async json() {
          return {};
        },
      })),
    });

    await expect(client.generateStructured(input)).rejects.toThrow(PermanentGenerationProviderError);
  });

  test("classifies malformed structured content as invalid output", async () => {
    const client = new GrokChatCompletionsClient({
      apiKey: "test-api-key",
      baseUrl: "https://api.x.ai/v1",
      fetch: vi.fn(async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            choices: [
              {
                message: {
                  content: "not-json",
                },
              },
            ],
          };
        },
      })),
    });

    await expect(client.generateStructured(input)).rejects.toThrow(InvalidGenerationOutputError);
  });
});
