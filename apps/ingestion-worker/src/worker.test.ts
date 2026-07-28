import { describe, expect, test, vi } from "vitest";
import type { IngestionJob, JobQueueClient, JobQueueDatabase } from "@platform/database/job-queue";
import { IngestionWorker } from "./worker.js";

class FakeClient implements JobQueueClient {
  private readonly queuedRows: unknown[][];
  readonly calls: Array<{ text: string; values: unknown[] | undefined }> = [];

  constructor(queuedRows: unknown[][]) {
    this.queuedRows = queuedRows;
  }

  async query<T>(text: string, values?: unknown[]): Promise<{ rows: T[] }> {
    this.calls.push({ text, values });
    const rows = this.queuedRows.shift() ?? [];
    return { rows: rows as T[] };
  }
}

class FakeDatabase implements JobQueueDatabase {
  readonly client: FakeClient;
  transactionCount = 0;

  constructor(queuedRows: unknown[][]) {
    this.client = new FakeClient(queuedRows);
  }

  async transaction<T>(callback: (client: JobQueueClient) => Promise<T>): Promise<T> {
    this.transactionCount += 1;
    return callback(this.client);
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

describe("IngestionWorker", () => {
  test("returns idle when no job is available", async () => {
    const worker = new IngestionWorker({
      database: new FakeDatabase([[]]),
      workerId: "worker-1",
      jobTypes: ["extract_pdf"],
      handler: vi.fn(async () => {}),
      maxAttempts: 3,
      backoffSeconds: 30,
    });

    await expect(worker.runOnce()).resolves.toStrictEqual({ status: "idle" });
  });

  test("handles and completes a claimed job", async () => {
    const handler = vi.fn(async () => {});
    const database = new FakeDatabase([[fakeJob()], [fakeJob({ status: "completed" })]]);
    const worker = new IngestionWorker({
      database,
      workerId: "worker-1",
      jobTypes: ["extract_pdf"],
      handler,
      maxAttempts: 3,
      backoffSeconds: 30,
    });

    await expect(worker.runOnce()).resolves.toStrictEqual({
      status: "completed",
      jobId: "job-id",
    });

    expect(handler).toHaveBeenCalledOnce();
    expect(database.transactionCount).toBe(2);
    expect(database.client.calls[1]?.text).toContain("status = 'completed'");
  });

  test("fails a job when the handler throws", async () => {
    const database = new FakeDatabase([[fakeJob()], [fakeJob({ status: "pending" })]]);
    const worker = new IngestionWorker({
      database,
      workerId: "worker-1",
      jobTypes: ["extract_pdf"],
      handler: async () => {
        throw new Error("parse failed");
      },
      maxAttempts: 3,
      backoffSeconds: 30,
    });

    await expect(worker.runOnce()).resolves.toStrictEqual({
      status: "failed",
      jobId: "job-id",
    });

    expect(database.transactionCount).toBe(2);
    expect(database.client.calls[1]?.text).toContain("last_error_code = $5");
    expect(database.client.calls[1]?.values).toContain("parse failed");
  });

  test("polls again after idle results until stopped", async () => {
    let stop = false;
    const sleep = vi.fn(async () => {
      stop = true;
    });
    const worker = new IngestionWorker({
      database: new FakeDatabase([[]]),
      workerId: "worker-1",
      jobTypes: ["extract_pdf"],
      handler: vi.fn(async () => {}),
      maxAttempts: 3,
      backoffSeconds: 30,
    });

    await expect(
      worker.runUntilStopped({
        pollIntervalMs: 25,
        shouldStop: () => stop,
        sleep,
      })
    ).resolves.toStrictEqual({ iterations: 1 });

    expect(sleep).toHaveBeenCalledWith(25);
  });

  test("does not sleep after non-idle results", async () => {
    let resultCount = 0;
    const sleep = vi.fn(async () => {});
    const worker = new IngestionWorker({
      database: new FakeDatabase([[fakeJob()], [fakeJob({ status: "completed" })]]),
      workerId: "worker-1",
      jobTypes: ["extract_pdf"],
      handler: vi.fn(async () => {}),
      maxAttempts: 3,
      backoffSeconds: 30,
    });

    await expect(
      worker.runUntilStopped({
        pollIntervalMs: 25,
        shouldStop: () => resultCount >= 1,
        sleep,
        onResult: () => {
          resultCount += 1;
        },
      })
    ).resolves.toStrictEqual({ iterations: 1 });

    expect(sleep).not.toHaveBeenCalled();
  });
});
