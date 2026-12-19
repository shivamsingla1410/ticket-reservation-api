import { Router } from 'express';
import { invalidateSlot, type Deps } from '../services/slots.js';
import { confirmReservation, releaseReservation } from '../services/reservations.js';
import { parseId, parseIdempotencyKey } from '../validation.js';

export function reservationsRouter(deps: Deps) {
  const router = Router();

  router.post('/:id/confirm', async (req, res) => {
    const id = parseId(req.params.id);
    const key = parseIdempotencyKey(req.header('idempotency-key'));

    const { reservation, replayed } = await confirmReservation(deps.pool, id, key);
    if (replayed) res.setHeader('Idempotent-Replay', 'true');
    res.json({ reservation });
  });

  router.delete('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const reservation = await releaseReservation(deps.pool, id);
    await invalidateSlot(deps.cache, reservation.slotId);
    res.json({ reservation });
  });

  return router;
}
