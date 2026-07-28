import {
  CreateBucketCommand,
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { DeterministicTextChunker } from "@platform/chunking";
import { loadConfig } from "@platform/config";
import { constructContext, estimateTokens } from "@platform/context";
import { Database } from "@platform/database";
import { DeterministicEmbeddingModel } from "@platform/embeddings";
import { S3ObjectStore } from "@platform/object-store/s3";
import { PdfJsParser } from "@platform/pdf";
import { exactVectorSearch } from "@platform/retrieval";
import { readFile } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { QueryResultRow } from "pg";
import { buildChunkDocumentHandler } from "./chunk-document-handler.js";
import { buildEmbedChunksHandler } from "./embed-chunks-handler.js";
import { buildExtractPdfHandler } from "./extract-pdf-handler.js";
import { IngestionWorker } from "./worker.js";

type IdRow = QueryResultRow & {
  id: string;
};

type ParsedPageRow = QueryResultRow & {
  page_number: number;
  text_content: string;
};

type ChunkRow = QueryResultRow & {
  id: string;
  chunk_index: number;
  start_page: number;
  end_page: number;
  text_content: string;
  text_sha256: string;
};

type EmbeddingRow = QueryResultRow & {
  chunk_id: string;
  chunk_index: number;
  vector_text: string;
};

type NumberStats = {
  min: number;
  max: number;
  avg: number;
};

function usage(): never {
  throw new Error(
    'Usage: npm run inspect:pdf --workspace=@platform/ingestion-worker -- "/absolute/path/file.pdf" "query text"'
  );
}

function requireAbsolutePdfPath(value: string | undefined): string {
  if (value === undefined || value.trim().length === 0) {
    usage();
  }

  if (!isAbsolute(value)) {
    throw new Error("PDF path must be absolute");
  }

  if (!value.toLowerCase().endsWith(".pdf")) {
    throw new Error("PDF path must end with .pdf");
  }

  return value;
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

function parsePgVector(value: string): number[] {
  return value
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .filter((part) => part.length > 0)
    .map((part) => Number(part));
}

async function retry<T>(label: string, callback: () => Promise<T>): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= 20; attempt += 1) {
    try {
      return await callback();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  throw new Error(`${label} failed after retries`, { cause: lastError });
}

async function ensureBucket(client: S3Client, bucket: string): Promise<void> {
  await retry("create object-store bucket", async () => {
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "BucketAlreadyOwnedByYou" || error.name === "BucketAlreadyExists")
      ) {
        return;
      }

      throw error;
    }
  });
}

const pdfPath = requireAbsolutePdfPath(process.argv[2]);
const queryText = process.argv.slice(3).join(" ").trim() || basename(pdfPath, ".pdf");
const cleanup = process.env.INSPECT_PDF_CLEANUP === "true";
const config = loadConfig();
const database = new Database({
  connectionString: config.databaseUrl,
});
const s3Client = new S3Client({
  endpoint: config.objectStore.endpoint,
  region: config.objectStore.region,
  forcePathStyle: config.objectStore.forcePathStyle,
  credentials: {
    accessKeyId: config.objectStore.accessKeyId,
    secretAccessKey: config.objectStore.secretAccessKey,
  },
});
const objectStore = new S3ObjectStore({
  client: s3Client,
  healthCheckBucket: config.objectStore.healthBucket,
});
const pdfParser = new PdfJsParser();
const chunker = new DeterministicTextChunker({
  maxChars: 1_200,
  overlapChars: 200,
});
const embeddingModel = new DeterministicEmbeddingModel({
  dimensions: 8,
});
const worker = new IngestionWorker({
  database,
  workerId: `inspect-pdf-${process.pid}`,
  jobTypes: ["extract_pdf", "chunk_document", "embed_chunks"],
  handler: async (job) => {
    if (job.job_type === "extract_pdf") {
      await buildExtractPdfHandler({ database, objectStore, pdfParser })(job);
      return;
    }

    if (job.job_type === "chunk_document") {
      await buildChunkDocumentHandler({ database, chunker })(job);
      return;
    }

    if (job.job_type === "embed_chunks") {
      await buildEmbedChunksHandler({ database, embeddingModel })(job);
      return;
    }

    throw new Error(`Unsupported inspect-pdf job type: ${job.job_type}`);
  },
  maxAttempts: 3,
  backoffSeconds: 30,
});

const runId = `${Date.now()}`;
const tenantId = config.registryAuth.tenantId;
const actorId = config.registryAuth.actorId;
const logicalName = `inspect-${basename(pdfPath, ".pdf")}-${runId}`.replace(/[^a-zA-Z0-9._-]+/g, "-");
const bucket = config.objectStore.healthBucket;
const objectKey = `inspect/${logicalName}.pdf`;
let documentId: string | undefined;
let documentVersionId: string | undefined;

