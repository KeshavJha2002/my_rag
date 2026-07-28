import { GetObjectCommand, HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { ObjectNotFoundError } from "./types.js";
import { S3ObjectStore } from "./s3-object-store.js";

function buildSender() {
  return {
    send: vi.fn(
      async (_command: GetObjectCommand | HeadBucketCommand | HeadObjectCommand | ListObjectsV2Command): Promise<unknown> =>
        ({})
    ),
  };
}

describe("S3ObjectStore", () => {
  test("maps HeadObject output to ObjectMetadata", async () => {
    const sender = buildSender();
    sender.send.mockResolvedValueOnce({
      ContentLength: 42,
      ContentType: "application/pdf",
      ETag: "\"etag-1\"",
      VersionId: "version-1",
      LastModified: new Date("2026-07-25T00:00:00.000Z"),
    });
    const store = new S3ObjectStore({
      client: sender,
      healthCheckBucket: "documents",
    });

    await expect(
      store.headObject({
        bucket: "documents",
        key: "handbook.pdf",
      })
    ).resolves.toStrictEqual({
      bucket: "documents",
      key: "handbook.pdf",
      contentLength: 42,
      contentType: "application/pdf",
      etag: "\"etag-1\"",
      versionId: "version-1",
      lastModified: new Date("2026-07-25T00:00:00.000Z"),
    });

    expect(sender.send).toHaveBeenCalledWith(expect.any(HeadObjectCommand));
  });

  test("maps S3 not found errors to ObjectNotFoundError", async () => {
    const sender = buildSender();
    const error = new Error("missing");
    error.name = "NoSuchKey";
    sender.send.mockRejectedValueOnce(error);
    const store = new S3ObjectStore({
      client: sender,
      healthCheckBucket: "documents",
    });

    await expect(
      store.headObject({
        bucket: "documents",
        key: "missing.pdf",
      })
    ).rejects.toBeInstanceOf(ObjectNotFoundError);
  });

  test("returns a readable stream for object body reads", async () => {
    const sender = buildSender();
    const body = Readable.from([Buffer.from("pdf bytes")]);
    sender.send.mockResolvedValueOnce({ Body: body });
    const store = new S3ObjectStore({
      client: sender,
      healthCheckBucket: "documents",
    });

    await expect(
      store.getObjectStream({
        bucket: "documents",
        key: "handbook.pdf",
      })
    ).resolves.toBe(body);

    expect(sender.send).toHaveBeenCalledWith(expect.any(GetObjectCommand));
  });

  test("maps get object not found errors to ObjectNotFoundError", async () => {
    const sender = buildSender();
    const error = new Error("missing");
    error.name = "NoSuchKey";
    sender.send.mockRejectedValueOnce(error);
    const store = new S3ObjectStore({
      client: sender,
      healthCheckBucket: "documents",
    });

    await expect(
      store.getObjectStream({
        bucket: "documents",
        key: "missing.pdf",
      })
    ).rejects.toBeInstanceOf(ObjectNotFoundError);
  });

  test("uses HeadBucket for health checks", async () => {
    const sender = buildSender();
    sender.send.mockResolvedValueOnce({});
    const store = new S3ObjectStore({
      client: sender,
      healthCheckBucket: "documents",
    });

    await store.checkHealth();

    expect(sender.send).toHaveBeenCalledWith(expect.any(HeadBucketCommand));
  });

  test("lists objects with pagination metadata", async () => {
    const sender = buildSender();
    sender.send.mockResolvedValueOnce({
      Contents: [
        {
          Key: "tenant-a/handbook.pdf",
          Size: 42,
          ETag: "\"etag-1\"",
          LastModified: new Date("2026-07-25T00:00:00.000Z"),
        },
        {
          Size: 12,
        },
      ],
      NextContinuationToken: "next-page",
    });
    const store = new S3ObjectStore({
      client: sender,
      healthCheckBucket: "documents",
    });

    await expect(
      store.listObjects({
        bucket: "documents",
        prefix: "tenant-a/",
        cursor: "cursor-1",
        maxKeys: 100,
      })
    ).resolves.toStrictEqual({
      objects: [
        {
          bucket: "documents",
          key: "tenant-a/handbook.pdf",
          contentLength: 42,
          etag: "\"etag-1\"",
          lastModified: new Date("2026-07-25T00:00:00.000Z"),
        },
      ],
      nextCursor: "next-page",
    });

    expect(sender.send).toHaveBeenCalledWith(expect.any(ListObjectsV2Command));
  });
});
