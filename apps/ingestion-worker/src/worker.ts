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

export type WorkerSleep = (delayMs: number) => Promise<void>;

export type RunLoopOptions = {
  pollIntervalMs: number;
  shouldStop: () => boolean;
  sleep?: WorkerSleep;
  onResult?: (result: RunOnceResult) => void | Promise<void>;
};

export type RunLoopResult = {
  iterations: number;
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

  async runUntilStopped(options: RunLoopOptions): Promise<RunLoopResult> {
    if (!Number.isInteger(options.pollIntervalMs) || options.pollIntervalMs < 1) {
      throw new Error("pollIntervalMs must be a positive integer");
    }

    const sleep = options.sleep ?? defaultSleep;
    let iterations = 0;

    while (!options.shouldStop()) {
      const result = await this.runOnce();
      iterations += 1;
      await options.onResult?.(result);

      if (result.status === "idle" && !options.shouldStop()) {
        await sleep(options.pollIntervalMs);
      }
    }

    return { iterations };
  }
}

function defaultSleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}
