import { describe, expect, test } from "vitest";
import {
  claimNextIngestionJob,
  completeIngestionJob,
  failIngestionJob,
  recoverStaleIngestionJobs,
  type IngestionJob,
  type JobQueueClient,
  type JobQueueDatabase,
} from "./job-queue.js";

class FakeClient implements JobQueueClient {
  readonly calls: Array<{ text: string; values: unknown[] | undefined }> = [];
  rows: unknown[] = [];

  async query<T>(text: string, values?: unknown[]): Promise<{ rows: T[] }> {
    this.calls.push({ text, values });
    return { rows: this.rows as T[] };
  }
}

class FakeDatabase implements JobQueueDatabase {
  readonly client = new FakeClient();
  transactionCount = 0;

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

describe("job queue", () => {
  test("claims the next pending job with FOR UPDATE SKIP LOCKED", async () => {
    const database = new FakeDatabase();
    database.client.rows = [fakeJob()];

    await expect(
      claimNextIngestionJob({
        database,
        workerId: "worker-1",
        jobTypes: ["extract_pdf"],
      })
    ).resolves.toMatchObject({ id: "job-id" });

    expect(database.transactionCount).toBe(1);
    expect(database.client.calls[0]?.text).toContain("FOR UPDATE SKIP LOCKED");
    expect(database.client.calls[0]?.text).toContain("attempts = attempts + 1");
    expect(database.client.calls[0]?.values).toStrictEqual(["worker-1", ["extract_pdf"]]);
  });

  test("requires at least one job type when claiming", async () => {
    await expect(
      claimNextIngestionJob({
        database: new FakeDatabase(),
        workerId: "worker-1",
        jobTypes: [],
      })
    ).rejects.toThrow("At least one job type is required");
  });

  test("completes only jobs owned by the worker", async () => {
    const database = new FakeDatabase();
    database.client.rows = [fakeJob({ status: "completed", completed_at: new Date() })];

    await completeIngestionJob({
      database,
      jobId: "job-id",
      workerId: "worker-1",
    });

    expect(database.client.calls[0]?.text).toContain("status = 'completed'");
    expect(database.client.calls[0]?.text).toContain("locked_by = $2");
    expect(database.client.calls[0]?.values).toStrictEqual(["job-id", "worker-1"]);
  });

  test("fails jobs back to pending or dead-lettered based on attempts", async () => {
    const database = new FakeDatabase();
    database.client.rows = [fakeJob({ status: "pending" })];

    await failIngestionJob({
      database,
      jobId: "job-id",
      workerId: "worker-1",
      errorCode: "parse_error",
      errorMessage: "could not parse",
      maxAttempts: 3,
      backoffSeconds: 30,
    });

    expect(database.client.calls[0]?.text).toContain("WHEN attempts >= $3 THEN 'dead_lettered'");
    expect(database.client.calls[0]?.text).toContain("make_interval(secs => $4)");
    expect(database.client.calls[0]?.values).toStrictEqual([
      "job-id",
      "worker-1",
      3,
      30,
      "parse_error",
      "could not parse",
    ]);
  });

  test("recovers stale running jobs", async () => {
    const database = new FakeDatabase();
    database.client.rows = [{ recovered_count: "2" }];

    await expect(
      recoverStaleIngestionJobs({
        database,
        staleAfterSeconds: 300,
        maxAttempts: 3,
      })
    ).resolves.toBe(2);

    expect(database.client.calls[0]?.text).toContain("last_error_code = 'stale_lease'");
    expect(database.client.calls[0]?.text).toContain("locked_at < now() - make_interval");
    expect(database.client.calls[0]?.values).toStrictEqual([300, 3]);
  });
});
