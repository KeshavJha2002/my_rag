import { describe, expect, test, vi } from "vitest";
import { Readable } from "node:stream";
import type { ObjectStore } from "@platform/object-store";
import {
  DocumentAlreadyExistsError,
  ObjectNotPdfError,
  registerDocument,
  type RegisterDocumentInput,
  type RegistryDatabase,
  type RegistryTransactionClient,
} from "./register-document.js";

const validDocument: RegisterDocumentInput = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  logicalName: "security-handbook",
  classification: "internal",
  bucket: "documents",
  objectKey: "security-handbook.pdf",
  createdBy: "22222222-2222-4222-8222-222222222222",
};

function buildObjectStore(contentType = "application/pdf"): ObjectStore {
  return {
    headObject: vi.fn(async () => ({
      bucket: validDocument.bucket,
      key: validDocument.objectKey,
      contentLength: 1234,
      contentType,
      etag: "etag-1",
      versionId: "version-1",
      lastModified: new Date("2026-07-25T00:00:00.000Z"),
    })),
    getObjectStream: vi.fn(async () => Readable.from([])),
    listObjects: vi.fn(async () => ({ objects: [], nextCursor: undefined })),
    checkHealth: vi.fn(async () => {}),
  };
}

class FakeClient implements RegistryTransactionClient {
  readonly statements: string[] = [];

  async query<T>(text: string): Promise<{ rows: T[] }> {
    this.statements.push(text);

    if (text.includes("INSERT INTO documents")) {
      return { rows: [{ id: "document-id" } as T] };
    }

    if (text.includes("INSERT INTO document_versions")) {
      return { rows: [{ id: "document-version-id" } as T] };
    }

    if (text.includes("INSERT INTO ingestion_jobs")) {
      return { rows: [{ id: "ingestion-job-id" } as T] };
    }

    if (text.includes("INSERT INTO audit_events")) {
      return { rows: [{ id: "audit-event-id" } as T] };
    }

    return { rows: [] };
  }
}

class FakeDatabase implements RegistryDatabase {
  readonly client = new FakeClient();
  transactionCalls = 0;

  async transaction<T>(callback: (client: RegistryTransactionClient) => Promise<T>): Promise<T> {
    this.transactionCalls += 1;
    return callback(this.client);
  }
}

describe("registerDocument", () => {
  test("checks object metadata before opening the database transaction", async () => {
    const events: string[] = [];
    const objectStore = buildObjectStore();
    vi.mocked(objectStore.headObject).mockImplementation(async () => {
      events.push("headObject");
      return {
        bucket: validDocument.bucket,
        key: validDocument.objectKey,
        contentLength: 1234,
        contentType: "application/pdf",
        etag: "etag-1",
        versionId: "version-1",
        lastModified: undefined,
      };
    });
    const database = new FakeDatabase();
    const originalTransaction = database.transaction.bind(database);
    database.transaction = async (callback) => {
      events.push("transaction");
      return originalTransaction(callback);
    };

    await registerDocument({
      database,
      objectStore,
      document: validDocument,
    });

    expect(events).toStrictEqual(["headObject", "transaction"]);
  });

  test("creates document metadata, version, ACL grant, ingestion job, and audit event", async () => {
    const database = new FakeDatabase();
    const result = await registerDocument({
      database,
      objectStore: buildObjectStore(),
      document: validDocument,
    });

    expect(result).toStrictEqual({
      documentId: "document-id",
      documentVersionId: "document-version-id",
      ingestionJobId: "ingestion-job-id",
      auditEventId: "audit-event-id",
    });
    expect(database.client.statements.some((statement) => statement.includes("INSERT INTO document_acl_entries"))).toBe(
      true
    );
  });

  test("rejects non-PDF objects before opening a transaction", async () => {
    const database = new FakeDatabase();

    await expect(
      registerDocument({
        database,
        objectStore: buildObjectStore("text/plain"),
        document: validDocument,
      })
    ).rejects.toBeInstanceOf(ObjectNotPdfError);

    expect(database.transactionCalls).toBe(0);
  });

  test("turns document insert conflict into a domain error", async () => {
    class ConflictClient extends FakeClient {
      override async query<T>(text: string): Promise<{ rows: T[] }> {
        this.statements.push(text);

        if (text.includes("INSERT INTO documents")) {
          return { rows: [] };
        }

        return super.query<T>(text);
      }
    }

    const database: RegistryDatabase = {
      transaction: async (callback) => callback(new ConflictClient()),
    };

    await expect(
      registerDocument({
        database,
        objectStore: buildObjectStore(),
        document: validDocument,
      })
    ).rejects.toBeInstanceOf(DocumentAlreadyExistsError);
  });
});
