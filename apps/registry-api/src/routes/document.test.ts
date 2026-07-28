import { describe, expect, test } from "vitest";
import { Readable } from "node:stream";
import { ObjectNotFoundError, type ObjectStore } from "@platform/object-store";
import { buildApp } from "../app.js";
import { AuthenticationError, type Authenticator } from "../auth/api-key.js";
import type { RegistryDatabase, RegistryTransactionClient } from "../services/register-document.js";

const validBody = {
  logicalName: "security-handbook",
  classification: "internal",
  bucket: "documents",
  objectKey: "security-handbook.pdf",
};

const authHeader = {
  authorization: "Bearer local_registry_api_key",
};

function buildObjectStore(contentType = "application/pdf"): ObjectStore {
  return {
    headObject: async () => ({
      bucket: validBody.bucket,
      key: validBody.objectKey,
      contentLength: 1234,
      contentType,
      etag: "etag-1",
      versionId: "version-1",
      lastModified: undefined,
    }),
    getObjectStream: async () => Readable.from([]),
    listObjects: async () => ({ objects: [], nextCursor: undefined }),
    checkHealth: async () => {},
  };
}

function buildDatabase(): RegistryDatabase & { checkHealth(): Promise<void> } {
  let nextId = 0;
  const client: RegistryTransactionClient = {
    query: async <T,>(text: string): Promise<{ rows: T[] }> => {
      if (text.includes("INSERT INTO documents")) {
        nextId += 1;
        return { rows: [{ id: `id-${nextId}` } as T] };
      }

      if (text.includes("INSERT INTO document_versions")) {
        nextId += 1;
        return { rows: [{ id: `id-${nextId}` } as T] };
      }

      if (text.includes("INSERT INTO ingestion_jobs")) {
        nextId += 1;
        return { rows: [{ id: `id-${nextId}` } as T] };
      }

      if (text.includes("INSERT INTO audit_events")) {
        nextId += 1;
        return { rows: [{ id: `id-${nextId}` } as T] };
      }

      return { rows: [] };
    },
  };

  return {
    checkHealth: async () => {},
    transaction: async (callback) => callback(client),
  };
}

function buildAuthenticator(): Authenticator {
  return {
    authenticate: async () => ({
      tenantId: "11111111-1111-4111-8111-111111111111",
      actorId: "22222222-2222-4222-8222-222222222222",
    }),
  };
}

function buildDependencies(input?: {
  objectStore?: ObjectStore;
  authenticator?: Authenticator;
}) {
  return {
    registryDatabase: buildDatabase(),
    objectStore: input?.objectStore ?? buildObjectStore(),
    authenticator: input?.authenticator ?? buildAuthenticator(),
  };
}

describe("document routes", () => {
  test("returns unavailable when registration dependencies are missing", async () => {
    const app = buildApp({ logger: false });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/documents",
        headers: authHeader,
        payload: validBody,
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: "service_unavailable" });
    } finally {
      await app.close();
    }
  });

  test("validates request bodies", async () => {
    const app = buildApp({
      logger: false,
      dependencies: buildDependencies(),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/documents",
        headers: authHeader,
        payload: {
          ...validBody,
          classification: "secret",
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: "invalid_request" });
    } finally {
      await app.close();
    }
  });

  test("rejects missing credentials", async () => {
    const app = buildApp({
      logger: false,
      dependencies: buildDependencies({
        authenticator: {
          authenticate: async () => {
            throw new AuthenticationError();
          },
        },
      }),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/documents",
        payload: validBody,
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ error: "unauthorized" });
    } finally {
      await app.close();
    }
  });

  test("registers an existing PDF object", async () => {
    const app = buildApp({
      logger: false,
      dependencies: buildDependencies(),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/documents",
        headers: authHeader,
        payload: validBody,
      });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toStrictEqual({
        status: "registered",
        documentId: "id-1",
        documentVersionId: "id-2",
        ingestionJobId: "id-3",
        auditEventId: "id-4",
      });
    } finally {
      await app.close();
    }
  });

  test("rejects non-PDF objects", async () => {
    const app = buildApp({
      logger: false,
      dependencies: buildDependencies({
        objectStore: buildObjectStore("text/plain"),
      }),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/documents",
        headers: authHeader,
        payload: validBody,
      });

      expect(response.statusCode).toBe(415);
      expect(response.json()).toMatchObject({ error: "unsupported_media_type" });
    } finally {
      await app.close();
    }
  });

  test("returns not found when the object store cannot find the object", async () => {
    const app = buildApp({
      logger: false,
      dependencies: buildDependencies({
        objectStore: {
          headObject: async () => {
            throw new ObjectNotFoundError({
              bucket: validBody.bucket,
              key: validBody.objectKey,
            });
          },
          getObjectStream: async () => Readable.from([]),
          listObjects: async () => ({ objects: [], nextCursor: undefined }),
          checkHealth: async () => {},
        },
      }),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/documents",
        headers: authHeader,
        payload: validBody,
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: "object_not_found" });
    } finally {
      await app.close();
    }
  });
});
