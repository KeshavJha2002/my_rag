import { loadConfig } from "@platform/config";
import { Database } from "./database.js";
import { runMigrations } from "./migrations.js";

const migrationsDir = process.argv[2] ?? "../../migrations";
const config = loadConfig();
const database = new Database({
  connectionString: config.databaseUrl,
});

try {
  const plan = await runMigrations({ database, migrationsDir });

  for (const migration of plan.pending) {
    console.log(`applied ${migration.filename}`);
  }

  if (plan.pending.length === 0) {
    console.log("no pending migrations");
  }
} finally {
  await database.close();
}
