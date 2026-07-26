import type { FastifyPluginAsync } from 'fastify'
import { ObjectNotFoundError, type ObjectStore } from '@platform/object-store'
import { z } from 'zod'
import {
  AuthenticationError,
  type Authenticator,
} from '../auth/api-key.js'
import {
  classifications,
  DocumentAlreadyExistsError,
  ObjectNotPdfError,
  registerDocument,
  type RegistryDatabase,
} from '../services/register-document.js'

const RegisterDocumentBodySchema = z.object({
  logicalName: z.string().trim().min(1).max(512),
  classification: z.enum(classifications),
  bucket: z.string().trim().min(1).max(255),
  objectKey: z.string().trim().min(1).max(1024),
});

export type DocumentRouteOptions = {
  database?: RegistryDatabase;
  objectStore?: ObjectStore;
  authenticator?: Authenticator;
};

export const registerDocumentRoutes: FastifyPluginAsync<DocumentRouteOptions> = async (app, options) => {
  app.post('/', async (request, reply) => {
    if (options.database === undefined || options.objectStore === undefined || options.authenticator === undefined) {
      return reply.code(503).send({
        error: "service_unavailable",
        message: "Document registration dependencies are not configured",
      });
    }

    const parsedBody = RegisterDocumentBodySchema.safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        error: "invalid_request",
        issues: parsedBody.error.issues,
      });
    }

    try {
      const authContext = await options.authenticator.authenticate(request);
      const result = await registerDocument({
        database: options.database,
        objectStore: options.objectStore,
        document: {
          ...parsedBody.data,
          tenantId: authContext.tenantId,
          createdBy: authContext.actorId,
        },
      });

      return reply.code(201).send({
        status: "registered",
        ...result,
      });
    } catch (error) {
      if (error instanceof AuthenticationError) {
        return reply.code(401).send({
          error: "unauthorized",
          message: "Missing or invalid credentials",
        });
      }

      if (error instanceof DocumentAlreadyExistsError) {
        return reply.code(409).send({
          error: "document_already_exists",
          message: "A document with this tenantId and logicalName already exists",
        });
      }

      if (error instanceof ObjectNotPdfError) {
        return reply.code(415).send({
          error: "unsupported_media_type",
          message: "Only application/pdf objects can be registered",
        });
      }

      if (error instanceof ObjectNotFoundError) {
        return reply.code(404).send({
          error: "object_not_found",
          message: "The requested object was not found in object storage",
        });
      }

      request.log.error({ error }, "Document registration failed");

      return reply.code(500).send({
        error: "internal_server_error",
      });
    }
  });
};
