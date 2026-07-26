import type { QueryResultRow } from "pg";

export const ingestionJobTypes = ["extract_pdf", "chunk_document", "embed_chunks", "delete_document"] as const;
export const ingestionJobStatuses = ["pending", "running", "completed", "failed", "dead_lettered"] as const;

export type IngestionJobType = (typeof ingestionJobTypes)[number];
export type IngestionJobStatus = (typeof ingestionJobStatuses)[number];

export type IngestionJob = QueryResultRow & {
  id: string;
  document_version_id: string;
  job_type: IngestionJobType;
  status: IngestionJobStatus;
  attempts: number;
  available_at: Date;
  locked_by: string | null;
  locked_at: Date | null;
  idempotency_key: string;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at: Date;
  completed_at: Date | null;
};

export type JobQueueClient = {
  query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
};

export type JobQueueDatabase = {
  transaction<T>(callback: (client: JobQueueClient) => Promise<T>): Promise<T>;
};

export type ClaimJobInput = {
  database: JobQueueDatabase;
  workerId: string;
  jobTypes: readonly IngestionJobType[];
};

export type CompleteJobInput = {
  database: JobQueueDatabase;
  jobId: string;
  workerId: string;
};

export type FailJobInput = {
  database: JobQueueDatabase;
  jobId: string;
  workerId: string;
  errorCode: string;
  errorMessage: string;
  maxAttempts: number;
  backoffSeconds: number;
};

export type RecoverStaleJobsInput = {
  database: JobQueueDatabase;
  staleAfterSeconds: number;
  maxAttempts: number;
};

type RecoveredCountRow = QueryResultRow & {
  recovered_count: string;
};

function assertNonEmptyJobTypes(jobTypes: readonly IngestionJobType[]): void {
  if (jobTypes.length === 0) {
    throw new Error("At least one job type is required");
  }
}

export async function claimNextIngestionJob(input: ClaimJobInput): Promise<IngestionJob | undefined> {
  assertNonEmptyJobTypes(input.jobTypes);

  return input.database.transaction(async (client) => {
    const result = await client.query<IngestionJob>(
      `
        WITH next_job AS (
          SELECT id
          FROM ingestion_jobs
          WHERE status = 'pending'
            AND available_at <= now()
            AND job_type = ANY($2::text[])
          ORDER BY available_at ASC, created_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ingestion_jobs AS job
        SET
          status = 'running',
          attempts = attempts + 1,
          locked_by = $1,
          locked_at = now(),
          last_error_code = NULL,
          last_error_message = NULL
        FROM next_job
        WHERE job.id = next_job.id
        RETURNING job.*
      `,
      [input.workerId, [...input.jobTypes]]
    );

    return result.rows[0];
  });
}

export async function completeIngestionJob(input: CompleteJobInput): Promise<IngestionJob | undefined> {
  return input.database.transaction(async (client) => {
    const result = await client.query<IngestionJob>(
      `
        UPDATE ingestion_jobs
        SET
          status = 'completed',
          locked_by = NULL,
          locked_at = NULL,
          completed_at = now()
        WHERE id = $1
          AND status = 'running'
          AND locked_by = $2
        RETURNING *
      `,
      [input.jobId, input.workerId]
    );

    return result.rows[0];
  });
}

export async function failIngestionJob(input: FailJobInput): Promise<IngestionJob | undefined> {
  return input.database.transaction(async (client) => {
    const result = await client.query<IngestionJob>(
      `
        UPDATE ingestion_jobs
        SET
          status = CASE
            WHEN attempts >= $3 THEN 'dead_lettered'
            ELSE 'pending'
          END,
          available_at = CASE
            WHEN attempts >= $3 THEN available_at
            ELSE now() + make_interval(secs => $4)
          END,
          locked_by = NULL,
          locked_at = NULL,
          last_error_code = $5,
          last_error_message = $6
        WHERE id = $1
          AND status = 'running'
          AND locked_by = $2
        RETURNING *
      `,
      [
        input.jobId,
        input.workerId,
        input.maxAttempts,
        input.backoffSeconds,
        input.errorCode,
        input.errorMessage,
      ]
    );

    return result.rows[0];
  });
}

export async function recoverStaleIngestionJobs(input: RecoverStaleJobsInput): Promise<number> {
  return input.database.transaction(async (client) => {
    const result = await client.query<RecoveredCountRow>(
      `
        WITH recovered AS (
          UPDATE ingestion_jobs
          SET
            status = CASE
              WHEN attempts >= $2 THEN 'dead_lettered'
              ELSE 'pending'
            END,
            locked_by = NULL,
            locked_at = NULL,
            last_error_code = 'stale_lease',
            last_error_message = 'Worker lease expired before job completion'
          WHERE status = 'running'
            AND locked_at < now() - make_interval(secs => $1)
          RETURNING id
        )
        SELECT count(*)::text AS recovered_count
        FROM recovered
      `,
      [input.staleAfterSeconds, input.maxAttempts]
    );
    const row = result.rows[0];

    if (row === undefined) {
      return 0;
    }

    return Number(row.recovered_count);
  });
}
