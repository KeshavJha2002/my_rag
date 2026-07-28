import { describe, expect, test } from "vitest";
import { compareObjectPage, summarizeReconciliation, type RegisteredObject } from "./index.js";

const registered: RegisteredObject = {
  documentVersionId: "version-1",
  bucket: "documents",
  key: "handbook.pdf",
  contentLength: 10,
  etag: "etag-1",
  versionId: "object-version-1",
};

describe("compareObjectPage", () => {
  test("classifies discovered, changed, unchanged, and deleted objects", () => {
    const decisions = compareObjectPage({
      listedObjects: [
        {
          bucket: "documents",
          key: "handbook.pdf",
          contentLength: 10,
          etag: "etag-1",
          versionId: "object-version-1",
          lastModified: new Date("2026-07-28T00:00:00.000Z"),
        },
        {
          bucket: "documents",
          key: "changed.pdf",
          contentLength: 12,
          etag: "etag-2-new",
          versionId: "object-version-2",
          lastModified: undefined,
        },
        {
          bucket: "documents",
          key: "new.pdf",
          contentLength: 1,
          etag: "etag-new",
          versionId: undefined,
          lastModified: undefined,
        },
      ],
      registeredObjects: [
        registered,
        {
          documentVersionId: "version-2",
          bucket: "documents",
          key: "changed.pdf",
          contentLength: 11,
          etag: "etag-2-old",
          versionId: "object-version-2",
        },
        {
          documentVersionId: "version-3",
          bucket: "documents",
          key: "deleted.pdf",
          contentLength: 1,
          etag: "etag-deleted",
          versionId: undefined,
        },
      ],
    });

    expect(decisions.map((decision) => decision.kind)).toStrictEqual([
      "unchanged",
      "changed",
      "discovered",
      "deleted",
    ]);
    expect(decisions[1]).toMatchObject({
      kind: "changed",
      changedFields: ["contentLength", "etag"],
    });
    expect(summarizeReconciliation(decisions)).toStrictEqual({
      discovered: 1,
      changed: 1,
      unchanged: 1,
      deleted: 1,
    });
  });

  test("rejects blank object identities", () => {
    expect(() =>
      compareObjectPage({
        listedObjects: [
          {
            bucket: "documents",
            key: "",
            contentLength: 1,
            etag: undefined,
            versionId: undefined,
            lastModified: undefined,
          },
        ],
        registeredObjects: [],
      })
    ).toThrow("bucket and key");
  });
});
