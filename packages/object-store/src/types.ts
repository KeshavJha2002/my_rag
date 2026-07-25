export type ObjectMetadata = {
  bucket: string;
  key: string;
  contentLength: number;
  contentType: string | undefined;
  etag: string | undefined;
  versionId: string | undefined;
  lastModified: Date | undefined;
};

export interface ObjectStore {
  headObject(input: {
    bucket: string;
    key: string;
  }): Promise<ObjectMetadata>;

  checkHealth(): Promise<void>;
}