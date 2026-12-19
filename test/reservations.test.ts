import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepExpired } from '../src/jobs/expirySweeper.js';
import { createSlot, getAvailable, setup } from './helpers.js';

const ctx = setup();
const { app, pool } = ctx;

afterAll(() => ctx.close());

const hold = (slotId: number, userId = 'u1', quantity = 1) =>
  request(app).post(`/v1/slots/${slotId}/hold`).send({ userId, quantity });

describe('health', () => {
  it('liveness does not touch the database', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('readiness checks the database', async () => {
    const res = await request(app).get('/readyz');
    expect(res.status).toBe(200);
  });
});

describe('holding seats', () => {
  it('never oversells under 50 concurrent holds on 10 seats', async () => {
    const slotId = await createSlot(pool, 10);

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) => hold(slotId, `user-${i}`)),
    );

    const created = results.filter((r) => r.status === 201).length;
    const conflicts = results.filter((r) => r.status === 409).length;
    expect(created).toBe(10);
    expect(conflicts).toBe(40);
    expect(await getAvailable(pool, slotId)).toBe(0);

    const { rows } = await pool.query(
      "SELECT COALESCE(SUM(quantity), 0)::int AS n FROM reservations WHERE slot_id = $1 AND status = 'held'",
      [slotId],
    );
    expect(rows[0].n).toBe(10);
  });

  it('rejects a hold bigger than what is left', async () => {
    const slotId = await createSlot(pool, 3);
    const res = await hold(slotId, 'u1', 4);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('insufficient_availability');
    expect(await getAvailable(pool, slotId)).toBe(3);
  });

  it('returns 404 for an unknown slot and 400 for bad input', async () => {
    expect((await hold(2_000_000_000)).status).toBe(404);
    expect((await hold(1, '', 1)).status).toBe(400);
    expect((await hold(1, 'u1', 0)).status).toBe(400);
    expect((await request(app).post('/v1/slots/abc/hold').send({})).status).toBe(400);
  });

  it('shows fresh availability after a hold (cache is invalidated)', async () => {
    const slotId = await createSlot(pool, 5);
    const before = await request(app).get(`/v1/slots/${slotId}`);
    expect(before.body.available).toBe(5);

    await hold(slotId);
    const after = await request(app).get(`/v1/slots/${slotId}`);
    expect(after.body.available).toBe(4);
  });
});

describe('confirming', () => {
  it('is idempotent for the same key and rejects a different key afterwards', async () => {
    const slotId = await createSlot(pool, 2);
    const { reservation } = (await hold(slotId)).body;
    const key = `key-${Date.now()}-a`;

    const first = await request(app)
      .post(`/v1/reservations/${reservation.id}/confirm`)
      .set('Idempotency-Key', key);
    expect(first.status).toBe(200);
    expect(first.body.reservation.status).toBe('confirmed');
    expect(first.headers['idempotent-replay']).toBeUndefined();

    const replay = await request(app)
      .post(`/v1/reservations/${reservation.id}/confirm`)
      .set('Idempotency-Key', key);
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replay']).toBe('true');

    const other = await request(app)
      .post(`/v1/reservations/${reservation.id}/confirm`)
      .set('Idempotency-Key', `${key}-different`);
    expect(other.status).toBe(409);
  });

  it('confirms once when the same request arrives 10 times at once', async () => {
    const slotId = await createSlot(pool, 2);
    const { reservation } = (await hold(slotId)).body;
    const key = `key-${Date.now()}-b`;

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app).post(`/v1/reservations/${reservation.id}/confirm`).set('Idempotency-Key', key),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.headers['idempotent-replay'] === 'true')).toHaveLength(9);
  });

  it('requires an Idempotency-Key and refuses a key used elsewhere', async () => {
    const slotId = await createSlot(pool, 3);
    const a = (await hold(slotId, 'a')).body.reservation;
    const b = (await hold(slotId, 'b')).body.reservation;

    const missing = await request(app).post(`/v1/reservations/${a.id}/confirm`);
    expect(missing.status).toBe(400);

    const key = `key-${Date.now()}-c`;
    await request(app).post(`/v1/reservations/${a.id}/confirm`).set('Idempotency-Key', key);
    const reused = await request(app)
      .post(`/v1/reservations/${b.id}/confirm`)
      .set('Idempotency-Key', key);
    expect(reused.status).toBe(422);
    expect(reused.body.error).toBe('idempotency_key_reused');
  });
});

describe('releasing', () => {
  it('gives seats back exactly once, even if called twice', async () => {
    const slotId = await createSlot(pool, 4);
    const { reservation } = (await hold(slotId, 'u1', 2)).body;
    expect(await getAvailable(pool, slotId)).toBe(2);

    const first = await request(app).delete(`/v1/reservations/${reservation.id}`);
    const second = await request(app).delete(`/v1/reservations/${reservation.id}`);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await getAvailable(pool, slotId)).toBe(4);
  });

  it('cannot release a confirmed reservation', async () => {
    const slotId = await createSlot(pool, 2);
    const { reservation } = (await hold(slotId)).body;
    await request(app)
      .post(`/v1/reservations/${reservation.id}/confirm`)
      .set('Idempotency-Key', `key-${Date.now()}-d`);
    const res = await request(app).delete(`/v1/reservations/${reservation.id}`);
    expect(res.status).toBe(409);
  });
});

describe('expiry', () => {
  it('refuses to confirm an expired hold and the sweeper returns the seats', async () => {
    const slotId = await createSlot(pool, 5);
    const { reservation } = (await hold(slotId, 'u1', 3)).body;
    expect(await getAvailable(pool, slotId)).toBe(2);

    await pool.query("UPDATE reservations SET expires_at = now() - interval '1 second' WHERE id = $1", [
      reservation.id,
    ]);

    const confirm = await request(app)
      .post(`/v1/reservations/${reservation.id}/confirm`)
      .set('Idempotency-Key', `key-${Date.now()}-e`);
    expect(confirm.status).toBe(410);

    const swept = await sweepExpired(pool);
    expect(swept.expired).toBeGreaterThanOrEqual(1);
    expect(swept.slotIds).toContain(slotId);
    expect(await getAvailable(pool, slotId)).toBe(5);

    const { rows } = await pool.query('SELECT status FROM reservations WHERE id = $1', [
      reservation.id,
    ]);
    expect(rows[0].status).toBe('expired');

    // A second sweep must not give the seats back again
    await sweepExpired(pool);
    expect(await getAvailable(pool, slotId)).toBe(5);
  });
});
