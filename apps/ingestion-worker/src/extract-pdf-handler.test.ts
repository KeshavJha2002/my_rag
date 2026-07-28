import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import type { IngestionJob, JobQueueClient } from "@platform/database/job-queue";
import type { ObjectMetadata, ObjectStore } from "@platform/object-store";
import type { PdfParser } from "@platform/pdf";
import { buildExtractPdfHandler } from "./extract-pdf-handler.js";

class FakeClient implements JobQueueClient {
  readonly calls: Array<{ text: string; values: unknown[] | undefined }> = [];

  async query<T>(text: string, values?: unknown[]): Promise<{ rows: T[] }> {
    this.calls.push({ text, values });
    return { rows: [] };
  }
}

class FakeDatabase {
  readonly transactionClient = new FakeClient();
  readonly calls: Array<{ text: string; values: unknown[] | undefined }> = [];
  transactionCount = 0;

  async query<T>(text: string, values?: unknown[]): Promise<T[]> {
    this.calls.push({ text, values });

    if (text.includes("FROM document_versions")) {
      return [
        {
          id: "document-version-id",
          bucket: "documents",
          object_key: "handbook.pdf",
          status: "queued",
        } as T,
      ];
    }

    return [];
  }

  async transaction<T>(callback: (client: JobQueueClient) => Promise<T>): Promise<T> {
    this.transactionCount += 1;
    return callback(this.transactionClient);
  }
}

function fakeJob(input?: Partial<IngestionJob>): IngestionJob {
  return {
    id: "job-id",
    document_version_id: "document-version-id",
    job_type: "extract_pdf",
    status: "running",
    attempts: 1,
    available_at: new Date("2026-07-26T00:00:00.000Z"),
    locked_by: "worker-1",
    locked_at: new Date("2026-07-26T00:00:00.000Z"),
    idempotency_key: "job-key",
    last_error_code: null,
    last_error_message: null,
    created_at: new Date("2026-07-26T00:00:00.000Z"),
    completed_at: null,
    ...input,
  };
}

function fakeObjectStore(): ObjectStore {
  return {
    async headObject(): Promise<ObjectMetadata> {
      throw new Error("not used");
    },
    async getObjectStream() {
      return Readable.from([Buffer.from("pdf bytes")]);
    },
    async listObjects() {
      return { objects: [], nextCursor: undefined };
    },
    async checkHealth() {},
  };
}

describe("buildExtractPdfHandler", () => {
  test("loads the object, parses pages, and persists derived page rows idempotently", async () => {
    const database = new FakeDatabase();
    const pdfParser: PdfParser = {
      parse: vi.fn(async () => ({
        parserVersion: "test-parser@1",
        pageCount: 2,
        pages: [
          { pageNumber: 1, text: "first page" },
          { pageNumber: 2, text: "second page" },
        ],
      })),
    };
    const handler = buildExtractPdfHandler({
      database,
      objectStore: fakeObjectStore(),
      pdfParser,
    });

    await handler(fakeJob());

    expect(pdfParser.parse).toHaveBeenCalledWith({
      data: Buffer.from("pdf bytes"),
    });
    expect(database.calls[0]?.text).toContain("FROM document_versions");
    expect(database.calls[1]?.text).toContain("status = 'extracting'");
    expect(database.transactionCount).toBe(1);
    expect(database.transactionClient.calls[0]?.text).toContain("DELETE FROM parsed_pages");
    expect(database.transactionClient.calls[1]?.text).toContain("INSERT INTO parsed_pages");
    expect(database.transactionClient.calls[2]?.text).toContain("INSERT INTO parsed_pages");
    expect(database.transactionClient.calls[3]?.text).toContain("status = 'chunking'");
    expect(database.transactionClient.calls[3]?.values).toStrictEqual([
      "document-version-id",
      "test-parser@1",
    ]);
    expect(database.transactionClient.calls[4]?.text).toContain("INSERT INTO ingestion_jobs");
    expect(database.transactionClient.calls[4]?.values).toStrictEqual([
      "document-version-id",
      "chunk_document:document-version-id:test-parser@1",
    ]);
  });

  test("rejects non-extract_pdf jobs", async () => {
    const handler = buildExtractPdfHandler({
      database: new FakeDatabase(),
      objectStore: fakeObjectStore(),
      pdfParser: {
        parse: vi.fn(),
      },
    });

    await expect(handler(fakeJob({ job_type: "chunk_document" }))).rejects.toThrow(
      "Unsupported job type"
    );
  });
});
