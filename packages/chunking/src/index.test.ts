import { describe, expect, test } from "vitest";
import { DeterministicTextChunker } from "./index.js";

describe("DeterministicTextChunker", () => {
  test("chunks normalized page text with stable indexes and hashes", () => {
    const chunker = new DeterministicTextChunker({
      maxChars: 10,
      overlapChars: 2,
    });

    const output = chunker.chunk({
      pages: [
        { pageNumber: 1, text: "alpha   beta" },
        { pageNumber: 2, text: "gamma" },
      ],
    });

    expect(output.chunkerVersion).toBe("deterministic-text-v1:max=10:overlap=2");
    expect(output.chunks.map((chunk) => chunk.text)).toStrictEqual([
      "alpha beta",
      "ta\n\ngamma",
    ]);
    expect(output.chunks.map((chunk) => chunk.chunkIndex)).toStrictEqual([0, 1]);
    expect(output.chunks.map((chunk) => [chunk.startPage, chunk.endPage])).toStrictEqual([
      [1, 1],
      [1, 2],
    ]);
    expect(output.chunks[0]?.textSha256).toHaveLength(64);
  });

  test("rejects overlap equal to max size", () => {
    expect(
      () =>
        new DeterministicTextChunker({
          maxChars: 10,
          overlapChars: 10,
        })
    ).toThrow("overlapChars");
  });
});
