import type { FastifyPluginAsync } from 'fastify'

export type HealthCheck = {
  checkHealth(): Promise<void>;
};

export type HealthRouteOptions = {
  database?: HealthCheck;
  readinessTimeoutMS: number;
};

type DependencyCheckResult = {
  status: "ok" | "unhealthy";
  reason?: "failed" | "timeout";
};

const timeoutSymbol = Symbol("readiness_timeout");

async function checkWithTimeout(
  check: () => Promise<void>,
  timeoutMS: number
): Promise<DependencyCheckResult> {
  let timeout: NodeJS.Timeout | undefined;

  try {
    const result = await Promise.race([
      check().then(() => "ok" as const),
      new Promise<typeof timeoutSymbol>((resolve) => {
        timeout = setTimeout(() => resolve(timeoutSymbol), timeoutMS);
      }),
    ]);

    if (result === timeoutSymbol) {
      return { status: "unhealthy", reason: "timeout" };
    }

    return { status: "ok" };
  } catch {
    return { status: "unhealthy", reason: "failed" };
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

export const registerHealthRoutes: FastifyPluginAsync<HealthRouteOptions> = async (app, options) => {
  app.get('/health/live', async () => {
    return {
      status: "ok",
      timestamp: new Date().toISOString()
    };
  });

  app.get('/health/ready', async (_request, reply) => {
    if(app.isShuttingDown()) {
      return reply.code(503).send({
        status: "not_ready",
        reason: "shutting_down"
      });
    }

    const checks: Record<string, DependencyCheckResult> = {};

    if (options.database !== undefined) {
      checks.database = await checkWithTimeout(
        () => options.database!.checkHealth(),
        options.readinessTimeoutMS
      );
    }

    const unhealthy = Object.values(checks).some((check) => check.status !== "ok");

    if (unhealthy) {
      return reply.code(503).send({
        status: "not_ready",
        checks,
        timestamp: new Date().toISOString(),
      });
    }

    return {
      status: "ready",
      checks,
      timestamp: new Date().toISOString(),
    }
  })
};
