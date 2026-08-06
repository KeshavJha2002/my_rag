import { describe, expect, test } from "vitest";
import type { QueryResultRow } from "pg";
import { exactVectorSearch, keywordSearch, type RetrievalDatabase } from "./index.js";

class FakeDatabase implements RetrievalDatabase {
  readonly calls: Array<{ text: string; values: unknown[] | undefined }> = [];

  async query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<T[]> {
    this.calls.push({ text, values });
    return [
      {
        document_id: "document-id",
        document_version_id: "document-version-id",
        chunk_id: "chunk-id",
        chunk_index: 0,
        start_page: 1,
        end_page: 2,
        text_content: "retrieved text",
        score: "0.75",
      } as unknown as T,
    ];
  }
}

describe("exactVectorSearch", () => {
  test("applies tenant, model, status, and classification filters in SQL before limiting results", async () => {
    const database = new FakeDatabase();

    const results = await exactVectorSearch(database, {
      tenantId: "tenant-id",
      queryVector: [0.1, 0.2, 0.3],
      embeddingModel: "embedding-model",
      limit: 5,
      classifications: ["internal", "confidential"],
      authorizationSubjectIds: ["11111111-1111-4111-8111-111111111111"],
    });

    expect(results).toStrictEqual([
      {
        documentId: "document-id",
        documentVersionId: "document-version-id",
        chunkId: "chunk-id",
        chunkIndex: 0,
        startPage: 1,
        endPage: 2,
        text: "retrieved text",
        score: 0.75,
      },
    ]);
    expect(database.calls[0]?.text).toContain("WHERE documents.tenant_id = $1");
    expect(database.calls[0]?.text).toContain("embedding_records.embedding_model = $3");
    expect(database.calls[0]?.text).toContain("document_versions.status = 'indexed'");
    expect(database.calls[0]?.text).toContain("documents.classification = ANY($5::text[])");
    expect(database.calls[0]?.text).toContain("document_acl_entries.subject_id = ANY($6::uuid[])");
    expect(database.calls[0]?.text).toContain("ORDER BY embedding_records.vector <=> $2::vector ASC");
    expect(database.calls[0]?.text).toContain("LIMIT $4");
    expect(database.calls[0]?.values).toStrictEqual([
      "tenant-id",
      "[0.1,0.2,0.3]",
      "embedding-model",
      5,
      ["internal", "confidential"],
      ["11111111-1111-4111-8111-111111111111"],
    ]);
  });

  test("can omit ACL predicates for internal baselines", async () => {
    const database = new FakeDatabase();

    await exactVectorSearch(database, {
      tenantId: "tenant-id",
      queryVector: [0.1],
      embeddingModel: "embedding-model",
      limit: 1,
    });

    expect(database.calls[0]?.text).not.toContain("document_acl_entries");
  });

  test("can scope exact retrieval to specific document versions", async () => {
    const database = new FakeDatabase();

    await exactVectorSearch(database, {
      tenantId: "tenant-id",
      queryVector: [0.1],
      embeddingModel: "embedding-model",
      limit: 1,
      documentVersionIds: ["22222222-2222-4222-8222-222222222222"],
    });

    expect(database.calls[0]?.text).toContain("document_versions.id = ANY($6::uuid[])");
    expect(database.calls[0]?.values).toStrictEqual([
      "tenant-id",
      "[0.1]",
      "embedding-model",
      1,
      ["public", "internal", "confidential", "restricted"],
      ["22222222-2222-4222-8222-222222222222"],
    ]);
  });

  test("places document-version scope after ACL parameters when both are present", async () => {
    const database = new FakeDatabase();

    await exactVectorSearch(database, {
      tenantId: "tenant-id",
      queryVector: [0.1],
      embeddingModel: "embedding-model",
      limit: 1,
      authorizationSubjectIds: ["11111111-1111-4111-8111-111111111111"],
      documentVersionIds: ["22222222-2222-4222-8222-222222222222"],
    });

    expect(database.calls[0]?.text).toContain("document_acl_entries.subject_id = ANY($6::uuid[])");
    expect(database.calls[0]?.text).toContain("document_versions.id = ANY($7::uuid[])");
    expect(database.calls[0]?.values).toStrictEqual([
      "tenant-id",
      "[0.1]",
      "embedding-model",
      1,
      ["public", "internal", "confidential", "restricted"],
      ["11111111-1111-4111-8111-111111111111"],
      ["22222222-2222-4222-8222-222222222222"],
    ]);
  });

  test("rejects empty query vectors", async () => {
    await expect(
      exactVectorSearch(new FakeDatabase(), {
        tenantId: "tenant-id",
        queryVector: [],
        embeddingModel: "embedding-model",
        limit: 5,
      })
    ).rejects.toThrow("queryVector");
  });
});

describe("keywordSearch", () => {
  test("applies tenant, status, classification, keyword, and ACL filters before limiting", async () => {
    const database = new FakeDatabase();

    await keywordSearch(database, {
      tenantId: "tenant-id",
      query: "postgres vector",
      limit: 3,
      classifications: ["internal"],
      authorizationSubjectIds: ["11111111-1111-4111-8111-111111111111"],
    });

    expect(database.calls[0]?.text).toContain("WHERE documents.tenant_id = $1");
    expect(database.calls[0]?.text).toContain("websearch_to_tsquery('english', $2)");
    expect(database.calls[0]?.text).toContain("documents.classification = ANY($4::text[])");
    expect(database.calls[0]?.text).toContain("document_acl_entries.subject_id = ANY($5::uuid[])");
    expect(database.calls[0]?.text).toContain("ORDER BY score DESC");
    expect(database.calls[0]?.text).toContain("LIMIT $3");
    expect(database.calls[0]?.values).toStrictEqual([
      "tenant-id",
      "postgres vector",
      3,
      ["internal"],
      ["11111111-1111-4111-8111-111111111111"],
    ]);
  });

  test("rejects empty keyword queries", async () => {
    await expect(
      keywordSearch(new FakeDatabase(), {
        tenantId: "tenant-id",
        query: " ",
        limit: 5,
      })
    ).rejects.toThrow("query");
  });
});
