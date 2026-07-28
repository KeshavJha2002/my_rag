import type { ConstructedContext, ContextBlock } from "@platform/context";

export type PromptRole = "system" | "user";

export type PromptMessage = {
  role: PromptRole;
  content: string;
};

export type PromptContextBlock = {
  citationId: string;
  documentId: string;
  documentVersionId: string;
  chunkId: string;
  startPage: number;
  endPage: number;
  text: string;
};

export type GenerationPrompt = {
  promptVersion: "rag-answer-prompt-v1";
  query: string;
  messages: PromptMessage[];
  contextBlocks: PromptContextBlock[];
  requiredCitationIds: string[];
  outputContract: {
    format: "json";
    requiredFields: ["answer", "citations"];
  };
};

export type BuildGenerationPromptInput = {
  query: string;
  context: ConstructedContext;
};

function toPromptContextBlock(block: ContextBlock): PromptContextBlock {
  return {
    citationId: block.citationId,
    documentId: block.documentId,
    documentVersionId: block.documentVersionId,
    chunkId: block.chunkId,
    startPage: block.startPage,
    endPage: block.endPage,
    text: block.text,
  };
}

function formatContextBlock(block: PromptContextBlock): string {
  return [
    `[${block.citationId}]`,
    `documentId=${block.documentId}`,
    `documentVersionId=${block.documentVersionId}`,
    `chunkId=${block.chunkId}`,
    `pages=${block.startPage}-${block.endPage}`,
    block.text,
  ].join("\n");
}

export function buildGenerationPrompt(input: BuildGenerationPromptInput): GenerationPrompt {
  const contextBlocks = input.context.blocks.map(toPromptContextBlock);
  const contextText =
    contextBlocks.length === 0
      ? "No context blocks were selected."
      : contextBlocks.map(formatContextBlock).join("\n\n---\n\n");

  return {
    promptVersion: "rag-answer-prompt-v1",
    query: input.query,
    messages: [
      {
        role: "system",
        content:
          "Answer using only the provided context blocks. Return JSON with answer and citations. Citations must use citationId values from the provided context.",
      },
      {
        role: "user",
        content: ["Query:", input.query, "", "Context:", contextText].join("\n"),
      },
    ],
    contextBlocks,
    requiredCitationIds: contextBlocks.map((block) => block.citationId),
    outputContract: {
      format: "json",
      requiredFields: ["answer", "citations"],
    },
  };
}
