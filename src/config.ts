// Load .env if it exists (real environment variables always win over the file)
try {
  process.loadEnvFile();
} catch {
  // no .env file: use the environment as is (for example inside Docker)
}

const num = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
};

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://app:app@localhost:5432/tickets',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  holdTtlSec: num(process.env.HOLD_TTL_SEC, 600),
  slotCacheTtlSec: num(process.env.SLOT_CACHE_TTL_SEC, 5),
  sweepIntervalMs: num(process.env.SWEEP_INTERVAL_MS, 30_000),
  dbPoolMax: num(process.env.DB_POOL_MAX, 20),
};
