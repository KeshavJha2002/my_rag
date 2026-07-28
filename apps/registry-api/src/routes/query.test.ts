import { describe, expect, test, vi } from "vitest";
import type { QueryResultRow } from "pg";
import type { EmbeddingModel } from "@platform/embeddings";
import type { GenerationModel } from "@platform/generation";
import type { RetrievalDatabase } from "@platform/retrieval";
import { AuthenticationError, type Authenticator } from "../auth/api-key.js";
import { buildApp } from "../app.js";

const authHeader = {
  authorization: "Bearer local_registry_api_key",
};

class FakeRetrievalDatabase implements RetrievalDatabase {
  readonly calls: Array<{ text: string; values: unknown[] | undefined }> = [];

  async query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<T[]> {
    this.calls.push({ text, values });
    return [
      {
        document_id: "document-id",
        document_version_id: "document-version-id",
        chunk_id: "chunk-id",
        chunk_index: 0,
        start_page: 1,
        end_page: 1,
        text_content: "retrieved chunk",
        score: 0.9,
      } as unknown as T,
    ];
  }
}

function buildAuthenticator(): Authenticator {
  return {
    authenticate: async () => ({
      tenantId: "11111111-1111-4111-8111-111111111111",
      actorId: "22222222-2222-4222-8222-222222222222",
    }),
  };
}

function buildEmbeddingModel(): EmbeddingModel {
  return {
    modelName: "test-query-model",
    dimensions: 8,
    embed: vi.fn(async () => [
      {
        id: "query",
        vector: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
      },
    ]),
  };
}

function buildGenerationModel(): GenerationModel {
  return {
    modelName: "test-generation-model",
    generate: vi.fn(async () => ({
      answer: "Based on C1: retrieved chunk",
      citations: [{ citationId: "C1" }],
    })),
  };
}

