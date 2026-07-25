import Fastify, { type FastifyServerOptions, type FastifyInstance } from 'fastify'
import { registerHealthRoutes, type HealthCheck } from './routes/health.js'
import { registerDocumentRoutes } from './routes/document.js'

export type BuildAppOptions = FastifyServerOptions & {
  shuttingDown?: () => boolean;
  logLevel?: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  dependencies?: {
    database?: HealthCheck;
  };
  readinessTimeoutMS?: number;
};

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const {
    shuttingDown,
    logLevel,
    logger,
    dependencies,
    readinessTimeoutMS,
    ...fastifyOptions
  } = options;

  const app = Fastify({
    logger: logger ?? {
      level: logLevel ?? "info",
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "password",
          "accessToken",
          "refreshToken",
        ],
        censor: "[REDACTED]",
      },
    },
    requestIdHeader: "x-request-id",
    ...fastifyOptions
  });

  app.decorate("isShuttingDown", shuttingDown ?? (() => false));
  const healthRouteOptions = {
    readinessTimeoutMS: readinessTimeoutMS ?? 500,
    ...(dependencies?.database !== undefined ? { database: dependencies.database } : {}),
  };

  app.register(registerHealthRoutes, healthRouteOptions);
  app.register(registerDocumentRoutes, {
    prefix: '/v1/documents'
  })

  return app;
};
