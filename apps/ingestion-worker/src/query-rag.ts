import { loadConfig } from "@platform/config";
import { constructContext } from "@platform/context";
import { Database } from "@platform/database";
import { DeterministicEmbeddingModel } from "@platform/embeddings";
import { exactVectorSearch } from "@platform/retrieval";

type QueryArgs = {
  queryText: string;
  documentVersionId?: string;
  limit: number;
  contextMaxTokens: number;
};

type NumberStats = {
  min: number;
  max: number;
  avg: number;
};

function usage(): never {
  throw new Error(
    'Usage: npm run query:rag --workspace=@platform/ingestion-worker -- "query text" [--document-version-id uuid] [--limit 5] [--context-max-tokens 1200]'
  );
}

function readRequiredOption(args: readonly string[], index: number, optionName: string): string {
  const value = args[index + 1];

  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${optionName} requires a value`);
  }

  return value;
}

function parsePositiveInteger(value: string, optionName: string): number {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${optionName} must be a positive integer`);
  }

  return parsed;
}

function parseArgs(args: readonly string[]): QueryArgs {
  const queryParts: string[] = [];
  let documentVersionId: string | undefined;
  let limit = 5;
  let contextMaxTokens = 1_200;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === undefined) {
      continue;
    }

    if (arg === "--document-version-id") {
      documentVersionId = readRequiredOption(args, index, arg);
      index += 1;
      continue;
    }

    if (arg === "--limit") {
      limit = parsePositiveInteger(readRequiredOption(args, index, arg), arg);
      index += 1;
      continue;
    }

    if (arg === "--context-max-tokens") {
      contextMaxTokens = parsePositiveInteger(readRequiredOption(args, index, arg), arg);
      index += 1;
      continue;
    }

    if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    }

    queryParts.push(arg);
  }

  const queryText = queryParts.join(" ").trim();

  if (queryText.length === 0) {
    usage();
  }

  return {
    queryText,
    ...(documentVersionId !== undefined ? { documentVersionId } : {}),
    limit,
    contextMaxTokens,
  };
}

function preview(text: string, maxChars = 240): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length <= maxChars ? normalized : `${normalized.slice(0, maxChars)}...`;
}

function stats(values: readonly number[]): NumberStats {
  if (values.length === 0) {
    return {
      min: 0,
      max: 0,
      avg: 0,
    };
  }

  const sum = values.reduce((total, value) => total + value, 0);

  return {
    min: Math.min(...values),
    max: Math.max(...values),
    avg: Number((sum / values.length).toFixed(2)),
  };
}

function vectorNorm(vector: readonly number[]): number {
  return Number(Math.sqrt(vector.reduce((total, value) => total + value * value, 0)).toFixed(6));
}

const args = parseArgs(process.argv.slice(2));
const config = loadConfig();
const database = new Database({
  connectionString: config.databaseUrl,
});
const embeddingModel = new DeterministicEmbeddingModel({
  dimensions: 8,
});

try {
  const queryEmbedding = await embeddingModel.embed({
    items: [{ id: "query", text: args.queryText }],
  });
  const queryVector = queryEmbedding[0]?.vector;

  if (queryVector === undefined) {
    throw new Error("Query embedding was not generated");
  }

  const retrievedChunks = await exactVectorSearch(database, {
    tenantId: config.registryAuth.tenantId,
    queryVector,
    embeddingModel: embeddingModel.modelName,
    limit: args.limit,
    classifications: ["internal"],
    authorizationSubjectIds: [config.registryAuth.actorId],
    ...(args.documentVersionId !== undefined ? { documentVersionIds: [args.documentVersionId] } : {}),
  });
  const context = constructContext({
    candidates: retrievedChunks,
    maxTokens: args.contextMaxTokens,
  });

  console.log(
    JSON.stringify(
      {
        status: "ok",
        input: {
          queryText: args.queryText,
          ...(args.documentVersionId !== undefined ? { documentVersionId: args.documentVersionId } : {}),
          limit: args.limit,
          contextMaxTokens: args.contextMaxTokens,
        },
        metrics: {
          retrievedChunkCount: retrievedChunks.length,
          retrievalScores: stats(retrievedChunks.map((chunk) => chunk.score)),
          queryVectorNorm: vectorNorm(queryVector),
          embeddingDimensions: embeddingModel.dimensions,
          contextBudgetTokens: context.tokenBudget,
          contextUsedTokens: context.usedTokens,
          contextBlockCount: context.blocks.length,
          contextOmittedCandidateCount: context.omittedCandidateCount,
        },
        queryEmbedding: {
          modelName: embeddingModel.modelName,
          dimensions: embeddingModel.dimensions,
          vector: queryVector,
        },
        retrievedChunks: retrievedChunks.map((chunk) => ({
          documentId: chunk.documentId,
          documentVersionId: chunk.documentVersionId,
          chunkId: chunk.chunkId,
          chunkIndex: chunk.chunkIndex,
          pageRange: [chunk.startPage, chunk.endPage],
          score: chunk.score,
          meaning: "This chunk is selected because its stored vector is closest to the query vector under pgvector cosine distance.",
          preview: preview(chunk.text),
        })),
        context: {
          usedTokens: context.usedTokens,
          tokenBudget: context.tokenBudget,
          blocks: context.blocks.map((block) => ({
            citationId: block.citationId,
            documentId: block.documentId,
            documentVersionId: block.documentVersionId,
            chunkId: block.chunkId,
            chunkIndex: block.chunkIndex,
            pageRange: [block.startPage, block.endPage],
            estimatedTokens: block.estimatedTokens,
            preview: preview(block.text),
          })),
        },
      },
      null,
      2
    )
  );
} finally {
  await database.close();
}
