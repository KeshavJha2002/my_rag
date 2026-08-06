import { buildApp } from "./app.js";
import { loadConfig } from "@platform/config";
import { Database } from "@platform/database";
import { DeterministicEmbeddingModel } from "@platform/embeddings";
import {
  DeterministicGenerationModel,
  GrokChatCompletionsClient,
  ProviderGenerationModel,
  type GenerationModel,
} from "@platform/generation";
import { S3Client } from "@aws-sdk/client-s3";
import { S3ObjectStore } from "@platform/object-store/s3";
import { ApiKeyAuthenticator } from "./auth/api-key.js";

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
const authenticator = new ApiKeyAuthenticator(config.registryAuth);
const embeddingModel = new DeterministicEmbeddingModel({
  dimensions: 8,
});
function buildGenerationModel(): GenerationModel {
  if (config.generation.provider === "deterministic") {
    return new DeterministicGenerationModel();
  }

  return new ProviderGenerationModel({
    modelName: config.generation.grok.model,
    client: new GrokChatCompletionsClient({
      apiKey: config.generation.grok.apiKey,
      baseUrl: config.generation.grok.baseUrl,
    }),
    retryPolicy: {
      maxAttempts: config.generation.grok.retry.maxAttempts,
      baseDelayMs: config.generation.grok.retry.baseDelayMS,
      maxDelayMs: config.generation.grok.retry.maxDelayMS,
    },
  });
}
const generationModel = buildGenerationModel();

let shuttingDown = false;

const app = buildApp({
  shuttingDown: () => shuttingDown,
  logLevel: config.logLevel,
  readinessTimeoutMS: config.readinessTimeoutMS,
  dependencies: {
    database,
    registryDatabase: database,
    retrievalDatabase: database,
    objectStore,
    authenticator,
    embeddingModel,
    generationModel,
  },
});

async function start(): Promise<void> {
  try {
    await app.listen({
      host: config.host,
      port: config.port,
    });
  } catch (error) {
    app.log.fatal({ error }, "Failed to start registry API");
    process.exitCode = 1;
  }
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if(shuttingDown) {
    return;
  }

  shuttingDown = true;
  app.log.info({ signal }, "Graceful shutdown started");

  const forceExitTimer = setTimeout(() => {
    app.log.fatal("Graceful shutdown deadline exceeded");
    process.exit(1);
  }, config.shutdownTimeoutMS);

  forceExitTimer.unref();

  try {
    await app.close();
    await database.close();
    app.log.info("Graceful shutdown completed");
  } catch (error) {
    app.log.error({ error }, "Graceful shutdown failed");
    process.exitCode = 1;
  } finally {
    clearTimeout(forceExitTimer);
  }
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

void start();