describe("query routes", () => {
  test("returns retrieved chunks for an authenticated query", async () => {
    const database = new FakeRetrievalDatabase();
    const embeddingModel = buildEmbeddingModel();
    const generationModel = buildGenerationModel();
    const app = buildApp({
      logger: false,
      dependencies: {
        retrievalDatabase: database,
        authenticator: buildAuthenticator(),
        embeddingModel,
        generationModel,
      },
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/query",
        headers: authHeader,
        payload: {
          query: "What is in the handbook?",
          limit: 3,
          contextMaxTokens: 20,
          classifications: ["internal"],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual({
        status: "ok",
        chunks: [
          {
            documentId: "document-id",
            documentVersionId: "document-version-id",
            chunkId: "chunk-id",
            chunkIndex: 0,
            startPage: 1,
            endPage: 1,
            text: "retrieved chunk",
            score: 0.9,
          },
        ],
        context: {
          tokenBudget: 20,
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
        },
        prompt: {
          promptVersion: "rag-answer-prompt-v1",
          query: "What is in the handbook?",
          messages: [
            {
              role: "system",
              content:
                "Answer using only the provided context blocks. Return JSON with answer and citations. Citations must use citationId values from the provided context.",
            },
            {
              role: "user",
              content:
                "Query:\nWhat is in the handbook?\n\nContext:\n[C1]\ndocumentId=document-id\ndocumentVersionId=document-version-id\nchunkId=chunk-id\npages=1-1\nretrieved chunk",
            },
          ],
          contextBlocks: [
            {
              citationId: "C1",
              documentId: "document-id",
              documentVersionId: "document-version-id",
              chunkId: "chunk-id",
              startPage: 1,
              endPage: 1,
              text: "retrieved chunk",
            },
          ],
          requiredCitationIds: ["C1"],
          outputContract: {
            format: "json",
            requiredFields: ["answer", "citations"],
          },
        },
        answer: {
          answer: "Based on C1: retrieved chunk",
          citations: [{ citationId: "C1" }],
        },
      });
      expect(embeddingModel.embed).toHaveBeenCalledWith({
        items: [{ id: "query", text: "What is in the handbook?" }],
      });
      expect(database.calls[0]?.values).toStrictEqual([
        "11111111-1111-4111-8111-111111111111",
        "[0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8]",
        "test-query-model",
        3,
        ["internal"],
        ["22222222-2222-4222-8222-222222222222"],
      ]);
      expect(generationModel.generate).toHaveBeenCalledWith({
        prompt: response.json().prompt,
      });
    } finally {
      await app.close();
    }
  });

  test("validates query bodies before embedding", async () => {
    const embeddingModel = buildEmbeddingModel();
    const app = buildApp({
      logger: false,
      dependencies: {
        retrievalDatabase: new FakeRetrievalDatabase(),
        authenticator: buildAuthenticator(),
        embeddingModel,
        generationModel: buildGenerationModel(),
      },
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/query",
        headers: authHeader,
        payload: {
          query: "",
        },
      });

      expect(response.statusCode).toBe(400);
      expect(embeddingModel.embed).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  test("rejects missing credentials", async () => {
    const app = buildApp({
      logger: false,
      dependencies: {
        retrievalDatabase: new FakeRetrievalDatabase(),
        authenticator: {
          authenticate: async () => {
            throw new AuthenticationError();
          },
        },
        embeddingModel: buildEmbeddingModel(),
        generationModel: buildGenerationModel(),
      },
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/query",
        payload: {
          query: "hello",
        },
      });

      expect(response.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  test("rejects generated citations that are not in context", async () => {
    const app = buildApp({
      logger: false,
      dependencies: {
        retrievalDatabase: new FakeRetrievalDatabase(),
        authenticator: buildAuthenticator(),
        embeddingModel: buildEmbeddingModel(),
        generationModel: {
          modelName: "bad-generation-model",
          generate: vi.fn(async () => ({
            answer: "Unsupported answer",
            citations: [{ citationId: "C9" }],
          })),
        },
      },
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/query",
        headers: authHeader,
        payload: {
          query: "hello",
        },
      });

      expect(response.statusCode).toBe(502);
      expect(response.json()).toMatchObject({ error: "invalid_model_output" });
    } finally {
      await app.close();
    }
  });

  test("streams retrieval, context, prompt, and answer events", async () => {
    const app = buildApp({
      logger: false,
      dependencies: {
        retrievalDatabase: new FakeRetrievalDatabase(),
        authenticator: buildAuthenticator(),
        embeddingModel: buildEmbeddingModel(),
        generationModel: buildGenerationModel(),
      },
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/query/stream",
        headers: authHeader,
        payload: {
          query: "What is in the handbook?",
          limit: 1,
          contextMaxTokens: 20,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/event-stream");
      expect(response.body).toContain("event: retrieval.completed");
      expect(response.body).toContain("event: context.completed");
      expect(response.body).toContain("event: prompt.completed");
      expect(response.body).toContain("event: answer.completed");
      expect(response.body).toContain('"answer":"Based on C1: retrieved chunk"');
    } finally {
      await app.close();
    }
  });

  test("can run hybrid retrieval and deterministic reranking before context construction", async () => {
    const database = new FakeRetrievalDatabase();
    const app = buildApp({
      logger: false,
      dependencies: {
        retrievalDatabase: database,
        authenticator: buildAuthenticator(),
        embeddingModel: buildEmbeddingModel(),
        generationModel: buildGenerationModel(),
      },
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/query",
        headers: authHeader,
        payload: {
          query: "retrieved handbook",
          limit: 2,
          contextMaxTokens: 20,
          retrievalMode: "hybrid",
          rerank: true,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().chunks[0]).toMatchObject({
        chunkId: "chunk-id",
        score: 0.5,
      });
      expect(database.calls).toHaveLength(2);
      expect(database.calls[0]?.text).toContain("embedding_records.vector <=>");
      expect(database.calls[1]?.text).toContain("websearch_to_tsquery");
    } finally {
      await app.close();
    }
  });
});
