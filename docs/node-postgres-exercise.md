# Node-Postgres Exercise

This exercise is intentionally separate from the platform workflows. It teaches the raw `pg` APIs before hiding them behind repository-specific code.

Run it against the local PostgreSQL service:

```bash
docker-compose up -d postgres
npm run db:exercise
docker-compose stop postgres
```

## What Problem Exists Before This

Application code needs to talk to PostgreSQL, but a single request or worker step is not the same as a database connection. Connections are expensive and stateful, while application operations are many and short-lived.

## What `Pool` Provides

`Pool` owns a small set of PostgreSQL connections and lends them out. `pool.query(...)` is good for one independent statement because it borrows and releases a connection internally.

The exercise uses:

```ts
const pool = new Pool({ connectionString });
await pool.query<Row>("SELECT $1::text AS value", ["hello"]);
```

The `$1` placeholder is a parameter. The value is sent separately from the SQL text, so PostgreSQL treats it as data, not executable SQL.

## What `RETURNING` Provides

PostgreSQL can return inserted or updated rows directly:

```sql
INSERT INTO table_name (column_name)
VALUES ($1)
RETURNING id, column_name
```

This avoids a second query to rediscover what was just written.

## Why `PoolClient` Exists

Transactions must run on one physical PostgreSQL connection. `pool.query(...)` may use different connections per statement, so transaction code must acquire a `PoolClient`:

```ts
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query("COMMIT");
} finally {
  client.release();
}
```

Invariant: every acquired client must be released exactly once.

## Rollback Behavior

If any statement in a transaction fails, the code must issue `ROLLBACK` before releasing the client. The exercise intentionally throws an error inside a transaction and verifies the balances are unchanged afterward.

## Failure Modes

- Forgetting `client.release()` leaks a pool connection.
- Forgetting `pool.end()` keeps the Node process alive.
- Calling object storage or model APIs inside a database transaction makes locks live too long.
- Interpolating user strings into SQL creates SQL injection risk.
- Running transaction statements through `pool.query(...)` can accidentally split work across connections.
