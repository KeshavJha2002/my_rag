import { S3Client } from "@aws-sdk/client-s3";
import { DeterministicTextChunker } from "@platform/chunking";
import { loadConfig } from "@platform/config";
import { Database } from "@platform/database";
import { DeterministicEmbeddingModel } from "@platform/embeddings";
import { S3ObjectStore } from "@platform/object-store/s3";
import { PdfJsParser } from "@platform/pdf";
import { buildChunkDocumentHandler } from "./chunk-document-handler.js";
import { buildEmbedChunksHandler } from "./embed-chunks-handler.js";
import { buildExtractPdfHandler } from "./extract-pdf-handler.js";
import { IngestionWorker } from "./worker.js";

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
const extractPdfHandler = buildExtractPdfHandler({
  database,
  objectStore,
  pdfParser,
});
const chunkDocumentHandler = buildChunkDocumentHandler({
  database,
  chunker,
});
const embedChunksHandler = buildEmbedChunksHandler({
  database,
  embeddingModel,
});

let stopping = false;
let forceExitTimer: NodeJS.Timeout | undefined;

const worker = new IngestionWorker({
  database,
  workerId: `ingestion-worker-${process.pid}`,
  jobTypes: ["extract_pdf", "chunk_document", "embed_chunks"],
  handler: async (job) => {
    if (job.job_type === "extract_pdf") {
      await extractPdfHandler(job);
      return;
    }

    if (job.job_type === "chunk_document") {
      await chunkDocumentHandler(job);
      return;
    }

    if (job.job_type === "embed_chunks") {
      await embedChunksHandler(job);
      return;
    }

    throw new Error(`Unsupported ingestion job type: ${job.job_type}`);
  },
  maxAttempts: 3,
  backoffSeconds: 30,
});

function beginShutdown(signal: NodeJS.Signals): void {
  if (stopping) {
    return;
  }

  stopping = true;
  console.log(JSON.stringify({ event: "shutdown.started", signal }));
  forceExitTimer = setTimeout(() => {
    console.error(JSON.stringify({ event: "shutdown.timeout" }));
    process.exit(1);
  }, config.shutdownTimeoutMS);
  forceExitTimer.unref();
}

process.once("SIGTERM", () => beginShutdown("SIGTERM"));
process.once("SIGINT", () => beginShutdown("SIGINT"));

try {
  const result = await worker.runUntilStopped({
    pollIntervalMs: config.ingestionPollIntervalMS,
    shouldStop: () => stopping,
    onResult: (runOnceResult) => {
      console.log(JSON.stringify({ event: "worker.iteration", result: runOnceResult }));
    },
  });
  console.log(JSON.stringify({ event: "worker.stopped", result }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (forceExitTimer !== undefined) {
    clearTimeout(forceExitTimer);
  }
  await database.close();
  s3Client.destroy();
}
