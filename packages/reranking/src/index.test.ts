import { describe, expect, test } from "vitest";
import { DeterministicReranker, type RerankCandidate } from "./index.js";

function candidate(id: string, text: string, score: number, chunkIndex: number): RerankCandidate {
  return {
    id,
    text,
    score,
    citation: {
      documentId: `document-${id}`,
      documentVersionId: `version-${id}`,
      chunkId: `chunk-${id}`,
      chunkIndex,
      startPage: chunkIndex + 1,
      endPage: chunkIndex + 1,
    },
  };
}

describe("DeterministicReranker", () => {
  test("orders candidates by query term coverage", async () => {
    const reranker = new DeterministicReranker();

    const results = await reranker.rerank({
      query: "postgres vector search",
      candidates: [
        candidate("low", "postgres internals", 0.95, 0),
        candidate("high", "postgres vector search with filters", 0.5, 1),
        candidate("medium", "vector similarity", 0.75, 2),
      ],
    });

    expect(results.map((result) => result.id)).toStrictEqual(["high", "low", "medium"]);
    expect(results.map((result) => result.rerankScore)).toStrictEqual([1, 1 / 3, 1 / 3]);
  });

  test("preserves citation metadata", async () => {
    const reranker = new DeterministicReranker();
    const input = candidate("a", "tenant filtered citations", 0.8, 12);

    const [result] = await reranker.rerank({
      query: "citations",
      candidates: [input],
    });

    expect(result).toStrictEqual({
      ...input,
      rerankScore: 1,
    });
  });

  test("uses input order as deterministic tie-break", async () => {
    const reranker = new DeterministicReranker();

    const results = await reranker.rerank({
      query: "chunk",
      candidates: [
        candidate("first", "chunk text", 0.1, 0),
        candidate("second", "another chunk", 0.9, 1),
      ],
    });

    expect(results.map((result) => result.id)).toStrictEqual(["first", "second"]);
  });

  test("applies an optional limit after reranking", async () => {
    const reranker = new DeterministicReranker();

    const results = await reranker.rerank({
      query: "alpha beta",
      candidates: [
        candidate("one", "alpha", 0.1, 0),
        candidate("two", "alpha beta", 0.1, 1),
        candidate("three", "beta", 0.1, 2),
      ],
      limit: 2,
    });

    expect(results.map((result) => result.id)).toStrictEqual(["two", "one"]);
  });

  test("rejects invalid limits", async () => {
    const reranker = new DeterministicReranker();

    await expect(
      reranker.rerank({
        query: "alpha",
        candidates: [],
        limit: 0,
      })
    ).rejects.toThrow("limit");
  });
});
