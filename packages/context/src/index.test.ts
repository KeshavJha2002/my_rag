import { describe, expect, test } from "vitest";
import { WhitespaceTokenizer, constructContext, estimateTokens, type Tokenizer } from "./index.js";

const baseCandidate = {
  documentId: "document-id",
  documentVersionId: "document-version-id",
  chunkId: "chunk-id",
  chunkIndex: 0,
  startPage: 1,
  endPage: 1,
  score: 0.9,
};

describe("estimateTokens", () => {
  test("counts whitespace-separated tokens deterministically", () => {
    expect(estimateTokens(" alpha   beta\n gamma ")).toBe(3);
    expect(estimateTokens("   ")).toBe(0);
  });

  test("can count through an injected tokenizer", () => {
    const tokenizer: Tokenizer = {
      tokenizerName: "characters-for-test",
      countTokens: (text) => text.length,
    };

    expect(estimateTokens("abc", tokenizer)).toBe(3);
  });
});

describe("WhitespaceTokenizer", () => {
  test("exposes a stable tokenizer name", () => {
    expect(new WhitespaceTokenizer().tokenizerName).toBe("whitespace-tokenizer-v1");
  });
});

describe("constructContext", () => {
  test("selects candidates until the token budget is exhausted and preserves citations", () => {
    const context = constructContext({
      maxTokens: 8,
      perBlockOverheadTokens: 1,
      candidates: [
        {
          ...baseCandidate,
          chunkId: "chunk-1",
          text: "alpha beta",
        },
        {
          ...baseCandidate,
          chunkId: "chunk-2",
          chunkIndex: 1,
          startPage: 2,
          endPage: 2,
          text: "gamma delta epsilon",
        },
        {
          ...baseCandidate,
          chunkId: "chunk-3",
          chunkIndex: 2,
          text: "zeta",
        },
      ],
    });

    expect(context).toStrictEqual({
      tokenBudget: 8,
      usedTokens: 7,
      omittedCandidateCount: 1,
      blocks: [
        {
          ...baseCandidate,
          chunkId: "chunk-1",
          text: "alpha beta",
          citationId: "C1",
          estimatedTokens: 3,
        },
        {
          ...baseCandidate,
          chunkId: "chunk-2",
          chunkIndex: 1,
          startPage: 2,
          endPage: 2,
          text: "gamma delta epsilon",
          citationId: "C2",
          estimatedTokens: 4,
        },
      ],
    });
  });

  test("rejects invalid budgets", () => {
    expect(() =>
      constructContext({
        maxTokens: 0,
        candidates: [],
      })
    ).toThrow("maxTokens");
  });

  test("uses an injected tokenizer for budgeting", () => {
    const tokenizer: Tokenizer = {
      tokenizerName: "characters-for-test",
      countTokens: (text) => text.length,
    };

    const context = constructContext({
      maxTokens: 5,
      perBlockOverheadTokens: 1,
      tokenizer,
      candidates: [
        {
          ...baseCandidate,
          chunkId: "chunk-1",
          text: "abc",
        },
        {
          ...baseCandidate,
          chunkId: "chunk-2",
          chunkIndex: 1,
          text: "de",
        },
      ],
    });

    expect(context.blocks).toHaveLength(1);
    expect(context.usedTokens).toBe(4);
    expect(context.blocks[0]?.estimatedTokens).toBe(4);
  });
});
