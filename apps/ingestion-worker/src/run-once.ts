import { S3Client } from "@aws-sdk/client-s3";
import { loadConfig } from "@platform/config";
import { Database } from "@platform/database";
import { S3ObjectStore } from "@platform/object-store/s3";
import { PdfJsParser } from "@platform/pdf";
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
const worker = new IngestionWorker({
  database,
  workerId: `extract-pdf-${process.pid}`,
  jobTypes: ["extract_pdf"],
  handler: buildExtractPdfHandler({
    database,
    objectStore,
    pdfParser,
  }),
  maxAttempts: 3,
  backoffSeconds: 30,
});

try {
  const result = await worker.runOnce();
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await database.close();
  s3Client.destroy();
}