try {
  const pdfBytes = await readFile(pdfPath);
  await ensureBucket(s3Client, bucket);
  await retry("put PDF object", async () => {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: pdfBytes,
        ContentType: "application/pdf",
      })
    );
  });

  await database.transaction(async (client) => {
    const documentRows = await client.query<IdRow>(
      `
        INSERT INTO documents (
          tenant_id,
          logical_name,
          classification,
          created_by
        )
        VALUES ($1, $2, 'internal', $3)
        RETURNING id
      `,
      [tenantId, logicalName, actorId]
    );
    const document = documentRows.rows[0];

    if (document === undefined) {
      throw new Error("Document insert did not return an id");
    }

    documentId = document.id;

    const versionRows = await client.query<IdRow>(
      `
        INSERT INTO document_versions (
          document_id,
          bucket,
          object_key,
          size_bytes,
          mime_type,
          status
        )
        VALUES ($1, $2, $3, $4, 'application/pdf', 'queued')
        RETURNING id
      `,
      [document.id, bucket, objectKey, pdfBytes.byteLength]
    );
    const version = versionRows.rows[0];

    if (version === undefined) {
      throw new Error("Document version insert did not return an id");
    }

    documentVersionId = version.id;

    await client.query("UPDATE documents SET current_version_id = $1 WHERE id = $2", [
      version.id,
      document.id,
    ]);
    await client.query(
      `
        INSERT INTO document_acl_entries (tenant_id, document_id, subject_id)
        VALUES ($1, $2, $3)
        ON CONFLICT (document_id, subject_id) DO NOTHING
      `,
      [tenantId, document.id, actorId]
    );
    await client.query(
      `
        INSERT INTO ingestion_jobs (
          document_version_id,
          job_type,
          status,
          idempotency_key
        )
        VALUES ($1, 'extract_pdf', 'pending', $2)
      `,
      [version.id, `inspect:${version.id}:extract_pdf`]
    );
  });

  const extractResult = await worker.runOnce();
  const chunkResult = await worker.runOnce();
  const embeddingResult = await worker.runOnce();
  const pages = await database.query<ParsedPageRow>(
    `
      SELECT page_number, text_content
      FROM parsed_pages
      WHERE document_version_id = $1
      ORDER BY page_number
    `,
    [documentVersionId]
  );
  const chunks = await database.query<ChunkRow>(
    `
      SELECT id, chunk_index, start_page, end_page, text_content, text_sha256
      FROM chunks
      WHERE document_version_id = $1
      ORDER BY chunk_index
    `,
    [documentVersionId]
  );
  const embeddingRows = await database.query<EmbeddingRow>(
    `
      SELECT chunks.id AS chunk_id, chunks.chunk_index, embedding_records.vector::text AS vector_text
      FROM embedding_records
      JOIN chunks ON chunks.id = embedding_records.chunk_id
      WHERE chunks.document_version_id = $1
        AND embedding_records.embedding_model = $2
      ORDER BY chunks.chunk_index
    `,
    [documentVersionId, embeddingModel.modelName]
  );
  const queryEmbedding = await embeddingModel.embed({
    items: [{ id: "query", text: queryText }],
  });
  const queryVector = queryEmbedding[0]?.vector;

  if (queryVector === undefined) {
    throw new Error("Query embedding was not generated");
  }

  const retrievedChunks = await exactVectorSearch(database, {
    tenantId,
    queryVector,
    embeddingModel: embeddingModel.modelName,
    limit: 5,
    classifications: ["internal"],
    authorizationSubjectIds: [actorId],
  });
  const context = constructContext({
    candidates: retrievedChunks,
    maxTokens: 1_200,
  });
  const storedVectors = embeddingRows.map((row) => ({
    chunkId: row.chunk_id,
    chunkIndex: row.chunk_index,
    vector: parsePgVector(row.vector_text),
  }));

  console.log(
    JSON.stringify(
      {
        status: "ok",
        keptForApiQueries: !cleanup,
        input: {
          pdfPath,
          queryText,
        },
        document: {
          documentId,
          documentVersionId,
          logicalName,
          bucket,
          objectKey,
        },
        workerResults: {
          extractResult,
          chunkResult,
          embeddingResult,
        },
        metrics: {
          pdfBytes: pdfBytes.byteLength,
          pageCount: pages.length,
          extractedCharacters: pages.reduce((total, page) => total + page.text_content.length, 0),
          chunkCount: chunks.length,
          chunkCharacters: stats(chunks.map((chunk) => chunk.text_content.length)),
          chunkEstimatedTokens: stats(chunks.map((chunk) => estimateTokens(chunk.text_content))),
          embeddingCount: storedVectors.length,
          embeddingDimensions: embeddingModel.dimensions,
          embeddingVectorNorms: stats(storedVectors.map((item) => vectorNorm(item.vector))),
          queryVectorNorm: vectorNorm(queryVector),
          retrievedChunkCount: retrievedChunks.length,
          retrievalScores: stats(retrievedChunks.map((chunk) => chunk.score)),
          contextBudgetTokens: context.tokenBudget,
          contextUsedTokens: context.usedTokens,
          contextBlockCount: context.blocks.length,
          contextOmittedCandidateCount: context.omittedCandidateCount,
        },
        pages: pages.slice(0, 10).map((page) => ({
          pageNumber: page.page_number,
          characters: page.text_content.length,
          estimatedTokens: estimateTokens(page.text_content),
          preview: preview(page.text_content),
        })),
        chunks: chunks.map((chunk) => ({
          chunkId: chunk.id,
          chunkIndex: chunk.chunk_index,
          pageRange: [chunk.start_page, chunk.end_page],
          characters: chunk.text_content.length,
          estimatedTokens: estimateTokens(chunk.text_content),
          textSha256: chunk.text_sha256,
          preview: preview(chunk.text_content),
          vector: storedVectors.find((item) => item.chunkId === chunk.id)?.vector,
        })),
        queryEmbedding: {
          modelName: embeddingModel.modelName,
          dimensions: embeddingModel.dimensions,
          vector: queryVector,
        },
        retrievedChunks: retrievedChunks.map((chunk) => ({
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
            chunkId: block.chunkId,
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
  if (cleanup && documentId !== undefined) {
    await database.query("DELETE FROM documents WHERE id = $1", [documentId]);
    await s3Client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
  }

  await database.close();
  s3Client.destroy();
}
