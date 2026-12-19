import type { Pool } from '../db.js';
import { withTransaction } from '../db.js';
import type { Cache } from '../redis.js';
import { invalidateSlot } from '../services/slots.js';

const SWEEPER_LOCK_ID = 727_001;

/**
 * Mark expired holds as expired and give their seats back, in one statement.
 * - pg_try_advisory_xact_lock: only one API instance sweeps at a time
 * - FOR UPDATE SKIP LOCKED: never waits on a reservation someone is confirming right now
 */
export async function sweepExpired(pool: Pool): Promise<{ expired: number; slotIds: number[] }> {
  return withTransaction(pool, async (client) => {
    const lock = await client.query<{ got: boolean }>(
      'SELECT pg_try_advisory_xact_lock($1) AS got',
      [SWEEPER_LOCK_ID],
    );
    if (!lock.rows[0].got) return { expired: 0, slotIds: [] };

    const { rows } = await client.query<{ expired: number; slot_ids: number[] }>(
      `WITH expired AS (
         UPDATE reservations SET status = 'expired'
         WHERE id IN (
           SELECT id FROM reservations
           WHERE status = 'held' AND expires_at <= now()
           FOR UPDATE SKIP LOCKED
         )
         RETURNING slot_id, quantity
       ),
       totals AS (
         SELECT slot_id, SUM(quantity)::int AS qty FROM expired GROUP BY slot_id
       ),
       restored AS (
         UPDATE slots s SET available = s.available + t.qty
         FROM totals t WHERE s.id = t.slot_id
         RETURNING s.id AS id
       )
       SELECT (SELECT count(*) FROM expired)::int AS expired,
              COALESCE((SELECT array_agg(id) FROM restored), '{}'::int[]) AS slot_ids`,
    );
    return { expired: rows[0].expired, slotIds: rows[0].slot_ids };
  });
}

export function startSweeper(pool: Pool, cache: Cache, intervalMs: number): () => void {
  let running = false;

  const timer = setInterval(async () => {
    if (running) return; // never overlap two sweeps in one process
    running = true;
    try {
      const { expired, slotIds } = await sweepExpired(pool);
      await Promise.all(slotIds.map((id) => invalidateSlot(cache, id)));
      if (expired > 0) console.log(`sweeper released ${expired} expired holds`);
    } catch (err) {
      console.error('sweeper failed:', (err as Error).message);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
