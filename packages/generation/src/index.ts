import type { ConstructedContext } from "@platform/context";
import type { GenerationPrompt, PromptContextBlock } from "@platform/prompt";
import {
  PermanentRetryError,
  RetryAttemptsExhaustedError,
  retry,
  type Jitter,
  type Sleep,
} from "@platform/retries";
import { z } from "zod";

const GeneratedCitationSchema = z.object({
  citationId: z.string().min(1),
});

export const GeneratedAnswerSchema = z.object({
  answer: z.string().min(1),
  citations: z.array(GeneratedCitationSchema),
});

export type GeneratedAnswer = z.infer<typeof GeneratedAnswerSchema>;

export type GenerationInput = {
  prompt: GenerationPrompt;
};

export type GenerationModel = {
  modelName: string;
  generate(input: GenerationInput): Promise<unknown>;
};

export type GenerationFailureKind = "retryable" | "invalid_output" | "permanent";

type GenerationErrorOptions = {
  cause?: unknown;
};

export class GenerationError extends Error {
  readonly failureKind: GenerationFailureKind;
  readonly retryable: boolean;

  constructor(message: string, input: { failureKind: GenerationFailureKind; retryable: boolean; cause?: unknown }) {
    super(message);
    if (input.cause !== undefined) {
      this.cause = input.cause;
    }
    this.name = new.target.name;
    this.failureKind = input.failureKind;
    this.retryable = input.retryable;
  }
}

export class RetryableGenerationProviderError extends GenerationError {
  constructor(message: string, options: GenerationErrorOptions = {}) {
    super(message, {
      failureKind: "retryable",
      retryable: true,
      ...options,
    });
  }
}

export class PermanentGenerationProviderError extends GenerationError {
  constructor(message: string, options: GenerationErrorOptions = {}) {
    super(message, {
      failureKind: "permanent",
      retryable: false,
      ...options,
    });
  }
}

export class InvalidGenerationOutputError extends GenerationError {
  constructor(message: string, options: GenerationErrorOptions = {}) {
    super(message, {
      failureKind: "invalid_output",
      retryable: false,
      ...options,
    });
  }
}

export class CitationValidationError extends InvalidGenerationOutputError {
  constructor(message: string, options: GenerationErrorOptions = {}) {
    super(message, options);
  }
}

export function classifyGenerationError(error: unknown): GenerationFailureKind | undefined {
  if (error instanceof GenerationError) {
    return error.failureKind;
  }

  return undefined;
}

export function validateGeneratedAnswer(input: {
  output: unknown;
  context: ConstructedContext;
}): GeneratedAnswer {
  const parsedOutput = GeneratedAnswerSchema.safeParse(input.output);

  if (!parsedOutput.success) {
    throw new InvalidGenerationOutputError("Generation model returned output that does not match the answer schema", {
      cause: parsedOutput.error,
    });
  }

  const parsed = parsedOutput.data;
  const allowedCitationIds = new Set(input.context.blocks.map((block) => block.citationId));

  for (const citation of parsed.citations) {
    if (!allowedCitationIds.has(citation.citationId)) {
      throw new CitationValidationError(`Generated answer cited unknown context id: ${citation.citationId}`);
    }
  }

  return parsed;
}

export type GenerationProviderMessage = {
  role: GenerationPrompt["messages"][number]["role"];
  content: string;
};

export type StructuredGenerationProviderInput = {
  modelName: string;
  promptVersion: GenerationPrompt["promptVersion"];
  messages: GenerationProviderMessage[];
  outputContract: GenerationPrompt["outputContract"];
};

export type StructuredGenerationProviderClient = {
  providerName: string;
  generateStructured(input: StructuredGenerationProviderInput): Promise<unknown>;
};

export type FetchLike = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
  }
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export type GrokChatCompletionsClientOptions = {
  apiKey: string;
  baseUrl: string;
  fetch?: FetchLike;
};

export type GenerationRetryPolicy = {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  sleep?: Sleep;
  jitter?: Jitter;
};

export class ProviderGenerationModel implements GenerationModel {
  readonly modelName: string;
  readonly providerName: string;
  private readonly client: StructuredGenerationProviderClient;
  private readonly retryPolicy: GenerationRetryPolicy | undefined;

  constructor(input: {
    modelName: string;
    client: StructuredGenerationProviderClient;
    retryPolicy?: GenerationRetryPolicy;
  }) {
    this.modelName = input.modelName;
    this.providerName = input.client.providerName;
    this.client = input.client;
    this.retryPolicy = input.retryPolicy;
  }

