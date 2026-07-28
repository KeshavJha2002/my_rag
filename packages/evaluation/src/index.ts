export class EvaluationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvaluationInputError";
  }
}

function assertCitationIds(name: string, citationIds: readonly string[]): void {
  const seen = new Set<string>();

  for (const citationId of citationIds) {
    if (citationId.trim().length === 0) {
      throw new EvaluationInputError(`${name} must not contain blank citation IDs`);
    }

    if (seen.has(citationId)) {
      throw new EvaluationInputError(`${name} must not contain duplicate citation IDs`);
    }

    seen.add(citationId);
  }
}

export function citationPrecision(
  answerCitations: readonly string[],
  allowedCitationIds: readonly string[],
): number {
  assertCitationIds("answerCitations", answerCitations);
  assertCitationIds("allowedCitationIds", allowedCitationIds);

  if (answerCitations.length === 0) {
    return 1;
  }

  const allowed = new Set(allowedCitationIds);
  const validCitations = answerCitations.filter((citationId) =>
    allowed.has(citationId),
  );

  return validCitations.length / answerCitations.length;
}

export function contextRecall(
  expectedCitationIds: readonly string[],
  selectedCitationIds: readonly string[],
): number {
  assertCitationIds("expectedCitationIds", expectedCitationIds);
  assertCitationIds("selectedCitationIds", selectedCitationIds);

  if (expectedCitationIds.length === 0) {
    return 1;
  }

  const selected = new Set(selectedCitationIds);
  const foundExpected = expectedCitationIds.filter((citationId) =>
    selected.has(citationId),
  );

  return foundExpected.length / expectedCitationIds.length;
}

export function exactAnswerMatch(expected: string, actual: string): boolean {
  if (expected.trim().length === 0) {
    throw new EvaluationInputError("expected answer must not be blank");
  }

  if (actual.trim().length === 0) {
    throw new EvaluationInputError("actual answer must not be blank");
  }

  return expected.trim() === actual.trim();
}
