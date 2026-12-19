import pg from 'pg';
import { config } from './config.js';

export type Pool = pg.Pool;

export function createPool(connectionString: string = config.databaseUrl): Pool {
  return new pg.Pool({
    connectionString,
    max: config.dbPoolMax,
    idleTimeoutMillis: 30_000,
    // Fail fast when the pool is exhausted instead of queueing forever
    connectionTimeoutMillis: 3_000,
  });
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // the original error matters more than a failed rollback
    }
    throw err;
  } finally {
    client.release();
  }
}
