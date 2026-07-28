import { describe, expect, test, vi } from "vitest";
import type { EmbeddingModel } from "@platform/embeddings";
import type { IngestionJob, JobQueueClient } from "@platform/database/job-queue";
import { buildEmbedChunksHandler } from "./embed-chunks-handler.js";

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
  readonly chunks: Array<{
    id: string;
    chunk_index: number;
    text_content: string;
    text_sha256: string;
  }>;

  constructor(
    chunks: Array<{
      id: string;
      chunk_index: number;
      text_content: string;
      text_sha256: string;
    }>
  ) {
    this.chunks = chunks;
  }

  async query<T>(text: string, values?: unknown[]): Promise<T[]> {
    this.calls.push({ text, values });

    if (text.includes("FROM chunks")) {
      return this.chunks as T[];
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
    job_type: "embed_chunks",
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

describe("buildEmbedChunksHandler", () => {
  test("embeds chunks and persists vectors idempotently", async () => {
    const database = new FakeDatabase([
      {
        id: "chunk-1",
        chunk_index: 0,
        text_content: "first chunk",
        text_sha256: "a".repeat(64),
      },
    ]);
    const embeddingModel: EmbeddingModel = {
      modelName: "test-embedding-model",
      dimensions: 8,
      embed: vi.fn(async () => [
        {
          id: "chunk-1",
          vector: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
        },
      ]),
    };
    const handler = buildEmbedChunksHandler({
      database,
      embeddingModel,
    });

    await handler(fakeJob());

    expect(embeddingModel.embed).toHaveBeenCalledWith({
      items: [{ id: "chunk-1", text: "first chunk" }],
    });
    expect(database.transactionClient.calls[0]?.text).toContain("DELETE FROM embedding_records");
    expect(database.transactionClient.calls[1]?.text).toContain("INSERT INTO embedding_records");
    expect(database.transactionClient.calls[1]?.values).toStrictEqual([
      "chunk-1",
      "test-embedding-model",
      8,
      "[0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8]",
      "a".repeat(64),
    ]);
    expect(database.transactionClient.calls[2]?.text).toContain("status = 'indexed'");
  });

  test("fails when no chunks exist", async () => {
    const handler = buildEmbedChunksHandler({
      database: new FakeDatabase([]),
      embeddingModel: {
        modelName: "test-embedding-model",
        dimensions: 8,
        embed: vi.fn(),
      },
    });

    await expect(handler(fakeJob())).rejects.toThrow("No chunks found");
  });
});
