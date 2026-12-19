import type { Pool } from '../db.js';
import { withTransaction } from '../db.js';
import { AppError } from '../errors.js';

export interface Reservation {
  id: number;
  slotId: number;
  userId: string;
  quantity: number;
  status: 'held' | 'confirmed' | 'cancelled' | 'expired';
  expiresAt: Date;
}

interface ReservationRow {
  id: number;
  slot_id: number;
  user_id: string;
  quantity: number;
  status: Reservation['status'];
  expires_at: Date;
  idempotency_key: string | null;
  is_expired?: boolean;
}

const toReservation = (r: ReservationRow): Reservation => ({
  id: r.id,
  slotId: r.slot_id,
  userId: r.user_id,
  quantity: r.quantity,
  status: r.status,
  expiresAt: r.expires_at,
});

/**
 * Hold seats. The overselling guard is a single atomic UPDATE:
 * the WHERE clause and the decrement are evaluated together under a row lock,
 * so two concurrent requests can never both take the last seat.
 */
export async function holdSeats(
  pool: Pool,
  slotId: number,
  userId: string,
  quantity: number,
  ttlSec: number,
): Promise<Reservation> {
  return withTransaction(pool, async (client) => {
    const updated = await client.query(
      `UPDATE slots SET available = available - $2
       WHERE id = $1 AND available >= $2`,
      [slotId, quantity],
    );

    if (updated.rowCount === 0) {
      const exists = await client.query('SELECT 1 FROM slots WHERE id = $1', [slotId]);
      throw exists.rowCount
        ? new AppError(409, 'insufficient_availability')
        : new AppError(404, 'slot_not_found');
    }

    const inserted = await client.query<ReservationRow>(
      `INSERT INTO reservations (slot_id, user_id, quantity, status, expires_at)
       VALUES ($1, $2, $3, 'held', now() + make_interval(secs => $4))
       RETURNING *`,
      [slotId, userId, quantity, ttlSec],
    );
    return toReservation(inserted.rows[0]);
  });
}

/**
 * Confirm a hold. Safe to retry: the same Idempotency-Key returns the same result
 * without changing anything a second time.
 */
export async function confirmReservation(
  pool: Pool,
  id: number,
  idempotencyKey: string,
): Promise<{ reservation: Reservation; replayed: boolean }> {
  try {
    return await withTransaction(pool, async (client) => {
      // Row lock: concurrent confirms and releases of this reservation queue up here
      const { rows } = await client.query<ReservationRow>(
        'SELECT *, (expires_at <= now()) AS is_expired FROM reservations WHERE id = $1 FOR UPDATE',
        [id],
      );
      const row = rows[0];
      if (!row) throw new AppError(404, 'reservation_not_found');

      if (row.status === 'confirmed') {
        if (row.idempotency_key === idempotencyKey) {
          return { reservation: toReservation(row), replayed: true };
        }
        throw new AppError(409, 'already_confirmed');
      }
      if (row.status !== 'held') throw new AppError(409, `reservation_${row.status}`);
      if (row.is_expired) throw new AppError(410, 'hold_expired');

      const updated = await client.query<ReservationRow>(
        `UPDATE reservations SET status = 'confirmed', idempotency_key = $2
         WHERE id = $1 RETURNING *`,
        [id, idempotencyKey],
      );
      return { reservation: toReservation(updated.rows[0]), replayed: false };
    });
  } catch (err) {
    // 23505 = unique_violation: this key was already used for a different reservation
    if ((err as { code?: string }).code === '23505') {
      throw new AppError(422, 'idempotency_key_reused');
    }
    throw err;
  }
}

/** Release a hold and give the seats back. Calling it twice is harmless. */
export async function releaseReservation(pool: Pool, id: number): Promise<Reservation> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<ReservationRow>(
      'SELECT * FROM reservations WHERE id = $1 FOR UPDATE',
      [id],
    );
    const row = rows[0];
    if (!row) throw new AppError(404, 'reservation_not_found');
    if (row.status === 'cancelled') return toReservation(row);
    if (row.status !== 'held') throw new AppError(409, `reservation_${row.status}`);

    const updated = await client.query<ReservationRow>(
      "UPDATE reservations SET status = 'cancelled' WHERE id = $1 RETURNING *",
      [id],
    );
    await client.query('UPDATE slots SET available = available + $2 WHERE id = $1', [
      row.slot_id,
      row.quantity,
    ]);
    return toReservation(updated.rows[0]);
  });
}
