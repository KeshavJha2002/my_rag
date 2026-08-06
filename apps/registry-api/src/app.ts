import Fastify, { type FastifyServerOptions, type FastifyInstance } from 'fastify'
import type { EmbeddingModel } from '@platform/embeddings'
import type { GenerationModel } from '@platform/generation'
import type { ObjectStore } from '@platform/object-store'
import type { Reranker } from '@platform/reranking'
import type { RetrievalDatabase } from '@platform/retrieval'
import { registerHealthRoutes, type HealthCheck } from './routes/health.js'
import { registerDocumentRoutes } from './routes/document.js'
import { registerQueryRoutes } from './routes/query.js'
import type { RegistryDatabase } from './services/register-document.js'
import type { Authenticator } from './auth/api-key.js'

export type BuildAppOptions = FastifyServerOptions & {
  shuttingDown?: () => boolean;
  logLevel?: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  dependencies?: {
	    database?: HealthCheck;
	    registryDatabase?: RegistryDatabase;
	    retrievalDatabase?: RetrievalDatabase;
	    objectStore?: ObjectStore;
	    authenticator?: Authenticator;
	    embeddingModel?: EmbeddingModel;
	    generationModel?: GenerationModel;
	    reranker?: Reranker;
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
          "apiKey",
          "xaiApiKey",
          "grokApiKey",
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
	  const queryRouteOptions = {
	    prefix: '/v1/query',
	    ...(dependencies?.retrievalDatabase !== undefined ? { database: dependencies.retrievalDatabase } : {}),
		    ...(dependencies?.authenticator !== undefined ? { authenticator: dependencies.authenticator } : {}),
		    ...(dependencies?.embeddingModel !== undefined ? { embeddingModel: dependencies.embeddingModel } : {}),
		    ...(dependencies?.generationModel !== undefined ? { generationModel: dependencies.generationModel } : {}),
		    ...(dependencies?.reranker !== undefined ? { reranker: dependencies.reranker } : {}),
		  };

	  app.register(registerQueryRoutes, queryRouteOptions)
	
	  return app;
	};
