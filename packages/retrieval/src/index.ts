import type { QueryResultRow } from "pg";
import { vectorToPgLiteral } from "@platform/embeddings";

export const documentClassifications = ["public", "internal", "confidential", "restricted"] as const;

export type DocumentClassification = (typeof documentClassifications)[number];

export type RetrievalDatabase = {
  query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>;
};

export type ExactVectorSearchInput = {
  tenantId: string;
  queryVector: number[];
  embeddingModel: string;
  limit: number;
  classifications?: readonly DocumentClassification[];
  authorizationSubjectIds?: readonly string[];
  documentVersionIds?: readonly string[];
};

export type KeywordSearchInput = {
  tenantId: string;
  query: string;
  limit: number;
  classifications?: readonly DocumentClassification[];
  authorizationSubjectIds?: readonly string[];
};

export type RetrievedChunk = {
  documentId: string;
  documentVersionId: string;
  chunkId: string;
  chunkIndex: number;
  startPage: number;
  endPage: number;
  text: string;
  score: number;
};

type RetrievedChunkRow = QueryResultRow & {
  document_id: string;
  document_version_id: string;
  chunk_id: string;
  chunk_index: number;
  start_page: number;
  end_page: number;
  text_content: string;
  score: number | string;
};

function assertSearchInput(input: ExactVectorSearchInput): void {
  if (input.queryVector.length === 0) {
    throw new Error("queryVector must not be empty");
  }

  if (input.limit < 1) {
    throw new Error("limit must be at least 1");
  }

  if (input.classifications !== undefined && input.classifications.length === 0) {
    throw new Error("classifications must be omitted or non-empty");
  }

  if (input.authorizationSubjectIds !== undefined && input.authorizationSubjectIds.length === 0) {
    throw new Error("authorizationSubjectIds must be omitted or non-empty");
  }

  if (input.documentVersionIds !== undefined && input.documentVersionIds.length === 0) {
    throw new Error("documentVersionIds must be omitted or non-empty");
  }
}

function assertKeywordSearchInput(input: KeywordSearchInput): void {
  if (input.query.trim().length === 0) {
    throw new Error("query must not be empty");
  }

  if (input.limit < 1) {
    throw new Error("limit must be at least 1");
  }

  if (input.classifications !== undefined && input.classifications.length === 0) {
    throw new Error("classifications must be omitted or non-empty");
  }

  if (input.authorizationSubjectIds !== undefined && input.authorizationSubjectIds.length === 0) {
    throw new Error("authorizationSubjectIds must be omitted or non-empty");
  }
}

function authorizationPredicate(parameterIndex: number): string {
  return `
        AND (
          documents.classification = 'public'
          OR EXISTS (
            SELECT 1
            FROM document_acl_entries
            WHERE document_acl_entries.document_id = documents.id
              AND document_acl_entries.tenant_id = documents.tenant_id
              AND document_acl_entries.subject_id = ANY($${parameterIndex}::uuid[])
          )
        )
  `;
}

function mapRetrievedChunk(row: RetrievedChunkRow): RetrievedChunk {
  return {
    documentId: row.document_id,
    documentVersionId: row.document_version_id,
    chunkId: row.chunk_id,
    chunkIndex: row.chunk_index,
    startPage: row.start_page,
    endPage: row.end_page,
    text: row.text_content,
    score: Number(row.score),
  };
}

function optionalAuthorizationSql(subjectIds: readonly string[] | undefined, parameterIndex: number): string {
  return subjectIds === undefined ? "" : authorizationPredicate(parameterIndex);
}

export async function exactVectorSearch(
  database: RetrievalDatabase,
  input: ExactVectorSearchInput
): Promise<RetrievedChunk[]> {
  assertSearchInput(input);

  const classifications = input.classifications ?? documentClassifications;
  const authorizationSql = optionalAuthorizationSql(input.authorizationSubjectIds, 6);
  const documentVersionParameterIndex = input.authorizationSubjectIds === undefined ? 6 : 7;
  const documentVersionSql =
    input.documentVersionIds === undefined
      ? ""
      : `AND document_versions.id = ANY($${documentVersionParameterIndex}::uuid[])`;
  const rows = await database.query<RetrievedChunkRow>(
    `
      SELECT
        documents.id AS document_id,
        document_versions.id AS document_version_id,
        chunks.id AS chunk_id,
        chunks.chunk_index,
        chunks.start_page,
        chunks.end_page,
        chunks.text_content,
        (1 - (embedding_records.vector <=> $2::vector))::float8 AS score
      FROM embedding_records
      JOIN chunks ON chunks.id = embedding_records.chunk_id
      JOIN document_versions ON document_versions.id = chunks.document_version_id
      JOIN documents ON documents.id = document_versions.document_id
      WHERE documents.tenant_id = $1
        AND embedding_records.embedding_model = $3
        AND document_versions.status = 'indexed'
        AND documents.classification = ANY($5::text[])
        ${authorizationSql}
        ${documentVersionSql}
      ORDER BY embedding_records.vector <=> $2::vector ASC, chunks.chunk_index ASC
      LIMIT $4
    `,
    [
      input.tenantId,
      vectorToPgLiteral(input.queryVector),
      input.embeddingModel,
      input.limit,
      [...classifications],
      ...(input.authorizationSubjectIds !== undefined ? [[...input.authorizationSubjectIds]] : []),
      ...(input.documentVersionIds !== undefined ? [[...input.documentVersionIds]] : []),
    ]
  );

  return rows.map(mapRetrievedChunk);
}

export async function keywordSearch(
  database: RetrievalDatabase,
  input: KeywordSearchInput
): Promise<RetrievedChunk[]> {
  assertKeywordSearchInput(input);

  const classifications = input.classifications ?? documentClassifications;
  const authorizationSql = optionalAuthorizationSql(input.authorizationSubjectIds, 5);
  const rows = await database.query<RetrievedChunkRow>(
    `
      SELECT
        documents.id AS document_id,
        document_versions.id AS document_version_id,
        chunks.id AS chunk_id,
        chunks.chunk_index,
        chunks.start_page,
        chunks.end_page,
        chunks.text_content,
        ts_rank_cd(
          to_tsvector('english', chunks.text_content),
          websearch_to_tsquery('english', $2)
        )::float8 AS score
      FROM chunks
      JOIN document_versions ON document_versions.id = chunks.document_version_id
      JOIN documents ON documents.id = document_versions.document_id
      WHERE documents.tenant_id = $1
        AND document_versions.status = 'indexed'
        AND documents.classification = ANY($4::text[])
        AND to_tsvector('english', chunks.text_content) @@ websearch_to_tsquery('english', $2)
        ${authorizationSql}
      ORDER BY score DESC, chunks.chunk_index ASC
      LIMIT $3
    `,
    [
      input.tenantId,
      input.query,
      input.limit,
      [...classifications],
      ...(input.authorizationSubjectIds !== undefined ? [[...input.authorizationSubjectIds]] : []),
    ]
  );

  return rows.map(mapRetrievedChunk);
}
