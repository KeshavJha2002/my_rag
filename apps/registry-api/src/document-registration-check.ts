import { S3Client, CreateBucketCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { loadConfig } from "@platform/config";
import { Database } from "@platform/database";
import { S3ObjectStore } from "@platform/object-store/s3";
import type { AddressInfo } from "node:net";
import { ApiKeyAuthenticator } from "./auth/api-key.js";
import { buildApp } from "./app.js";

type CountRow = {
  count: string;
};

type RegistrationResponse = {
  status: "registered";
  documentId: string;
  documentVersionId: string;
  ingestionJobId: string;
  auditEventId: string;
};

function requireAddressInfo(address: string | AddressInfo | null): AddressInfo {
  if (address === null || typeof address === "string") {
    throw new Error("Registry API did not bind to a TCP address");
  }

  return address;
}

async function retry<T>(label: string, callback: () => Promise<T>): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= 20; attempt += 1) {
    try {
      return await callback();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  throw new Error(`${label} failed after retries`, { cause: lastError });
}

async function ensureBucket(client: S3Client, bucket: string): Promise<void> {
  await retry("create object-store bucket", async () => {
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "BucketAlreadyOwnedByYou" || error.name === "BucketAlreadyExists")
      ) {
        return;
      }

      throw error;
    }
  });
}

async function assertOneRow(database: Database, label: string, sql: string, values: unknown[]): Promise<void> {
  const rows = await database.query<CountRow>(sql, values);
  const row = rows[0];

  if (row === undefined || row.count !== "1") {
    throw new Error(`${label} verification failed`);
  }
}

const config = loadConfig();
const database = new Database({
  connectionString: config.databaseUrl,
});
const s3Client = new S3Client({
  endpoint: config.objectStore.endpoint,
  region: config.objectStore.region,
  forcePathStyle: config.objectStore.forcePathStyle,
  credentials: {
    accessKeyId: config.objectStore.accessKeyId,
    secretAccessKey: config.objectStore.secretAccessKey,
  },
});
const objectStore = new S3ObjectStore({
  client: s3Client,
  healthCheckBucket: config.objectStore.healthBucket,
});
const authenticator = new ApiKeyAuthenticator(config.registryAuth);
const app = buildApp({
  logger: false,
  readinessTimeoutMS: config.readinessTimeoutMS,
  dependencies: {
    database,
    registryDatabase: database,
    objectStore,
    authenticator,
  },
});

const runId = `${Date.now()}`;
const tenantId = config.registryAuth.tenantId;
const logicalName = `e2e-registration-${runId}`;
const bucket = config.objectStore.healthBucket;
const objectKey = `${logicalName}.pdf`;

let documentId: string | undefined;

try {
  await ensureBucket(s3Client, bucket);
  await retry("put PDF object", async () => {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: Buffer.from("%PDF-1.4\n% e2e registration check\n"),
        ContentType: "application/pdf",
      })
    );
  });

  await app.listen({
    host: "127.0.0.1",
    port: 0,
  });

  const address = requireAddressInfo(app.server.address());
  const response = await fetch(`http://127.0.0.1:${address.port}/v1/documents`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.registryAuth.apiKey}`,
    },
    body: JSON.stringify({
      logicalName,
      classification: "internal",
      bucket,
      objectKey,
    }),
  });

  const body = (await response.json()) as RegistrationResponse;

  if (response.status !== 201) {
    throw new Error(`Expected 201 from document registration, got ${response.status}: ${JSON.stringify(body)}`);
  }

  documentId = body.documentId;

  await assertOneRow(
    database,
    "document",
    "SELECT count(*)::text AS count FROM documents WHERE id = $1 AND tenant_id = $2 AND logical_name = $3",
    [body.documentId, tenantId, logicalName]
  );
  await assertOneRow(
    database,
    "document version",
    "SELECT count(*)::text AS count FROM document_versions WHERE id = $1 AND document_id = $2 AND status = 'queued'",
    [body.documentVersionId, body.documentId]
  );
  await assertOneRow(
    database,
    "ingestion job",
    "SELECT count(*)::text AS count FROM ingestion_jobs WHERE id = $1 AND document_version_id = $2 AND status = 'pending'",
    [body.ingestionJobId, body.documentVersionId]
  );
  await assertOneRow(
    database,
    "audit event",
    "SELECT count(*)::text AS count FROM audit_events WHERE id = $1 AND resource_id = $2 AND action = 'document.registered'",
    [body.auditEventId, body.documentId]
  );

  console.log(
    JSON.stringify({
      status: "ok",
      documentId: body.documentId,
      documentVersionId: body.documentVersionId,
      ingestionJobId: body.ingestionJobId,
      auditEventId: body.auditEventId,
    })
  );
} finally {
  if (documentId !== undefined) {
    await database.query("DELETE FROM audit_events WHERE resource_id = $1", [documentId]);
    await database.query("DELETE FROM documents WHERE id = $1", [documentId]);
  }

  await app.close();
  await database.close();
}
