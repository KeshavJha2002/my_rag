import { buildApp } from "./app.js";
import { loadConfig } from "@platform/config";
import { Database } from "@platform/database";

const config = loadConfig();
const database = new Database({
  connectionString: config.databaseUrl,
});

let shuttingDown = false;

const app = buildApp({
  shuttingDown: () => shuttingDown,
  logLevel: config.logLevel,
  readinessTimeoutMS: config.readinessTimeoutMS,
  dependencies: {
    database,
  },
});

async function start(): Promise<void> {
  try {
    await app.listen({
      host: config.host,
      port: config.port,
    });
  } catch (error) {
    app.log.fatal({ error }, "Failed to start registry API");
    process.exitCode = 1;
  }
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if(shuttingDown) {
    return;
  }

  shuttingDown = true;
  app.log.info({ signal }, "Graceful shutdown started");

  const forceExitTimer = setTimeout(() => {
    app.log.fatal("Graceful shutdown deadline exceeded");
    process.exit(1);
  }, config.shutdownTimeoutMS);

  forceExitTimer.unref();

  try {
    await app.close();
    await database.close();
    app.log.info("Graceful shutdown completed");
  } catch (error) {
    app.log.error({ error }, "Graceful shutdown failed");
    process.exitCode = 1;
  } finally {
    clearTimeout(forceExitTimer);
  }
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

void start();
