import type { FastifyPluginAsync } from "fastify";
import { constructContext } from "@platform/context";
import type { EmbeddingModel } from "@platform/embeddings";
import {
  CitationValidationError,
  generateValidatedAnswer,
  type GenerationModel,
} from "@platform/generation";
import { mergeHybridResults } from "@platform/hybrid";
import { buildGenerationPrompt } from "@platform/prompt";
import { DeterministicReranker, type Reranker, type RerankCandidate } from "@platform/reranking";
import {
  documentClassifications,
  exactVectorSearch,
  keywordSearch,
  type DocumentClassification,
  type RetrievedChunk,
  type RetrievalDatabase,
} from "@platform/retrieval";
import { encodeSseEvent } from "@platform/streaming";
import { z } from "zod";
import {
  AuthenticationError,
  type Authenticator,
} from "../auth/api-key.js";

const QueryBodySchema = z.object({
  query: z.string().trim().min(1).max(4_000),
  limit: z.number().int().min(1).max(20).default(5),
  contextMaxTokens: z.number().int().min(1).max(8_000).default(1_200),
  classifications: z.array(z.enum(documentClassifications)).min(1).optional(),
  retrievalMode: z.enum(["vector", "hybrid"]).default("vector"),
  rerank: z.boolean().default(false),
});

type ParsedQueryBody = z.infer<typeof QueryBodySchema>;

export type QueryRouteOptions = {
  database?: RetrievalDatabase;
  authenticator?: Authenticator;
  embeddingModel?: EmbeddingModel;
  generationModel?: GenerationModel;
  reranker?: Reranker;
};

type RequiredQueryDependencies = Required<Omit<QueryRouteOptions, "reranker">> & {
  reranker?: Reranker;
};

function hasQueryDependencies(options: QueryRouteOptions): options is RequiredQueryDependencies {
  return (
    options.database !== undefined &&
    options.authenticator !== undefined &&
    options.embeddingModel !== undefined &&
    options.generationModel !== undefined
  );
}

async function retrieveChunks(input: {
  options: RequiredQueryDependencies;
  tenantId: string;
  actorId: string;
  body: ParsedQueryBody;
}): Promise<RetrievedChunk[]> {
  const queryEmbedding = await input.options.embeddingModel.embed({
    items: [
      {
        id: "query",
        text: input.body.query,
      },
    ],
  });
  const queryVector = queryEmbedding[0]?.vector;

  if (queryVector === undefined) {
    throw new Error("Embedding model did not return a query vector");
  }

  const searchInput = {
    tenantId: input.tenantId,
    queryVector,
    embeddingModel: input.options.embeddingModel.modelName,
    limit: input.body.limit,
    authorizationSubjectIds: [input.actorId],
    ...(input.body.classifications !== undefined
      ? { classifications: input.body.classifications as DocumentClassification[] }
      : {}),
  };

  const vectorChunks = await exactVectorSearch(input.options.database, searchInput);
  const chunks =
    input.body.retrievalMode === "hybrid"
      ? await retrieveHybridChunks({
          options: input.options,
          tenantId: input.tenantId,
          actorId: input.actorId,
          body: input.body,
          vectorChunks,
        })
      : vectorChunks;

  if (!input.body.rerank) {
    return chunks;
  }

  const reranker = input.options.reranker ?? new DeterministicReranker();
  const reranked = await reranker.rerank({
    query: input.body.query,
    limit: input.body.limit,
    candidates: chunks.map(toRerankCandidate),
  });

  return reranked.map((candidate) => ({
    documentId: candidate.citation.documentId,
    documentVersionId: candidate.citation.documentVersionId,
    chunkId: candidate.citation.chunkId,
    chunkIndex: candidate.citation.chunkIndex,
    startPage: candidate.citation.startPage,
    endPage: candidate.citation.endPage,
    text: candidate.text,
    score: candidate.rerankScore,
  }));
}

async function retrieveHybridChunks(input: {
  options: RequiredQueryDependencies;
  tenantId: string;
  actorId: string;
  body: ParsedQueryBody;
  vectorChunks: RetrievedChunk[];
}): Promise<RetrievedChunk[]> {
  const keywordChunks = await keywordSearch(input.options.database, {
    tenantId: input.tenantId,
    query: input.body.query,
    limit: input.body.limit,
    authorizationSubjectIds: [input.actorId],
    ...(input.body.classifications !== undefined
      ? { classifications: input.body.classifications as DocumentClassification[] }
      : {}),
  });

  const chunksById = new Map<string, RetrievedChunk>();
  for (const chunk of [...input.vectorChunks, ...keywordChunks]) {
    chunksById.set(chunk.chunkId, chunk);
  }

  return mergeHybridResults(
    input.vectorChunks.map((chunk) => ({ id: chunk.chunkId, score: chunk.score })),
    keywordChunks.map((chunk) => ({ id: chunk.chunkId, score: chunk.score })),
    { vector: 0.7, keyword: 0.3 }
  )
    .slice(0, input.body.limit)
    .map((result) => {
      const chunk = chunksById.get(result.id);

      if (chunk === undefined) {
        throw new Error(`Hybrid retrieval lost chunk metadata for ${result.id}`);
      }

      return {
        ...chunk,
        score: result.score,
      };
    });
}

