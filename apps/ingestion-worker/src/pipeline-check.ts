import {
  CreateBucketCommand,
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { DeterministicTextChunker } from "@platform/chunking";
import { loadConfig } from "@platform/config";
import { Database } from "@platform/database";
import { DeterministicEmbeddingModel } from "@platform/embeddings";
import { S3ObjectStore } from "@platform/object-store/s3";
import { PdfJsParser } from "@platform/pdf";
import { exactVectorSearch } from "@platform/retrieval";
import { buildChunkDocumentHandler } from "./chunk-document-handler.js";
import { buildEmbedChunksHandler } from "./embed-chunks-handler.js";
import { buildExtractPdfHandler } from "./extract-pdf-handler.js";
import { IngestionWorker } from "./worker.js";

type IdRow = {
  id: string;
};

type CountRow = {
  count: string;
};

function escapePdfText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildSimplePdf(text: string): Buffer {
  const content = `BT /F1 24 Tf 72 720 Td (${escapePdfText(text)}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];

  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";

  for (const offset of offsets.slice(1)) {
    pdf += `${offset.toString().padStart(10, "0")} 00000 n \n`;
  }

  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf);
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

async function assertCount(
  database: Database,
  label: string,
  expectedCount: string,
  sql: string,
  values: unknown[]
): Promise<void> {
  const rows = await database.query<CountRow>(sql, values);
  const row = rows[0];

  if (row === undefined || row.count !== expectedCount) {
    throw new Error(`${label} verification failed: expected ${expectedCount}, got ${row?.count ?? "no row"}`);
  }
}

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
  workerId: `pipeline-check-${process.pid}`,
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

    throw new Error(`Unsupported pipeline check job type: ${job.job_type}`);
  },
  maxAttempts: 3,
  backoffSeconds: 30,
});

const runId = `${Date.now()}`;
const tenantId = config.registryAuth.tenantId;
const actorId = config.registryAuth.actorId;
const logicalName = `e2e-ingestion-${runId}`;
const bucket = config.objectStore.healthBucket;
const objectKey = `${logicalName}.pdf`;
const expectedText = "Hello enterprise RAG extraction and chunking";

let documentId: string | undefined;
let documentVersionId: string | undefined;

try {
  await ensureBucket(s3Client, bucket);
  await retry("put PDF object", async () => {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: buildSimplePdf(expectedText),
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
      [document.id, bucket, objectKey, buildSimplePdf(expectedText).byteLength]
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
        INSERT INTO ingestion_jobs (
          document_version_id,
          job_type,
          status,
          idempotency_key
        )
        VALUES ($1, 'extract_pdf', 'pending', $2)
      `,
      [version.id, `extract_pdf:${version.id}`]
    );
  });

  const extractResult = await worker.runOnce();
  const chunkResult = await worker.runOnce();
  const embeddingResult = await worker.runOnce();
  const queryEmbedding = await embeddingModel.embed({
    items: [
      {
        id: "query",
        text: expectedText,
      },
    ],
  });
  const queryVector = queryEmbedding[0]?.vector;

  if (documentId === undefined || documentVersionId === undefined) {
    throw new Error("Pipeline check ids were not initialized");
  }

  if (queryVector === undefined) {
    throw new Error("Query embedding was not generated");
  }

  await assertCount(
    database,
    "parsed pages",
    "1",
    "SELECT count(*)::text AS count FROM parsed_pages WHERE document_version_id = $1 AND text_content LIKE $2",
    [documentVersionId, `%${expectedText}%`]
  );
  await assertCount(
    database,
    "chunks",
    "1",
    "SELECT count(*)::text AS count FROM chunks WHERE document_version_id = $1 AND text_content LIKE $2",
    [documentVersionId, `%${expectedText}%`]
  );
  await assertCount(
    database,
    "embedding records",
    "1",
    `
      SELECT count(*)::text AS count
      FROM embedding_records
      JOIN chunks ON chunks.id = embedding_records.chunk_id
      WHERE chunks.document_version_id = $1
        AND embedding_records.embedding_model = $2
        AND embedding_records.embedding_dimensions = 8
    `,
    [documentVersionId, embeddingModel.modelName]
  );
  await assertCount(
    database,
    "indexed document version",
    "1",
    "SELECT count(*)::text AS count FROM document_versions WHERE id = $1 AND status = 'indexed'",
    [documentVersionId]
  );

  const retrievedChunks = await exactVectorSearch(database, {
    tenantId,
    queryVector,
    embeddingModel: embeddingModel.modelName,
    limit: 3,
    classifications: ["internal"],
  });
  const firstRetrievedChunk = retrievedChunks[0];

  if (firstRetrievedChunk === undefined || firstRetrievedChunk.documentVersionId !== documentVersionId) {
    throw new Error("Exact vector retrieval did not return the indexed document version");
  }

  console.log(
    JSON.stringify({
      status: "ok",
      documentId,
      documentVersionId,
      extractResult,
      chunkResult,
      embeddingResult,
      retrievedChunkId: firstRetrievedChunk.chunkId,
      retrievalScore: firstRetrievedChunk.score,
    })
  );
} finally {
  if (documentId !== undefined) {
    await database.query("DELETE FROM documents WHERE id = $1", [documentId]);
  }

  await s3Client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
  await database.close();
  s3Client.destroy();
}
