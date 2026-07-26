import { describe, expect, test } from "vitest";
import { PdfJsParser, PdfParseError } from "./index.js";

describe("PdfJsParser", () => {
  test("wraps parser failures in PdfParseError", async () => {
    const parser = new PdfJsParser();

    await expect(
      parser.parse({
        data: Buffer.from("not a pdf"),
      })
    ).rejects.toBeInstanceOf(PdfParseError);
  });
});
