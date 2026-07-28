import { z } from "zod";

const LogLevelSchema = z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

const EnvironmentSchema = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: LogLevelSchema.default("info"),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1).default(10_000),
  READINESS_TIMEOUT_MS: z.coerce.number().int().min(1).default(500),
  INGESTION_POLL_INTERVAL_MS: z.coerce.number().int().min(1).default(1_000),
  DATABASE_URL: z.string().min(1).default("postgres://rag_user:local_password@localhost:5432/rag_platform"),
  OBJECT_STORE_ENDPOINT: z.url().default("http://localhost:8333"),
  OBJECT_STORE_REGION: z.string().min(1).default("us-east-1"),
  OBJECT_STORE_ACCESS_KEY_ID: z.string().min(1).default("local_access_key"),
  OBJECT_STORE_SECRET_ACCESS_KEY: z.string().min(1).default("local_secret_key"),
  OBJECT_STORE_HEALTH_BUCKET: z.string().min(1).default("documents"),
  OBJECT_STORE_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  REGISTRY_API_KEY: z.string().min(16).default("local_registry_api_key"),
  REGISTRY_TENANT_ID: z.uuid().default("55555555-5555-4555-8555-555555555555"),
  REGISTRY_ACTOR_ID: z.uuid().default("66666666-6666-4666-8666-666666666666"),
});

export type AppConfig = {
  host: string;
  port: number;
  logLevel: z.infer<typeof LogLevelSchema>;
  shutdownTimeoutMS: number;
  readinessTimeoutMS: number;
  ingestionPollIntervalMS: number;
  databaseUrl: string;
  objectStore: {
    endpoint: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    healthBucket: string;
    forcePathStyle: boolean;
  };
  registryAuth: {
    apiKey: string;
    tenantId: string;
    actorId: string;
  };
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvironmentSchema.parse(env);

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    shutdownTimeoutMS: parsed.SHUTDOWN_TIMEOUT_MS,
    readinessTimeoutMS: parsed.READINESS_TIMEOUT_MS,
    ingestionPollIntervalMS: parsed.INGESTION_POLL_INTERVAL_MS,
    databaseUrl: parsed.DATABASE_URL,
    objectStore: {
      endpoint: parsed.OBJECT_STORE_ENDPOINT,
      region: parsed.OBJECT_STORE_REGION,
      accessKeyId: parsed.OBJECT_STORE_ACCESS_KEY_ID,
      secretAccessKey: parsed.OBJECT_STORE_SECRET_ACCESS_KEY,
      healthBucket: parsed.OBJECT_STORE_HEALTH_BUCKET,
      forcePathStyle: parsed.OBJECT_STORE_FORCE_PATH_STYLE,
    },
    registryAuth: {
      apiKey: parsed.REGISTRY_API_KEY,
      tenantId: parsed.REGISTRY_TENANT_ID,
      actorId: parsed.REGISTRY_ACTOR_ID,
    },
  };
}
