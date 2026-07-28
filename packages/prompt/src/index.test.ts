import { describe, expect, test } from "vitest";
import type { ConstructedContext } from "@platform/context";
import { buildGenerationPrompt } from "./index.js";

const context: ConstructedContext = {
  tokenBudget: 100,
  usedTokens: 6,
  omittedCandidateCount: 0,
  blocks: [
    {
      documentId: "document-id",
      documentVersionId: "document-version-id",
      chunkId: "chunk-id",
      chunkIndex: 0,
      startPage: 2,
      endPage: 3,
      text: "retrieved chunk",
      score: 0.9,
      citationId: "C1",
      estimatedTokens: 6,
    },
  ],
};

describe("buildGenerationPrompt", () => {
  test("builds deterministic prompt messages with citation metadata and output contract", () => {
    expect(
      buildGenerationPrompt({
        query: "What is in the document?",
        context,
      })
    ).toStrictEqual({
      promptVersion: "rag-answer-prompt-v1",
      query: "What is in the document?",
      messages: [
        {
          role: "system",
          content:
            "Answer using only the provided context blocks. Return JSON with answer and citations. Citations must use citationId values from the provided context.",
        },
        {
          role: "user",
          content: [
            "Query:",
            "What is in the document?",
            "",
            "Context:",
            "[C1]",
            "documentId=document-id",
            "documentVersionId=document-version-id",
            "chunkId=chunk-id",
            "pages=2-3",
            "retrieved chunk",
          ].join("\n"),
        },
      ],
      contextBlocks: [
        {
          citationId: "C1",
          documentId: "document-id",
          documentVersionId: "document-version-id",
          chunkId: "chunk-id",
          startPage: 2,
          endPage: 3,
          text: "retrieved chunk",
        },
      ],
      requiredCitationIds: ["C1"],
      outputContract: {
        format: "json",
        requiredFields: ["answer", "citations"],
      },
    });
  });
});