function toRerankCandidate(chunk: RetrievedChunk): RerankCandidate {
  return {
    id: chunk.chunkId,
    text: chunk.text,
    score: chunk.score,
    citation: {
      documentId: chunk.documentId,
      documentVersionId: chunk.documentVersionId,
      chunkId: chunk.chunkId,
      chunkIndex: chunk.chunkIndex,
      startPage: chunk.startPage,
      endPage: chunk.endPage,
    },
  };
}

async function buildQueryResponse(input: {
  options: RequiredQueryDependencies;
  tenantId: string;
  actorId: string;
  body: ParsedQueryBody;
}) {
  const chunks = await retrieveChunks(input);
  const context = constructContext({
    candidates: chunks,
    maxTokens: input.body.contextMaxTokens,
  });
  const prompt = buildGenerationPrompt({
    query: input.body.query,
    context,
  });
  const answer = await generateValidatedAnswer({
    generationModel: input.options.generationModel,
    prompt,
    context,
  });

  return {
    chunks,
    context,
    prompt,
    answer,
  };
}

export const registerQueryRoutes: FastifyPluginAsync<QueryRouteOptions> = async (app, options) => {
  app.post("/", async (request, reply) => {
    if (!hasQueryDependencies(options)) {
      return reply.code(503).send({
        error: "service_unavailable",
        message: "Query dependencies are not configured",
      });
    }

    const parsedBody = QueryBodySchema.safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        error: "invalid_request",
        issues: parsedBody.error.issues,
      });
    }

    try {
      const authContext = await options.authenticator.authenticate(request);
      const result = await buildQueryResponse({
        options,
        tenantId: authContext.tenantId,
        actorId: authContext.actorId,
        body: parsedBody.data,
      });

      return reply.send({
        status: "ok",
        ...result,
      });
    } catch (error) {
      if (error instanceof AuthenticationError) {
        return reply.code(401).send({
          error: "unauthorized",
          message: "Missing or invalid credentials",
        });
      }

      if (error instanceof CitationValidationError) {
        return reply.code(502).send({
          error: "invalid_model_output",
          message: "Generation model returned citations that do not match retrieved context",
        });
      }

      request.log.error({ error }, "Query failed");

      return reply.code(500).send({
        error: "internal_server_error",
      });
    }
  });

  app.post("/stream", async (request, reply) => {
    if (!hasQueryDependencies(options)) {
      return reply.code(503).send({
        error: "service_unavailable",
        message: "Query dependencies are not configured",
      });
    }

    const parsedBody = QueryBodySchema.safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        error: "invalid_request",
        issues: parsedBody.error.issues,
      });
    }

    let tenantId: string;
    let actorId: string;

    try {
      const authContext = await options.authenticator.authenticate(request);
      tenantId = authContext.tenantId;
      actorId = authContext.actorId;
    } catch (error) {
      if (error instanceof AuthenticationError) {
        return reply.code(401).send({
          error: "unauthorized",
          message: "Missing or invalid credentials",
        });
      }

      throw error;
    }

    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    try {
      const chunks = await retrieveChunks({
        options,
        tenantId,
        actorId,
        body: parsedBody.data,
      });
      reply.raw.write(
        encodeSseEvent({
          event: "retrieval.completed",
          data: { chunks },
        })
      );

      const context = constructContext({
        candidates: chunks,
        maxTokens: parsedBody.data.contextMaxTokens,
      });
      reply.raw.write(
        encodeSseEvent({
          event: "context.completed",
          data: { context },
        })
      );

      const prompt = buildGenerationPrompt({
        query: parsedBody.data.query,
        context,
      });
      reply.raw.write(
        encodeSseEvent({
          event: "prompt.completed",
          data: { prompt },
        })
      );

      const answer = await generateValidatedAnswer({
        generationModel: options.generationModel,
        prompt,
        context,
      });
      reply.raw.write(
        encodeSseEvent({
          event: "answer.completed",
          data: { answer },
        })
      );
    } catch (error) {
      request.log.error({ error }, "Streaming query failed");
      reply.raw.write(
        encodeSseEvent({
          event: "error",
          data: { error: "query_failed" },
        })
      );
    } finally {
      reply.raw.end();
    }
  });
};
