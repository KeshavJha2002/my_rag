import Fastify, { type FastifyServerOptions, type FastifyInstance } from 'fastify'
import type { ObjectStore } from '@platform/object-store'
import { registerHealthRoutes, type HealthCheck } from './routes/health.js'
import { registerDocumentRoutes } from './routes/document.js'
import type { RegistryDatabase } from './services/register-document.js'
import type { Authenticator } from './auth/api-key.js'

export type BuildAppOptions = FastifyServerOptions & {
  shuttingDown?: () => boolean;
  logLevel?: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  dependencies?: {
    database?: HealthCheck;
    registryDatabase?: RegistryDatabase;
    objectStore?: ObjectStore;
    authenticator?: Authenticator;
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
  const documentRouteOptions = {
    prefix: '/v1/documents',
    ...(dependencies?.registryDatabase !== undefined ? { database: dependencies.registryDatabase } : {}),
    ...(dependencies?.objectStore !== undefined ? { objectStore: dependencies.objectStore } : {}),
    ...(dependencies?.authenticator !== undefined ? { authenticator: dependencies.authenticator } : {}),
  };

  app.register(registerDocumentRoutes, documentRouteOptions)

  return app;
};
