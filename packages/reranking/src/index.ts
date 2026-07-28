export type RerankCandidate = {
  id: string;
  text: string;
  score: number;
  citation: {
    documentId: string;
    documentVersionId: string;
    chunkId: string;
    chunkIndex: number;
    startPage: number;
    endPage: number;
  };
};

export type RerankedCandidate = RerankCandidate & {
  rerankScore: number;
};

export type RerankInput = {
  query: string;
  candidates: readonly RerankCandidate[];
  limit?: number;
};

export type Reranker = {
  rerank(input: RerankInput): Promise<RerankedCandidate[]>;
};

function tokenize(input: string): string[] {
  return input
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0);
}

function unique(tokens: readonly string[]): string[] {
  return [...new Set(tokens)];
}

function termCoverageScore(query: string, text: string): number {
  const queryTerms = unique(tokenize(query));

  if (queryTerms.length === 0) {
    return 0;
  }

  const textTerms = new Set(tokenize(text));
  let matches = 0;

  for (const term of queryTerms) {
    if (textTerms.has(term)) {
      matches += 1;
    }
  }

  return matches / queryTerms.length;
}

function assertRerankInput(input: RerankInput): void {
  if (input.limit !== undefined && input.limit < 1) {
    throw new Error("limit must be omitted or at least 1");
  }
}

export class DeterministicReranker implements Reranker {
  async rerank(input: RerankInput): Promise<RerankedCandidate[]> {
    assertRerankInput(input);

    const ranked = input.candidates.map((candidate, index) => ({
      ...candidate,
      rerankScore: termCoverageScore(input.query, candidate.text),
      originalIndex: index,
    }));

    ranked.sort((left, right) => {
      const scoreDifference = right.rerankScore - left.rerankScore;

      if (scoreDifference !== 0) {
        return scoreDifference;
      }

      return left.originalIndex - right.originalIndex;
    });

    return ranked.slice(0, input.limit).map(({ originalIndex: _originalIndex, ...candidate }) => candidate);
  }
}
