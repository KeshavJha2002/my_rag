import { Pool, type PoolClient, type PoolConfig, type QueryResultRow } from "pg";

export type TransactionCallback<T> = (
  client: PoolClient
) => Promise<T>;

export class Database {
  private readonly pool: Pool;

  constructor(config: PoolConfig) {
    this.pool = new Pool(config);
  }

  async query<T extends QueryResultRow>(
    text: string,
    values: unknown[] = []
  ): Promise<T[]> {
    const result = await this.pool.query<T>(text, values);
    return result.rows;
  }

  async transaction<T>(
    callback: TransactionCallback<T>
  ): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const result = await callback(client);

      await client.query("COMMIT");

      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Transaction and rollback both failed"
        );
      }

      throw error;
    } finally {
      client.release();
    }
  }

  async checkHealth(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
