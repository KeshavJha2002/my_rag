import type { Readable } from "node:stream";

export type ObjectMetadata = {
  bucket: string;
  key: string;
  contentLength: number;
  contentType: string | undefined;
  etag: string | undefined;
  versionId: string | undefined;
  lastModified: Date | undefined;
};

export type ListedObject = {
  bucket: string;
  key: string;
  contentLength: number;
  etag: string | undefined;
  lastModified: Date | undefined;
};

export type ListObjectsResult = {
  objects: ListedObject[];
  nextCursor: string | undefined;
};

export class ObjectNotFoundError extends Error {
  constructor(input: { bucket: string; key: string }) {
    super(`Object not found: ${input.bucket}/${input.key}`);
  }
}

export interface ObjectStore {
  headObject(input: {
    bucket: string;
    key: string;
  }): Promise<ObjectMetadata>;

  getObjectStream(input: {
    bucket: string;
    key: string;
  }): Promise<Readable>;

  listObjects(input: {
    bucket: string;
    prefix?: string;
    cursor?: string;
    maxKeys?: number;
  }): Promise<ListObjectsResult>;

  checkHealth(): Promise<void>;
}
