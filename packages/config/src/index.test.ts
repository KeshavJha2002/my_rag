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
      })
    ).toMatchObject({
      port: 4000,
      shutdownTimeoutMS: 2500,
      readinessTimeoutMS: 250,
      ingestionPollIntervalMS: 125,
      objectStore: {
        forcePathStyle: false,
      },
    });
  });

  test("rejects invalid log levels", () => {
    expect(() => loadConfig({ LOG_LEVEL: "verbose" })).toThrow();
  });
});
