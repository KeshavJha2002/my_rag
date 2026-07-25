import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { PoolClient, QueryResultRow } from "pg";
import { Database } from "./database.js";

export type MigrationFile = {
  filename: string;
  version: number;
  name: string;
  sql: string;
  checksum: string;
};

export type AppliedMigration = {
  filename: string;
  checksum: string;
};

export type MigrationPlan = {
  pending: MigrationFile[];
};

type AppliedMigrationRow = QueryResultRow & AppliedMigration;

const migrationFilenamePattern = /^(\d+)_(.+)\.sql$/;

export function calculateChecksum(contents: string): string {
  return createHash("sha256").update(contents).digest("hex");
}

export function parseMigrationFilename(filename: string): Pick<MigrationFile, "filename" | "version" | "name"> {
  const match = migrationFilenamePattern.exec(filename);

  if (match === null) {
    throw new Error(`Invalid migration filename: ${filename}`);
  }

  const versionText = match[1];
  const name = match[2];

  if (versionText === undefined || name === undefined) {
    throw new Error(`Invalid migration filename: ${filename}`);
  }

  return {
    filename,
    version: Number(versionText),
    name,
  };
}

export async function loadMigrationFiles(migrationsDir: string): Promise<MigrationFile[]> {
  const filenames = (await readdir(migrationsDir))
    .filter((filename) => filename.endsWith(".sql"))
    .sort();

  const migrations = await Promise.all(
    filenames.map(async (filename) => {
      const parsed = parseMigrationFilename(filename);
      const sql = await readFile(path.join(migrationsDir, filename), "utf8");

      return {
        ...parsed,
        sql,
        checksum: calculateChecksum(sql),
      };
    })
  );

  const seen = new Set<number>();
  for (const migration of migrations) {
    if (seen.has(migration.version)) {
      throw new Error(`Duplicate migration version: ${migration.version}`);
    }
    seen.add(migration.version);
  }

  return migrations;
}

export function planMigrations(
  migrationFiles: MigrationFile[],
  appliedMigrations: AppliedMigration[]
): MigrationPlan {
  const filesByName = new Map(migrationFiles.map((migration) => [migration.filename, migration]));

  for (const applied of appliedMigrations) {
    const file = filesByName.get(applied.filename);

    if (file === undefined) {
      throw new Error(`Applied migration is missing from disk: ${applied.filename}`);
    }

    if (file.checksum !== applied.checksum) {
      throw new Error(`Applied migration checksum changed: ${applied.filename}`);
    }
  }

  const appliedNames = new Set(appliedMigrations.map((migration) => migration.filename));

  return {
    pending: migrationFiles.filter((migration) => !appliedNames.has(migration.filename)),
  };
}

export async function ensureMigrationTable(database: Database): Promise<void> {
  await database.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

export async function getAppliedMigrations(database: Database): Promise<AppliedMigration[]> {
  return database.query<AppliedMigrationRow>(
    "SELECT filename, checksum FROM schema_migrations ORDER BY filename ASC"
  );
}

export async function applyMigration(database: Database, migration: MigrationFile): Promise<void> {
  await database.transaction(async (client: PoolClient) => {
    await client.query(migration.sql);
    await client.query(
      "INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)",
      [migration.filename, migration.checksum]
    );
  });
}

export async function runMigrations(input: {
  database: Database;
  migrationsDir: string;
}): Promise<MigrationPlan> {
  await ensureMigrationTable(input.database);

  const migrationFiles = await loadMigrationFiles(input.migrationsDir);
  const appliedMigrations = await getAppliedMigrations(input.database);
  const plan = planMigrations(migrationFiles, appliedMigrations);

  for (const migration of plan.pending) {
    await applyMigration(input.database, migration);
  }

  return plan;
}