  async generate(input: GenerationInput): Promise<unknown> {
    const providerInput = {
      modelName: this.modelName,
      promptVersion: input.prompt.promptVersion,
      messages: input.prompt.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      outputContract: input.prompt.outputContract,
    };

    if (this.retryPolicy === undefined) {
      return this.callClient(providerInput);
    }

    try {
      return await retry(() => this.callClient(providerInput), {
        ...this.retryPolicy,
        classifyError: ({ error }) => {
          return classifyGenerationError(error) === "retryable" ? "retryable" : "permanent";
        },
      });
    } catch (error) {
      if (error instanceof PermanentRetryError && error.cause instanceof GenerationError) {
        throw error.cause;
      }

      if (error instanceof RetryAttemptsExhaustedError) {
        throw new RetryableGenerationProviderError("Generation provider retry attempts exhausted", {
          cause: error,
        });
      }

      throw new PermanentGenerationProviderError("Generation provider call failed", {
        cause: error,
      });
    }
  }

  private async callClient(input: StructuredGenerationProviderInput): Promise<unknown> {
    try {
      return await this.client.generateStructured(input);
    } catch (error) {
      if (error instanceof GenerationError) {
        throw error;
      }

      throw new PermanentGenerationProviderError("Generation provider call failed", {
        cause: error,
      });
    }
  }
}

const GrokChatCompletionResponseSchema = z.object({
  choices: z.array(
    z.object({
      message: z.object({
        content: z.string(),
      }),
    })
  ),
});

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function classifyHttpStatus(status: number): GenerationError {
  if (status === 429 || status >= 500) {
    return new RetryableGenerationProviderError(`Grok provider returned retryable HTTP status ${status}`);
  }

  return new PermanentGenerationProviderError(`Grok provider returned permanent HTTP status ${status}`);
}

export class GrokChatCompletionsClient implements StructuredGenerationProviderClient {
  readonly providerName = "grok";
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetch: FetchLike;

  constructor(options: GrokChatCompletionsClientOptions) {
    if (options.apiKey.trim().length === 0) {
      throw new Error("Grok API key must not be empty");
    }

    if (options.baseUrl.trim().length === 0) {
      throw new Error("Grok base URL must not be empty");
    }

    this.apiKey = options.apiKey;
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.fetch = options.fetch ?? fetch;
  }

  async generateStructured(input: StructuredGenerationProviderInput): Promise<unknown> {
    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: input.modelName,
        messages: input.messages,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "rag_answer",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              properties: {
                answer: {
                  type: "string",
                  minLength: 1,
                },
                citations: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                      citationId: {
                        type: "string",
                        minLength: 1,
                      },
                    },
                    required: ["citationId"],
                  },
                },
              },
              required: ["answer", "citations"],
            },
          },
        },
      }),
    });

    if (!response.ok) {
      throw classifyHttpStatus(response.status);
    }

    const parsedResponse = GrokChatCompletionResponseSchema.safeParse(await response.json());

    if (!parsedResponse.success) {
      throw new InvalidGenerationOutputError("Grok provider response did not match chat completion shape", {
        cause: parsedResponse.error,
      });
    }

    const content = parsedResponse.data.choices[0]?.message.content;

    if (content === undefined) {
      throw new InvalidGenerationOutputError("Grok provider returned no completion choices");
    }

    try {
      return JSON.parse(content) as unknown;
    } catch (error) {
      throw new InvalidGenerationOutputError("Grok provider returned non-JSON structured content", {
        cause: error,
      });
    }
  }
}

function firstContextBlock(blocks: readonly PromptContextBlock[]): PromptContextBlock | undefined {
  return blocks[0];
}

export class DeterministicGenerationModel implements GenerationModel {
  readonly modelName = "deterministic-context-answer-v1";

  async generate(input: GenerationInput): Promise<GeneratedAnswer> {
    const firstBlock = firstContextBlock(input.prompt.contextBlocks);

    if (firstBlock === undefined) {
      return {
        answer: "I do not have enough retrieved context to answer this question.",
        citations: [],
      };
    }

    return {
      answer: `Based on ${firstBlock.citationId}: ${firstBlock.text}`,
      citations: [
        {
          citationId: firstBlock.citationId,
        },
      ],
    };
  }
}

export async function generateValidatedAnswer(input: {
  generationModel: GenerationModel;
  prompt: GenerationPrompt;
  context: ConstructedContext;
}): Promise<GeneratedAnswer> {
  const output = await input.generationModel.generate({
    prompt: input.prompt,
  });

  return validateGeneratedAnswer({
    output,
    context: input.context,
  });
}
