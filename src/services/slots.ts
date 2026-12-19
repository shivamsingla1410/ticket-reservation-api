import type { Cache } from '../redis.js';
import type { Pool } from '../db.js';
import { config } from '../config.js';
import { AppError } from '../errors.js';

export interface SlotView {
  id: number;
  name: string;
  capacity: number;
  available: number;
}

export interface Deps {
  pool: Pool;
  cache: Cache;
}

const slotKey = (id: number) => `slot:${id}`;

// If 50 requests miss the cache at once, only one of them queries Postgres
const inflight = new Map<string, Promise<SlotView>>();

export async function getSlot({ pool, cache }: Deps, id: number): Promise<SlotView> {
  const key = slotKey(id);

  const cached = await cache.get(key);
  if (cached) return JSON.parse(cached) as SlotView;

  const existing = inflight.get(key);
  if (existing) return existing;

  const load = (async () => {
    const { rows } = await pool.query<SlotView>(
      'SELECT id, name, capacity, available FROM slots WHERE id = $1',
      [id],
    );
    if (rows.length === 0) throw new AppError(404, 'slot_not_found');
    // Short TTL: availability is only a hint. Holds are always decided by the database.
    await cache.set(key, JSON.stringify(rows[0]), config.slotCacheTtlSec);
    return rows[0];
  })().finally(() => inflight.delete(key));

  inflight.set(key, load);
  return load;
}

export function invalidateSlot(cache: Cache, id: number): Promise<void> {
  return cache.del(slotKey(id));
}
