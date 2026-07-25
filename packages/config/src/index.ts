import { z } from "zod";

const LogLevelSchema = z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

const EnvironmentSchema = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: LogLevelSchema.default("info"),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1).default(10_000),
  READINESS_TIMEOUT_MS: z.coerce.number().int().min(1).default(500),
  DATABASE_URL: z.string().min(1).default("postgres://rag_user:local_password@localhost:5432/rag_platform"),
});

export type AppConfig = {
  host: string;
  port: number;
  logLevel: z.infer<typeof LogLevelSchema>;
  shutdownTimeoutMS: number;
  readinessTimeoutMS: number;
  databaseUrl: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvironmentSchema.parse(env);

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    shutdownTimeoutMS: parsed.SHUTDOWN_TIMEOUT_MS,
    readinessTimeoutMS: parsed.READINESS_TIMEOUT_MS,
    databaseUrl: parsed.DATABASE_URL,
  };
}
