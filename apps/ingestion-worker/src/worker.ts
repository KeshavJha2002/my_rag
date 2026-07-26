import {
  claimNextIngestionJob,
  completeIngestionJob,
  failIngestionJob,
  type IngestionJob,
  type IngestionJobType,
  type JobQueueDatabase,
} from "@platform/database/job-queue";

export type IngestionJobHandler = (job: IngestionJob) => Promise<void>;

export type IngestionWorkerOptions = {
  database: JobQueueDatabase;
  workerId: string;
  jobTypes: readonly IngestionJobType[];
  handler: IngestionJobHandler;
  maxAttempts: number;
  backoffSeconds: number;
};

export type RunOnceResult =
  | {
      status: "idle";
    }
  | {
      status: "completed";
      jobId: string;
    }
  | {
      status: "failed";
      jobId: string;
    };

export class IngestionWorker {
  private readonly options: IngestionWorkerOptions;

  constructor(options: IngestionWorkerOptions) {
    this.options = options;
  }

  async runOnce(): Promise<RunOnceResult> {
    const job = await claimNextIngestionJob({
      database: this.options.database,
      workerId: this.options.workerId,
      jobTypes: this.options.jobTypes,
    });

    if (job === undefined) {
      return { status: "idle" };
    }

    try {
      await this.options.handler(job);
      await completeIngestionJob({
        database: this.options.database,
        jobId: job.id,
        workerId: this.options.workerId,
      });

      return {
        status: "completed",
        jobId: job.id,
      };
    } catch (error) {
      await failIngestionJob({
        database: this.options.database,
        jobId: job.id,
        workerId: this.options.workerId,
        errorCode: "handler_failed",
        errorMessage: error instanceof Error ? error.message : "Unknown ingestion error",
        maxAttempts: this.options.maxAttempts,
        backoffSeconds: this.options.backoffSeconds,
      });

      return {
        status: "failed",
        jobId: job.id,
      };
    }
  }
}
