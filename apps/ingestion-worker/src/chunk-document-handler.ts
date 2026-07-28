import type { QueryResultRow } from "pg";
import type { DocumentChunker } from "@platform/chunking";
import type { IngestionJob, JobQueueClient } from "@platform/database/job-queue";

type ChunkingDatabase = {
  query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>;
  transaction<T>(callback: (client: JobQueueClient) => Promise<T>): Promise<T>;
};

type ParsedPageRow = QueryResultRow & {
  page_number: number;
  text_content: string;
};

export type ChunkDocumentHandlerOptions = {
  database: ChunkingDatabase;
  chunker: DocumentChunker;
};

export function buildChunkDocumentHandler(options: ChunkDocumentHandlerOptions) {
  return async function handleChunkDocument(job: IngestionJob): Promise<void> {
    if (job.job_type !== "chunk_document") {
      throw new Error(`Unsupported job type for document chunking: ${job.job_type}`);
    }

    const pages = await options.database.query<ParsedPageRow>(
      `
        SELECT page_number, text_content
        FROM parsed_pages
        WHERE document_version_id = $1
        ORDER BY page_number ASC
      `,
      [job.document_version_id]
    );

    if (pages.length === 0) {
      throw new Error(`No parsed pages found for chunking job: ${job.document_version_id}`);
    }

    const chunkedDocument = options.chunker.chunk({
      pages: pages.map((page) => ({
        pageNumber: page.page_number,
        text: page.text_content,
      })),
    });

    await options.database.transaction(async (client) => {
      await client.query(
        `
          DELETE FROM chunks
          WHERE document_version_id = $1
        `,
        [job.document_version_id]
      );

      for (const chunk of chunkedDocument.chunks) {
        await client.query(
          `
            INSERT INTO chunks (
              document_version_id,
              chunk_index,
              chunker_version,
              start_page,
              end_page,
              text_content,
              text_sha256
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
          `,
          [
            job.document_version_id,
            chunk.chunkIndex,
            chunkedDocument.chunkerVersion,
            chunk.startPage,
            chunk.endPage,
            chunk.text,
            chunk.textSha256,
          ]
        );
      }

      await client.query(
        `
          UPDATE document_versions
          SET
            status = 'embedding',
            chunker_version = $2
          WHERE id = $1
        `,
        [job.document_version_id, chunkedDocument.chunkerVersion]
      );

      await client.query(
        `
          INSERT INTO ingestion_jobs (
            document_version_id,
            job_type,
            status,
            idempotency_key
          )
          VALUES ($1, 'embed_chunks', 'pending', $2)
          ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [job.document_version_id, `embed_chunks:${job.document_version_id}:${chunkedDocument.chunkerVersion}`]
      );
    });
  };
}
