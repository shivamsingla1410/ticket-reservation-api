import { createApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db.js';
import { createRedisCache } from './redis.js';
import { startSweeper } from './jobs/expirySweeper.js';

const pool = createPool();
const redis = createRedisCache(config.redisUrl);
redis.connect();

const app = createApp({ pool, cache: redis.cache });
const server = app.listen(config.port, () => {
  console.log(`ticket-reservation-api listening on ${config.port}`);
});

const stopSweeper = startSweeper(pool, redis.cache, config.sweepIntervalMs);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);

  stopSweeper();
  // Stop accepting new connections, let in-flight requests finish
  server.close(async () => {
    await pool.end();
    await redis.close();
    process.exit(0);
  });
  // Safety net so a stuck connection cannot block the deploy forever
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
