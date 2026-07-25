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
      databaseUrl: "postgres://rag_user:local_password@localhost:5432/rag_platform",
    });
  });

  test("coerces numeric environment variables", () => {
    expect(
      loadConfig({
        PORT: "4000",
        SHUTDOWN_TIMEOUT_MS: "2500",
        READINESS_TIMEOUT_MS: "250",
      })
    ).toMatchObject({
      port: 4000,
      shutdownTimeoutMS: 2500,
      readinessTimeoutMS: 250,
    });
  });

  test("rejects invalid log levels", () => {
    expect(() => loadConfig({ LOG_LEVEL: "verbose" })).toThrow();
  });
});
