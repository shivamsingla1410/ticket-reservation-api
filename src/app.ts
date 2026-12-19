import express, { type NextFunction, type Request, type Response } from 'express';
import { AppError } from './errors.js';
import type { Deps } from './services/slots.js';
import { slotsRouter } from './routes/slots.js';
import { reservationsRouter } from './routes/reservations.js';

/** Builds the app. It never calls listen(), so tests and the server can both use it. */
export function createApp(deps: Deps) {
  const app = express();
  app.use(express.json({ limit: '10kb' }));

  // Liveness: no I/O, so the platform never kills a healthy process because the DB is slow
  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  // Readiness: can this instance actually serve traffic?
  app.get('/readyz', async (_req, res) => {
    try {
      await deps.pool.query('SELECT 1');
      res.json({ ready: true });
    } catch {
      res.status(503).json({ ready: false });
    }
  });

  app.use('/v1/slots', slotsRouter(deps));
  app.use('/v1/reservations', reservationsRouter(deps));

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  // Express 5 forwards rejected promises from async handlers to this handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.code });
      return;
    }
    const e = err as { type?: string; message?: string };
    if (e.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid_json' });
      return;
    }
    if (e.type === 'entity.too.large') {
      res.status(413).json({ error: 'payload_too_large' });
      return;
    }
    if (e.message?.includes('timeout exceeded when trying to connect')) {
      // Pool exhausted: tell clients to back off instead of hanging
      res.setHeader('Retry-After', '1');
      res.status(503).json({ error: 'service_busy' });
      return;
    }
    console.error('unhandled error:', err);
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}
