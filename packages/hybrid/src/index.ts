export type KeywordTerm = {
  term: string;
  count: number;
};

export type ScoredResult = {
  id: string;
  score: number;
};

export type HybridResult = {
  id: string;
  score: number;
  vectorScore: number;
  keywordScore: number;
};

export type HybridWeights = {
  vector: number;
  keyword: number;
};

const tokenPattern = /[\p{L}\p{N}]+/gu;

function assertFiniteNonNegativeScore(score: number, name: string): void {
  if (!Number.isFinite(score) || score < 0) {
    throw new Error(`${name} must be a finite non-negative number`);
  }
}

function assertWeights(weights: HybridWeights): void {
  assertFiniteNonNegativeScore(weights.vector, "weights.vector");
  assertFiniteNonNegativeScore(weights.keyword, "weights.keyword");

  if (weights.vector === 0 && weights.keyword === 0) {
    throw new Error("at least one hybrid weight must be greater than zero");
  }
}

function normalizeToken(token: string): string {
  return token.toLocaleLowerCase("en-US");
}

export function tokenizeQuery(text: string): KeywordTerm[] {
  const counts = new Map<string, number>();

  for (const match of text.matchAll(tokenPattern)) {
    const term = normalizeToken(match[0]);
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([term, count]) => ({ term, count }))
    .sort((left, right) => left.term.localeCompare(right.term));
}

export function scoreKeywordCandidate(queryTerms: readonly KeywordTerm[], candidateText: string): number {
  if (queryTerms.length === 0) {
    return 0;
  }

  const candidateCounts = new Map<string, number>();
  for (const match of candidateText.matchAll(tokenPattern)) {
    const term = normalizeToken(match[0]);
    candidateCounts.set(term, (candidateCounts.get(term) ?? 0) + 1);
  }

  let matchedWeightedTerms = 0;
  let totalWeightedTerms = 0;

  for (const queryTerm of queryTerms) {
    totalWeightedTerms += queryTerm.count;
    matchedWeightedTerms += Math.min(candidateCounts.get(queryTerm.term) ?? 0, queryTerm.count);
  }

  return totalWeightedTerms === 0 ? 0 : matchedWeightedTerms / totalWeightedTerms;
}

export function mergeHybridResults(
  vectorResults: readonly ScoredResult[],
  keywordResults: readonly ScoredResult[],
  weights: HybridWeights
): HybridResult[] {
  assertWeights(weights);

  const byId = new Map<string, HybridResult>();
  const firstSeenOrder = new Map<string, number>();

  function upsert(result: ScoredResult, source: "vector" | "keyword", index: number): void {
    if (result.id.length === 0) {
      throw new Error("result id must not be empty");
    }
    assertFiniteNonNegativeScore(result.score, `${source} score`);

    if (!firstSeenOrder.has(result.id)) {
      const offset = source === "vector" ? index : vectorResults.length + index;
      firstSeenOrder.set(result.id, offset);
    }

    const existing =
      byId.get(result.id) ??
      ({
        id: result.id,
        score: 0,
        vectorScore: 0,
        keywordScore: 0,
      } satisfies HybridResult);

    if (source === "vector") {
      existing.vectorScore = Math.max(existing.vectorScore, result.score);
    } else {
      existing.keywordScore = Math.max(existing.keywordScore, result.score);
    }

    existing.score = existing.vectorScore * weights.vector + existing.keywordScore * weights.keyword;
    byId.set(result.id, existing);
  }

  vectorResults.forEach((result, index) => upsert(result, "vector", index));
  keywordResults.forEach((result, index) => upsert(result, "keyword", index));

  return [...byId.values()].sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }

    const leftOrder = firstSeenOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = firstSeenOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER;
    if (leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }

    return left.id.localeCompare(right.id);
  });
}
