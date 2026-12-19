import { Router } from 'express';
import { config } from '../config.js';
import { getSlot, invalidateSlot, type Deps } from '../services/slots.js';
import { holdSeats } from '../services/reservations.js';
import { parseHoldBody, parseId } from '../validation.js';

export function slotsRouter(deps: Deps) {
  const router = Router();

  router.get('/:id', async (req, res) => {
    const slot = await getSlot(deps, parseId(req.params.id));
    res.json(slot);
  });

  router.post('/:id/hold', async (req, res) => {
    const slotId = parseId(req.params.id);
    const { userId, quantity } = parseHoldBody(req.body);

    const reservation = await holdSeats(deps.pool, slotId, userId, quantity, config.holdTtlSec);
    await invalidateSlot(deps.cache, slotId);
    res.status(201).json({ reservation });
  });

  return router;
}
