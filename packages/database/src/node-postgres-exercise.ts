import { loadConfig } from "@platform/config";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

type EchoRow = QueryResultRow & {
  value: string;
};

type AccountRow = QueryResultRow & {
  id: number;
  owner_name: string;
  balance_cents: number;
};

function requireOneRow<T>(rows: T[], label: string): T {
  const row = rows[0];

  if (row === undefined) {
    throw new Error(`${label} returned no rows`);
  }

  return row;
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error.
  }
}

async function runTransaction<T>(
  client: PoolClient,
  callback: () => Promise<T>
): Promise<T> {
  await client.query("BEGIN");

  try {
    const result = await callback();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await rollbackQuietly(client);
    throw error;
  }
}

const config = loadConfig();
const pool = new Pool({
  connectionString: config.databaseUrl,
});

let client: PoolClient | undefined;

try {
  const echoResult = await pool.query<EchoRow>(
    "SELECT $1::text AS value",
    ["pool.query with parameters"]
  );
  const echo = requireOneRow(echoResult.rows, "echo query");
  console.log(`pool query returned: ${echo.value}`);

  client = await pool.connect();
  console.log("acquired pool client");

  await client.query(`
    CREATE TEMP TABLE pg_exercise_accounts (
      id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      owner_name TEXT NOT NULL,
      balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0)
    )
    ON COMMIT PRESERVE ROWS
  `);

  const inserted = await runTransaction(client, async () => {
    const aliceResult = await client!.query<AccountRow>(
      `
        INSERT INTO pg_exercise_accounts (owner_name, balance_cents)
        VALUES ($1, $2)
        RETURNING id, owner_name, balance_cents
      `,
      ["alice", 1_000]
    );

    const bobResult = await client!.query<AccountRow>(
      `
        INSERT INTO pg_exercise_accounts (owner_name, balance_cents)
        VALUES ($1, $2)
        RETURNING id, owner_name, balance_cents
      `,
      ["bob", 500]
    );

    return {
      alice: requireOneRow(aliceResult.rows, "alice insert"),
      bob: requireOneRow(bobResult.rows, "bob insert"),
    };
  });

  console.log(
    `inserted accounts with RETURNING: ${inserted.alice.owner_name}=${inserted.alice.balance_cents}, ${inserted.bob.owner_name}=${inserted.bob.balance_cents}`
  );

  try {
    await runTransaction(client, async () => {
      await client!.query(
        "UPDATE pg_exercise_accounts SET balance_cents = balance_cents - $1 WHERE owner_name = $2",
        [200, "alice"]
      );
      await client!.query(
        "UPDATE pg_exercise_accounts SET balance_cents = balance_cents + $1 WHERE owner_name = $2",
        [200, "bob"]
      );

      throw new Error("intentional rollback");
    });
  } catch (error) {
    if (error instanceof Error && error.message === "intentional rollback") {
      console.log("rolled back transaction after intentional error");
    } else {
      throw error;
    }
  }

  const balancesResult = await client.query<AccountRow>(
    `
      SELECT id, owner_name, balance_cents
      FROM pg_exercise_accounts
      ORDER BY owner_name ASC
    `
  );

  const balances = balancesResult.rows
    .map((row) => `${row.owner_name}=${row.balance_cents}`)
    .join(", ");

  console.log(`balances after rollback: ${balances}`);
} finally {
  if (client !== undefined) {
    client.release();
    console.log("released pool client");
  }

  await pool.end();
  console.log("closed pool");
}
