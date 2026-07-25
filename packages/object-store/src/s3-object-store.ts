import {
  HeadBucketCommand,
  HeadObjectCommand,
  NotFound,
  S3ServiceException,
  type HeadObjectCommandOutput,
} from "@aws-sdk/client-s3";
import { ObjectNotFoundError, type ObjectMetadata, type ObjectStore } from "./types.js";

export type S3CommandSender = {
  send(command: HeadObjectCommand | HeadBucketCommand): Promise<HeadObjectCommandOutput | unknown>;
};

export type S3ObjectStoreOptions = {
  client: S3CommandSender;
  healthCheckBucket: string;
};

function isNotFoundError(error: unknown): boolean {
  if (error instanceof ObjectNotFoundError) {
    return true;
  }

  if (error instanceof NotFound) {
    return true;
  }

  if (error instanceof S3ServiceException) {
    return error.$metadata.httpStatusCode === 404 || error.name === "NoSuchKey";
  }

  if (error instanceof Error) {
    return error.name === "NotFound" || error.name === "NoSuchKey";
  }

  return false;
}

export class S3ObjectStore implements ObjectStore {
  private readonly client: S3CommandSender;
  private readonly healthCheckBucket: string;

  constructor(options: S3ObjectStoreOptions) {
    this.client = options.client;
    this.healthCheckBucket = options.healthCheckBucket;
  }

  async headObject(input: { bucket: string; key: string }): Promise<ObjectMetadata> {
    try {
      const output = await this.client.send(
        new HeadObjectCommand({
          Bucket: input.bucket,
          Key: input.key,
        })
      );

      const headOutput = output as HeadObjectCommandOutput;

      return {
        bucket: input.bucket,
        key: input.key,
        contentLength: headOutput.ContentLength ?? 0,
        contentType: headOutput.ContentType,
        etag: headOutput.ETag,
        versionId: headOutput.VersionId,
        lastModified: headOutput.LastModified,
      };
    } catch (error) {
      if (isNotFoundError(error)) {
        throw new ObjectNotFoundError(input);
      }

      throw error;
    }
  }

  async checkHealth(): Promise<void> {
    await this.client.send(
      new HeadBucketCommand({
        Bucket: this.healthCheckBucket,
      })
    );
  }
}
