import { describe, expect, test, vi } from "vitest";
import type { DocumentChunker } from "@platform/chunking";
import type { IngestionJob, JobQueueClient } from "@platform/database/job-queue";
import { buildChunkDocumentHandler } from "./chunk-document-handler.js";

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
  readonly parsedPages: Array<{ page_number: number; text_content: string }>;

  constructor(parsedPages: Array<{ page_number: number; text_content: string }>) {
    this.parsedPages = parsedPages;
  }

  async query<T>(text: string, values?: unknown[]): Promise<T[]> {
    this.calls.push({ text, values });

    if (text.includes("FROM parsed_pages")) {
      return this.parsedPages as T[];
    }

    return [];
  }

  async transaction<T>(callback: (client: JobQueueClient) => Promise<T>): Promise<T> {
    return callback(this.transactionClient);
  }
}

function fakeJob(input?: Partial<IngestionJob>): IngestionJob {
  return {
    id: "job-id",
    document_version_id: "document-version-id",
    job_type: "chunk_document",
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

describe("buildChunkDocumentHandler", () => {
  test("chunks parsed pages and persists derived chunk rows idempotently", async () => {
    const database = new FakeDatabase([
      { page_number: 1, text_content: "first page" },
      { page_number: 2, text_content: "second page" },
    ]);
    const chunker: DocumentChunker = {
      chunk: vi.fn(() => ({
        chunkerVersion: "test-chunker@1",
        chunks: [
          {
            chunkIndex: 0,
            startPage: 1,
            endPage: 2,
            text: "first page second page",
            textSha256: "a".repeat(64),
          },
        ],
      })),
    };
    const handler = buildChunkDocumentHandler({
      database,
      chunker,
    });

    await handler(fakeJob());

    expect(chunker.chunk).toHaveBeenCalledWith({
      pages: [
        { pageNumber: 1, text: "first page" },
        { pageNumber: 2, text: "second page" },
      ],
    });
    expect(database.transactionClient.calls[0]?.text).toContain("DELETE FROM chunks");
    expect(database.transactionClient.calls[1]?.text).toContain("INSERT INTO chunks");
    expect(database.transactionClient.calls[2]?.text).toContain("status = 'embedding'");
    expect(database.transactionClient.calls[3]?.text).toContain("INSERT INTO ingestion_jobs");
    expect(database.transactionClient.calls[3]?.values).toStrictEqual([
      "document-version-id",
      "embed_chunks:document-version-id:test-chunker@1",
    ]);
  });

  test("fails when no parsed pages exist", async () => {
    const handler = buildChunkDocumentHandler({
      database: new FakeDatabase([]),
      chunker: {
        chunk: vi.fn(),
      },
    });

    await expect(handler(fakeJob())).rejects.toThrow("No parsed pages found");
  });
});
