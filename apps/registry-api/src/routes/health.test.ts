import { describe, expect, test, vi } from "vitest";
import { buildApp } from "../app.js";

describe("health routes", () => {
  test("liveness returns ok without checking external services", async () => {
    const app = buildApp({ logger: false });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/live",
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ status: "ok" });
    } finally {
      await app.close();
    }
  });

  test("readiness returns ready while accepting traffic", async () => {
    const app = buildApp({ logger: false });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "ready",
        checks: {},
      });
    } finally {
      await app.close();
    }
  });

  test("readiness returns unavailable during shutdown", async () => {
    const app = buildApp({
      logger: false,
      shuttingDown: () => true,
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toStrictEqual({
        status: "not_ready",
        reason: "shutting_down",
      });
    } finally {
      await app.close();
    }
  });

  test("readiness checks the database dependency", async () => {
    const database = {
      checkHealth: vi.fn(async () => {}),
    };
    const app = buildApp({
      logger: false,
      dependencies: { database },
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "ready",
        checks: {
          database: { status: "ok" },
        },
      });
      expect(database.checkHealth).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  test("liveness does not check the database dependency", async () => {
    const database = {
      checkHealth: vi.fn(async () => {
        throw new Error("database should not be checked");
      }),
    };
    const app = buildApp({
      logger: false,
      dependencies: { database },
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/live",
      });

      expect(response.statusCode).toBe(200);
      expect(database.checkHealth).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  test("readiness returns unavailable when the database check fails", async () => {
    const app = buildApp({
      logger: false,
      dependencies: {
        database: {
          checkHealth: async () => {
            throw new Error("connection refused");
          },
        },
      },
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({
        status: "not_ready",
        checks: {
          database: {
            status: "unhealthy",
            reason: "failed",
          },
        },
      });
    } finally {
      await app.close();
    }
  });

  test("readiness returns unavailable when the database check times out", async () => {
    const app = buildApp({
      logger: false,
      readinessTimeoutMS: 1,
      dependencies: {
        database: {
          checkHealth: () => new Promise(() => {}),
        },
      },
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({
        status: "not_ready",
        checks: {
          database: {
            status: "unhealthy",
            reason: "timeout",
          },
        },
      });
    } finally {
      await app.close();
    }
  });
});
