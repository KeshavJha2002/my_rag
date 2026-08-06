import { describe, expect, test } from "vitest";
import { loadConfig } from "./index.js";

describe("loadConfig", () => {
  test("uses local development defaults", () => {
    expect(loadConfig({})).toStrictEqual({
      host: "0.0.0.0",
      port: 3000,
      logLevel: "info",
      shutdownTimeoutMS: 10_000,
      readinessTimeoutMS: 500,
      ingestionPollIntervalMS: 1_000,
      databaseUrl: "postgres://rag_user:local_password@localhost:5432/rag_platform",
      objectStore: {
        endpoint: "http://localhost:8333",
        region: "us-east-1",
        accessKeyId: "local_access_key",
        secretAccessKey: "local_secret_key",
        healthBucket: "documents",
        forcePathStyle: true,
      },
      registryAuth: {
        apiKey: "local_registry_api_key",
        tenantId: "55555555-5555-4555-8555-555555555555",
        actorId: "66666666-6666-4666-8666-666666666666",
      },
      generation: {
        provider: "deterministic",
        grok: {
          apiKey: "",
          baseUrl: "https://api.x.ai/v1",
          model: "grok-4.5",
          retry: {
            maxAttempts: 3,
            baseDelayMS: 250,
            maxDelayMS: 2_000,
          },
        },
      },
    });
  });

  test("coerces numeric environment variables", () => {
    expect(
      loadConfig({
        PORT: "4000",
        SHUTDOWN_TIMEOUT_MS: "2500",
        READINESS_TIMEOUT_MS: "250",
        INGESTION_POLL_INTERVAL_MS: "125",
        OBJECT_STORE_FORCE_PATH_STYLE: "false",
        GENERATION_PROVIDER: "grok",
        GROK_API_KEY: "xai-test-key",
        GROK_RETRY_MAX_ATTEMPTS: "4",
        GROK_RETRY_BASE_DELAY_MS: "100",
        GROK_RETRY_MAX_DELAY_MS: "1000",
      })
    ).toMatchObject({
      port: 4000,
      shutdownTimeoutMS: 2500,
      readinessTimeoutMS: 250,
      ingestionPollIntervalMS: 125,
      objectStore: {
        forcePathStyle: false,
      },
      generation: {
        provider: "grok",
        grok: {
          apiKey: "xai-test-key",
          retry: {
            maxAttempts: 4,
            baseDelayMS: 100,
            maxDelayMS: 1000,
          },
        },
      },
    });
  });

  test("rejects invalid log levels", () => {
    expect(() => loadConfig({ LOG_LEVEL: "verbose" })).toThrow();
  });

  test("requires a Grok API key when Grok generation is enabled", () => {
    expect(() => loadConfig({ GENERATION_PROVIDER: "grok" })).toThrow(/GROK_API_KEY/);
  });
});
