import { describe, expect, it } from "vitest";

import {
  EvaluationInputError,
  citationPrecision,
  contextRecall,
  exactAnswerMatch,
} from "./index.js";

describe("citationPrecision", () => {
  it("returns the fraction of answer citations that are allowed", () => {
    expect(citationPrecision(["C1", "C3"], ["C1", "C2"])).toBe(0.5);
  });

  it("returns 1 when the answer has no citations", () => {
    expect(citationPrecision([], ["C1"])).toBe(1);
  });

  it("rejects duplicate and blank citation IDs", () => {
    expect(() => citationPrecision(["C1", "C1"], ["C1"])).toThrow(
      EvaluationInputError,
    );
    expect(() => citationPrecision([""], ["C1"])).toThrow(
      EvaluationInputError,
    );
  });
});

describe("contextRecall", () => {
  it("returns the fraction of expected citations selected into context", () => {
    expect(contextRecall(["C1", "C2", "C3"], ["C1", "C3"])).toBe(2 / 3);
  });

  it("returns 1 when there are no expected citations", () => {
    expect(contextRecall([], ["C1"])).toBe(1);
  });

  it("rejects duplicate and blank citation IDs", () => {
    expect(() => contextRecall(["C1"], ["C2", "C2"])).toThrow(
      EvaluationInputError,
    );
    expect(() => contextRecall([" "], ["C1"])).toThrow(EvaluationInputError);
  });
});

describe("exactAnswerMatch", () => {
  it("returns true when trimmed answers are identical", () => {
    expect(exactAnswerMatch(" expected answer ", "expected answer")).toBe(true);
  });

  it("returns false when answers differ", () => {
    expect(exactAnswerMatch("expected answer", "different answer")).toBe(false);
  });

  it("rejects blank expected or actual answers", () => {
    expect(() => exactAnswerMatch("", "actual")).toThrow(EvaluationInputError);
    expect(() => exactAnswerMatch("expected", " ")).toThrow(
      EvaluationInputError,
    );
  });
});
