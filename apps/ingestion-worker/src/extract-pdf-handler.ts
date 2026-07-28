import type { QueryResultRow } from "pg";
import type { IngestionJob, JobQueueClient } from "@platform/database/job-queue";
import type { ObjectStore } from "@platform/object-store";
import type { PdfParser } from "@platform/pdf";

type ExtractionDatabase = {
  query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>;
  transaction<T>(callback: (client: JobQueueClient) => Promise<T>): Promise<T>;
};

type DocumentVersionRow = QueryResultRow & {
  id: string;
  bucket: string;
  object_key: string;
  status: string;
};

export type ExtractPdfHandlerOptions = {
  database: ExtractionDatabase;
  objectStore: ObjectStore;
  pdfParser: PdfParser;
};

async function readStreamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

export function buildExtractPdfHandler(options: ExtractPdfHandlerOptions) {
  return async function handleExtractPdf(job: IngestionJob): Promise<void> {
    if (job.job_type !== "extract_pdf") {
      throw new Error(`Unsupported job type for PDF extraction: ${job.job_type}`);
    }

    const rows = await options.database.query<DocumentVersionRow>(
      `
        SELECT id, bucket, object_key, status
        FROM document_versions
        WHERE id = $1
      `,
      [job.document_version_id]
    );
    const documentVersion = rows[0];

    if (documentVersion === undefined) {
      throw new Error(`Document version not found for extraction job: ${job.document_version_id}`);
    }

    await options.database.query(
      `
        UPDATE document_versions
        SET status = 'extracting'
        WHERE id = $1
          AND status IN ('queued', 'extracting')
      `,
      [documentVersion.id]
    );

    const objectStream = await options.objectStore.getObjectStream({
      bucket: documentVersion.bucket,
      key: documentVersion.object_key,
    });
    const pdfBytes = await readStreamToBuffer(objectStream);
    const parsedDocument = await options.pdfParser.parse({
      data: pdfBytes,
    });

    await options.database.transaction(async (client) => {
      await client.query(
        `
          DELETE FROM parsed_pages
          WHERE document_version_id = $1
        `,
        [documentVersion.id]
      );

      for (const page of parsedDocument.pages) {
        await client.query(
          `
            INSERT INTO parsed_pages (
              document_version_id,
              page_number,
              parser_version,
              text_content
            )
            VALUES ($1, $2, $3, $4)
          `,
          [documentVersion.id, page.pageNumber, parsedDocument.parserVersion, page.text]
        );
      }

      await client.query(
        `
          UPDATE document_versions
          SET
            status = 'chunking',
            parser_version = $2
          WHERE id = $1
        `,
        [documentVersion.id, parsedDocument.parserVersion]
      );

      await client.query(
        `
          INSERT INTO ingestion_jobs (
            document_version_id,
            job_type,
            status,
            idempotency_key
          )
          VALUES ($1, 'chunk_document', 'pending', $2)
          ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [documentVersion.id, `chunk_document:${documentVersion.id}:${parsedDocument.parserVersion}`]
      );
    });
  };
}
