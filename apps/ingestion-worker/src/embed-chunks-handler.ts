import type { QueryResultRow } from "pg";
import type { EmbeddingModel } from "@platform/embeddings";
import { vectorToPgLiteral } from "@platform/embeddings";
import type { IngestionJob, JobQueueClient } from "@platform/database/job-queue";

type EmbeddingDatabase = {
  query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>;
  transaction<T>(callback: (client: JobQueueClient) => Promise<T>): Promise<T>;
};

type ChunkRow = QueryResultRow & {
  id: string;
  chunk_index: number;
  text_content: string;
  text_sha256: string;
};

export type EmbedChunksHandlerOptions = {
  database: EmbeddingDatabase;
  embeddingModel: EmbeddingModel;
};

export function buildEmbedChunksHandler(options: EmbedChunksHandlerOptions) {
  return async function handleEmbedChunks(job: IngestionJob): Promise<void> {
    if (job.job_type !== "embed_chunks") {
      throw new Error(`Unsupported job type for embedding: ${job.job_type}`);
    }

    const chunks = await options.database.query<ChunkRow>(
      `
        SELECT id, chunk_index, text_content, text_sha256
        FROM chunks
        WHERE document_version_id = $1
        ORDER BY chunk_index ASC
      `,
      [job.document_version_id]
    );

    if (chunks.length === 0) {
      throw new Error(`No chunks found for embedding job: ${job.document_version_id}`);
    }

    const embeddings = await options.embeddingModel.embed({
      items: chunks.map((chunk) => ({
        id: chunk.id,
        text: chunk.text_content,
      })),
    });
    const embeddingByChunkId = new Map(embeddings.map((embedding) => [embedding.id, embedding.vector]));

    await options.database.transaction(async (client) => {
      await client.query(
        `
          DELETE FROM embedding_records
          USING chunks
          WHERE embedding_records.chunk_id = chunks.id
            AND chunks.document_version_id = $1
            AND embedding_records.embedding_model = $2
        `,
        [job.document_version_id, options.embeddingModel.modelName]
      );

      for (const chunk of chunks) {
        const vector = embeddingByChunkId.get(chunk.id);

        if (vector === undefined) {
          throw new Error(`Embedding model did not return a vector for chunk: ${chunk.id}`);
        }

        if (vector.length !== options.embeddingModel.dimensions) {
          throw new Error(`Embedding vector had ${vector.length} dimensions, expected ${options.embeddingModel.dimensions}`);
        }

        await client.query(
          `
            INSERT INTO embedding_records (
              chunk_id,
              embedding_model,
              embedding_dimensions,
              vector,
              source_text_sha256
            )
            VALUES ($1, $2, $3, $4::vector, $5)
          `,
          [
            chunk.id,
            options.embeddingModel.modelName,
            options.embeddingModel.dimensions,
            vectorToPgLiteral(vector),
            chunk.text_sha256,
          ]
        );
      }

      await client.query(
        `
          UPDATE document_versions
          SET
            status = 'indexed',
            embedding_model = $2,
            embedding_dimensions = $3
          WHERE id = $1
        `,
        [job.document_version_id, options.embeddingModel.modelName, options.embeddingModel.dimensions]
      );
    });
  };
}
