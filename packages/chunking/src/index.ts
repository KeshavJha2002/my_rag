import { createHash } from "node:crypto";

export type ParsedPageForChunking = {
  pageNumber: number;
  text: string;
};

export type DocumentChunk = {
  chunkIndex: number;
  startPage: number;
  endPage: number;
  text: string;
  textSha256: string;
};

export type DeterministicChunkerOptions = {
  maxChars: number;
  overlapChars: number;
};

export type ChunkDocumentInput = {
  pages: ParsedPageForChunking[];
};

export type ChunkDocumentOutput = {
  chunkerVersion: string;
  chunks: DocumentChunk[];
};

export type DocumentChunker = {
  chunk(input: ChunkDocumentInput): ChunkDocumentOutput;
};

type PositionedCharacter = {
  value: string;
  pageNumber: number;
};

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function pageSeparator(previous: PositionedCharacter | undefined): PositionedCharacter[] {
  if (previous === undefined) {
    return [];
  }

  return [
    { value: "\n", pageNumber: previous.pageNumber },
    { value: "\n", pageNumber: previous.pageNumber },
  ];
}

export class DeterministicTextChunker implements DocumentChunker {
  readonly chunkerVersion: string;
  private readonly maxChars: number;
  private readonly overlapChars: number;

  constructor(options: DeterministicChunkerOptions) {
    if (options.maxChars < 1) {
      throw new Error("maxChars must be at least 1");
    }

    if (options.overlapChars < 0 || options.overlapChars >= options.maxChars) {
      throw new Error("overlapChars must be non-negative and smaller than maxChars");
    }

    this.maxChars = options.maxChars;
    this.overlapChars = options.overlapChars;
    this.chunkerVersion = `deterministic-text-v1:max=${options.maxChars}:overlap=${options.overlapChars}`;
  }

  chunk(input: ChunkDocumentInput): ChunkDocumentOutput {
    const positionedCharacters: PositionedCharacter[] = [];

    for (const page of input.pages) {
      const text = normalizeText(page.text);

      if (text.length === 0) {
        continue;
      }

      positionedCharacters.push(...pageSeparator(positionedCharacters.at(-1)));

      for (const value of text) {
        positionedCharacters.push({
          value,
          pageNumber: page.pageNumber,
        });
      }
    }

    const chunks: DocumentChunk[] = [];
    let start = 0;

    while (start < positionedCharacters.length) {
      const endExclusive = Math.min(start + this.maxChars, positionedCharacters.length);
      const slice = positionedCharacters.slice(start, endExclusive);
      const text = slice.map((character) => character.value).join("").trim();

      if (text.length > 0) {
        const first = slice[0];
        const last = slice.at(-1);

        if (first === undefined || last === undefined) {
          throw new Error("Chunk slice unexpectedly had no page boundaries");
        }

        chunks.push({
          chunkIndex: chunks.length,
          startPage: first.pageNumber,
          endPage: last.pageNumber,
          text,
          textSha256: sha256Hex(text),
        });
      }

      if (endExclusive === positionedCharacters.length) {
        break;
      }

      start = endExclusive - this.overlapChars;
    }

    return {
      chunkerVersion: this.chunkerVersion,
      chunks,
    };
  }
}
