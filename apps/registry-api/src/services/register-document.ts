import type { ObjectStore } from "@platform/object-store";
import type { QueryResultRow } from "pg";

export const classifications = ["public", "internal", "confidential", "restricted"] as const;

export type Classification = (typeof classifications)[number];

export type RegisterDocumentInput = {
  tenantId: string;
  logicalName: string;
  classification: Classification;
  bucket: string;
  objectKey: string;
  createdBy: string;
};

export type RegisterDocumentResult = {
  documentId: string;
  documentVersionId: string;
  ingestionJobId: string;
  auditEventId: string;
};

export type RegistryTransactionClient = {
  query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
};

export type RegistryDatabase = {
  transaction<T>(callback: (client: RegistryTransactionClient) => Promise<T>): Promise<T>;
};

type IdRow = QueryResultRow & {
  id: string;
};

export class DocumentAlreadyExistsError extends Error {
  constructor() {
    super("Document already exists");
  }
}

export class ObjectNotPdfError extends Error {
  constructor() {
    super("Object is not a PDF");
  }
}

function requireRow<T>(rows: T[], label: string): T {
  const row = rows[0];

  if (row === undefined) {
    throw new Error(`${label} returned no rows`);
  }

  return row;
}

function isPdfContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) {
    return false;
  }

  return contentType.split(";")[0]?.trim().toLowerCase() === "application/pdf";
}

export async function registerDocument(input: {
  database: RegistryDatabase;
  objectStore: ObjectStore;
  document: RegisterDocumentInput;
}): Promise<RegisterDocumentResult> {
  const objectMetadata = await input.objectStore.headObject({
    bucket: input.document.bucket,
    key: input.document.objectKey,
  });

  if (!isPdfContentType(objectMetadata.contentType)) {
    throw new ObjectNotPdfError();
  }

  return input.database.transaction(async (client) => {
    const documentRows = await client.query<IdRow>(
      `
        INSERT INTO documents (tenant_id, logical_name, classification, created_by)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (tenant_id, logical_name) DO NOTHING
        RETURNING id
      `,
      [
        input.document.tenantId,
        input.document.logicalName,
        input.document.classification,
        input.document.createdBy,
      ]
    );

    if (documentRows.rows.length === 0) {
      throw new DocumentAlreadyExistsError();
    }

    const document = requireRow(documentRows.rows, "document insert");

    const documentVersion = requireRow(
      (
        await client.query<IdRow>(
          `
            INSERT INTO document_versions (
              document_id,
              bucket,
              object_key,
              object_version,
              etag,
              size_bytes,
              mime_type,
              status
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued')
            RETURNING id
          `,
          [
            document.id,
            objectMetadata.bucket,
            objectMetadata.key,
            objectMetadata.versionId,
            objectMetadata.etag,
            objectMetadata.contentLength,
            objectMetadata.contentType,
          ]
        )
      ).rows,
      "document version insert"
    );

    await client.query(
      "UPDATE documents SET current_version_id = $1, updated_at = now() WHERE id = $2",
      [documentVersion.id, document.id]
    );

    await client.query(
      `
        INSERT INTO document_acl_entries (tenant_id, document_id, subject_id)
        VALUES ($1, $2, $3)
        ON CONFLICT (document_id, subject_id) DO NOTHING
      `,
      [input.document.tenantId, document.id, input.document.createdBy]
    );

    const ingestionJob = requireRow(
      (
        await client.query<IdRow>(
          `
            INSERT INTO ingestion_jobs (
              document_version_id,
              job_type,
              status,
              idempotency_key
            )
            VALUES ($1, 'extract_pdf', 'pending', $2)
            RETURNING id
          `,
          [documentVersion.id, `document-version:${documentVersion.id}:extract_pdf`]
        )
      ).rows,
      "ingestion job insert"
    );

    const auditEvent = requireRow(
      (
        await client.query<IdRow>(
          `
            INSERT INTO audit_events (
              tenant_id,
              actor_id,
              actor_type,
              action,
              resource_type,
              resource_id,
              metadata
            )
            VALUES ($1, $2, 'user', 'document.registered', 'document', $3, $4::jsonb)
            RETURNING id
          `,
          [
            input.document.tenantId,
            input.document.createdBy,
            document.id,
            JSON.stringify({
              documentVersionId: documentVersion.id,
              bucket: objectMetadata.bucket,
              objectKey: objectMetadata.key,
              etag: objectMetadata.etag,
              versionId: objectMetadata.versionId,
            }),
          ]
        )
      ).rows,
      "audit event insert"
    );

    return {
      documentId: document.id,
      documentVersionId: documentVersion.id,
      ingestionJobId: ingestionJob.id,
      auditEventId: auditEvent.id,
    };
  });
}
