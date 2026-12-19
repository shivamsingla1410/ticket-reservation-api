import { createApp } from '../src/app.js';
import { createPool, type Pool } from '../src/db.js';
import { createRedisCache } from '../src/redis.js';
import { config } from '../src/config.js';

const databaseUrl = config.databaseUrl;
const redisUrl = config.redisUrl;

export function setup() {
  const pool = createPool(databaseUrl);
  const redis = createRedisCache(redisUrl);
  redis.connect();
  const app = createApp({ pool, cache: redis.cache });

  return {
    pool,
    app,
    async close() {
      await pool.end();
      await redis.close();
    },
  };
}

/** Each test creates its own slot, so tests never interfere with each other */
export async function createSlot(pool: Pool, capacity: number): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    'INSERT INTO slots (name, capacity, available) VALUES ($1, $2, $2) RETURNING id',
    [`test-slot-${Date.now()}`, capacity],
  );
  return rows[0].id;
}

export async function getAvailable(pool: Pool, slotId: number): Promise<number> {
  const { rows } = await pool.query<{ available: number }>(
    'SELECT available FROM slots WHERE id = $1',
    [slotId],
  );
  return rows[0].available;
}
