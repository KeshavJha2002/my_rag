export type ContextCandidate = {
  documentId: string;
  documentVersionId: string;
  chunkId: string;
  chunkIndex: number;
  startPage: number;
  endPage: number;
  text: string;
  score: number;
};

export type ContextBlock = ContextCandidate & {
  citationId: string;
  estimatedTokens: number;
};

export type ContextConstructionInput = {
  candidates: readonly ContextCandidate[];
  maxTokens: number;
  perBlockOverheadTokens?: number;
  tokenizer?: Tokenizer;
};

export type ConstructedContext = {
  blocks: ContextBlock[];
  tokenBudget: number;
  usedTokens: number;
  omittedCandidateCount: number;
};

export type Tokenizer = {
  tokenizerName: string;
  countTokens(text: string): number;
};

export class WhitespaceTokenizer implements Tokenizer {
  readonly tokenizerName = "whitespace-tokenizer-v1";

  countTokens(text: string): number {
    const normalized = text.trim();

    if (normalized.length === 0) {
      return 0;
    }

    return normalized.split(/\s+/).length;
  }
}

const defaultTokenizer = new WhitespaceTokenizer();

export function estimateTokens(text: string, tokenizer: Tokenizer = defaultTokenizer): number {
  return tokenizer.countTokens(text);
}

function citationId(index: number): string {
  return `C${index + 1}`;
}

export function constructContext(input: ContextConstructionInput): ConstructedContext {
  if (input.maxTokens < 1) {
    throw new Error("maxTokens must be at least 1");
  }

  const perBlockOverheadTokens = input.perBlockOverheadTokens ?? 4;
  const tokenizer = input.tokenizer ?? defaultTokenizer;

  if (perBlockOverheadTokens < 0) {
    throw new Error("perBlockOverheadTokens must be non-negative");
  }

  const blocks: ContextBlock[] = [];
  let usedTokens = 0;

  for (const candidate of input.candidates) {
    const contentTokens = tokenizer.countTokens(candidate.text);
    const estimatedTokens = contentTokens + perBlockOverheadTokens;

    if (contentTokens === 0) {
      continue;
    }

    if (usedTokens + estimatedTokens > input.maxTokens) {
      break;
    }

    blocks.push({
      ...candidate,
      citationId: citationId(blocks.length),
      estimatedTokens,
    });
    usedTokens += estimatedTokens;
  }

  return {
    blocks,
    tokenBudget: input.maxTokens,
    usedTokens,
    omittedCandidateCount: input.candidates.length - blocks.length,
  };
}
