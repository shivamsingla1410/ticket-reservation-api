import { createClient } from 'redis';

/**
 * Redis is only a cache here. Every method degrades to "cache miss" or a no-op
 * if Redis is down, so a Redis outage slows reads down but never breaks them.
 */
export interface Cache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec: number): Promise<void>;
  del(key: string): Promise<void>;
}

export function createRedisCache(url: string) {
  const client = createClient({
    url,
    socket: {
      connectTimeout: 2_000,
      reconnectStrategy: (retries) => Math.min(retries * 100, 3_000),
    },
  });

  client.on('error', (err) => console.error('redis error:', err.message));

  const cache: Cache = {
    async get(key) {
      if (!client.isReady) return null;
      try {
        return await client.get(key);
      } catch {
        return null;
      }
    },
    async set(key, value, ttlSec) {
      if (!client.isReady) return;
      try {
        await client.set(key, value, { EX: ttlSec });
      } catch {
        // cache writes are best effort
      }
    },
    async del(key) {
      if (!client.isReady) return;
      try {
        await client.del(key);
      } catch {
        // a missed delete only means slightly stale data until the TTL expires
      }
    },
  };

  return {
    cache,
    // Do not await the first connection: the app should start even if Redis is down
    connect() {
      client.connect().catch((err) => console.error('redis connect failed:', err.message));
    },
    async close() {
      try {
        if (client.isOpen) await client.close();
      } catch {
        client.destroy();
      }
    },
  };
}
