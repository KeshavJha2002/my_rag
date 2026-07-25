import { describe, expect, test } from "vitest";
import {
  calculateChecksum,
  parseMigrationFilename,
  planMigrations,
  type MigrationFile,
} from "./migrations.js";

function migration(filename: string, sql: string): MigrationFile {
  const parsed = parseMigrationFilename(filename);

  return {
    ...parsed,
    sql,
    checksum: calculateChecksum(sql),
  };
}

describe("migration planning", () => {
  test("parses migration filenames", () => {
    expect(parseMigrationFilename("001_enable_extensions.sql")).toStrictEqual({
      filename: "001_enable_extensions.sql",
      version: 1,
      name: "enable_extensions",
    });
  });

  test("rejects invalid migration filenames", () => {
    expect(() => parseMigrationFilename("enable_extensions.sql")).toThrow(
      "Invalid migration filename"
    );
  });

  test("plans unapplied migrations in file order", () => {
    const files = [
      migration("001_first.sql", "SELECT 1;"),
      migration("002_second.sql", "SELECT 2;"),
    ];
    const first = files[0];
    const second = files[1];

    if (first === undefined || second === undefined) {
      throw new Error("test setup failed");
    }

    expect(
      planMigrations(files, [{ filename: first.filename, checksum: first.checksum }])
    ).toStrictEqual({
      pending: [second],
    });
  });

  test("rejects edited migrations that were already applied", () => {
    const files = [migration("001_first.sql", "SELECT 1;")];

    expect(() =>
      planMigrations(files, [{ filename: "001_first.sql", checksum: "different" }])
    ).toThrow("Applied migration checksum changed");
  });

  test("rejects applied migrations missing from disk", () => {
    expect(() =>
      planMigrations([], [{ filename: "001_missing.sql", checksum: "abc" }])
    ).toThrow("Applied migration is missing from disk");
  });
});
