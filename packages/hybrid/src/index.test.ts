import { describe, expect, test } from "vitest";
import { mergeHybridResults, scoreKeywordCandidate, tokenizeQuery } from "./index.js";

describe("tokenizeQuery", () => {
  test("normalizes, counts, and sorts query terms", () => {
    expect(tokenizeQuery("RAG, rag PDF-2 pdf2")).toStrictEqual([
      { term: "2", count: 1 },
      { term: "pdf", count: 1 },
      { term: "pdf2", count: 1 },
      { term: "rag", count: 2 },
    ]);
  });

  test("returns no terms for punctuation-only input", () => {
    expect(tokenizeQuery(" ... --- ")).toStrictEqual([]);
  });
});

describe("scoreKeywordCandidate", () => {
  test("scores the fraction of weighted query terms present in candidate text", () => {
    const queryTerms = tokenizeQuery("alpha alpha beta gamma");

    expect(scoreKeywordCandidate(queryTerms, "alpha alpha beta beta")).toBe(0.75);
  });

  test("returns zero when there are no query terms", () => {
    expect(scoreKeywordCandidate([], "alpha beta")).toBe(0);
  });
});

describe("mergeHybridResults", () => {
  test("combines vector and keyword scores with explicit weights", () => {
    expect(
      mergeHybridResults(
        [
          { id: "a", score: 0.9 },
          { id: "b", score: 0.5 },
        ],
        [
          { id: "b", score: 1 },
          { id: "c", score: 0.8 },
        ],
        { vector: 0.7, keyword: 0.3 }
      )
    ).toStrictEqual([
      { id: "b", score: 0.6499999999999999, vectorScore: 0.5, keywordScore: 1 },
      { id: "a", score: 0.63, vectorScore: 0.9, keywordScore: 0 },
      { id: "c", score: 0.24, vectorScore: 0, keywordScore: 0.8 },
    ]);
  });

  test("keeps sorting deterministic when combined scores tie", () => {
    expect(
      mergeHybridResults(
        [
          { id: "b", score: 1 },
          { id: "a", score: 1 },
        ],
        [{ id: "c", score: 1 }],
        { vector: 1, keyword: 1 }
      ).map((result) => result.id)
    ).toStrictEqual(["b", "a", "c"]);
  });

  test("uses the best duplicate score per result id and source", () => {
    expect(
      mergeHybridResults(
        [
          { id: "a", score: 0.2 },
          { id: "a", score: 0.8 },
        ],
        [
          { id: "a", score: 0.1 },
          { id: "a", score: 0.5 },
        ],
        { vector: 1, keyword: 1 }
      )
    ).toStrictEqual([{ id: "a", score: 1.3, vectorScore: 0.8, keywordScore: 0.5 }]);
  });

  test("rejects invalid scores and weights", () => {
    expect(() => mergeHybridResults([], [], { vector: 0, keyword: 0 })).toThrow("weight");
    expect(() =>
      mergeHybridResults([{ id: "a", score: Number.NaN }], [], { vector: 1, keyword: 0 })
    ).toThrow("vector score");
  });
});
