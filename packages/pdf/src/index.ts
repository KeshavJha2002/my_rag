export type ParsedPdfPage = {
  pageNumber: number;
  text: string;
};

export type ParsedPdfDocument = {
  parserVersion: string;
  pageCount: number;
  pages: ParsedPdfPage[];
};

export type PdfParser = {
  parse(input: { data: Uint8Array }): Promise<ParsedPdfDocument>;
};

export class PdfParseError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PdfParseError";
  }
}

type PdfJsTextItem = {
  str: string;
};

function isTextItem(item: unknown): item is PdfJsTextItem {
  return typeof (item as PdfJsTextItem | undefined)?.str === "string";
}

export class PdfJsParser implements PdfParser {
  readonly parserVersion = "pdfjs-dist@6.1.200:text-v1";

  async parse(input: { data: Uint8Array }): Promise<ParsedPdfDocument> {
    try {
      const data = new Uint8Array(input.data);
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const loadingTask = pdfjs.getDocument({
        data,
        disableFontFace: true,
        useSystemFonts: true,
      });
      const document = await loadingTask.promise;
      const pageCount = document.numPages;
      const pages: ParsedPdfPage[] = [];

      try {
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
          const page = await document.getPage(pageNumber);
          const textContent = await page.getTextContent();
          const text = textContent.items
            .map((item) => (isTextItem(item) ? item.str : ""))
            .join(" ")
            .replace(/\s+/g, " ")
            .trim();

          pages.push({
            pageNumber,
            text,
          });
        }
      } finally {
        await loadingTask.destroy();
      }

      return {
        parserVersion: this.parserVersion,
        pageCount,
        pages,
      };
    } catch (error) {
      throw new PdfParseError("Failed to parse PDF bytes", { cause: error });
    }
  }
}
