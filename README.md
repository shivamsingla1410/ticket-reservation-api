# Ticket Reservation API

A small backend for holding and confirming tickets for limited-capacity slots (tours, events, classes).
The one rule it exists to enforce: **a seat is never sold twice, even when hundreds of requests arrive at the same moment.**

> Personal practice project. My professional work is under NDA, so this repo shows how I approach
> concurrency, idempotency and caching in Node.js, based on the booking and ticketing systems I have worked on.

**Stack:** Node.js 22, Express 5, TypeScript, PostgreSQL, Redis, Docker, GitHub Actions, Vitest, Autocannon

## How it works

1. A customer **holds** seats. They are removed from availability immediately and kept for 10 minutes.
2. The customer **confirms** the hold (payment succeeded) using an `Idempotency-Key`, so retries are safe.
3. If they never confirm, a background **sweeper** expires the hold and returns the seats.
4. A customer can also **release** a hold early.

```
Client -> Express API -> PostgreSQL  (source of truth, decides who gets a seat)
                     \-> Redis       (cache for availability reads only)
```

## API

| Method | Path | Description |
|---|---|---|
| GET | `/v1/slots/:id` | Slot and current availability (cached for a few seconds) |
| POST | `/v1/slots/:id/hold` | Body `{ "userId": "u1", "quantity": 2 }`. 201, or 409 if not enough seats |
| POST | `/v1/reservations/:id/confirm` | Requires `Idempotency-Key` header. 200, 409, 410 (hold expired), 422 (key reused) |
| DELETE | `/v1/reservations/:id` | Release a hold. Safe to call twice |
| GET | `/healthz` | Liveness, no I/O |
| GET | `/readyz` | Readiness, checks the database |

```bash
curl -X POST localhost:3000/v1/slots/1/hold \
  -H 'content-type: application/json' -d '{"userId":"shivam","quantity":2}'

curl -X POST localhost:3000/v1/reservations/1/confirm -H 'Idempotency-Key: order-1001'
```

## Design decisions

**Overselling is prevented in the database, not in application code.**
Holding seats is one atomic statement inside a transaction:
`UPDATE slots SET available = available - $2 WHERE id = $1 AND available >= $2`.
The condition and the decrement are evaluated together under a row lock, so two requests can never both
take the last seat. If no row is updated, the API returns 409. A `CHECK (available >= 0)` constraint is a
second line of defence.
*Trade-off:* every hold on the same slot serializes on that one row. That is fine for thousands of holds per
second on one slot, and the fix at larger scale would be splitting inventory across several counter rows.

**Confirm is idempotent.** Clients retry on timeouts, so confirming twice must not double-process.
The reservation row is locked with `SELECT ... FOR UPDATE`, and the key is stored in a `UNIQUE` column.
Same key again returns the same result with an `Idempotent-Replay: true` header. A key already used for a
different reservation returns 422.

**Expiry is handled by a sweeper, and confirm also checks the clock.** A hold that has expired but has not
been swept yet still cannot be confirmed (410), using the database clock rather than the app server's clock.
The sweeper is a single SQL statement with `FOR UPDATE SKIP LOCKED` (it never waits on a row someone is
confirming) and a Postgres advisory lock so only one instance sweeps at a time.

**Redis is a cache, never the source of truth.** Availability reads are cached for a few seconds and the cache
is deleted after each hold or release. Concurrent cache misses share one database query (single flight),
which avoids a cache stampede. If Redis is down, reads fall back to Postgres and the API keeps working.
*Trade-off:* a read can be stale for up to the cache TTL, which is acceptable because holds are always
decided by the database.

**Operational details.** Liveness and readiness are separate endpoints. The connection pool fails fast
(3 seconds) and the API returns 503 with `Retry-After` instead of hanging when the pool is exhausted.
Graceful shutdown stops accepting requests, lets in-flight ones finish, then closes the pool and Redis.
`createApp()` has no side effects, so tests use it directly.

## Run locally

```bash
cp .env.example .env
docker compose up -d postgres redis      # Postgres and Redis, schema and seed applied automatically
npm install
npm run dev                              # http://localhost:3000
```

Everything in containers: `docker compose --profile app up --build`.
To reset the database: `docker compose down -v`.

## Tests

```bash
npm test
```

Runs against real Postgres and Redis (the same containers). Highlights:
- 50 concurrent holds on 10 seats: exactly 10 succeed and 40 get 409
- The same confirm request sent 10 times at once: one real confirmation, nine replays
- Releasing twice returns the seats once
- An expired hold cannot be confirmed, and the sweeper restores seats exactly once

CI runs typecheck, build, tests and a Docker build on every push.

## Load testing

```bash
npm run loadtest:read    # 50 connections reading availability (mostly Redis hits)
npm run loadtest:hold    # 50 connections trying to hold seats on a 10 seat slot
```

What to check in the output: the hold test should show only as many 2xx responses as there were seats,
every other response a 409, and **zero 5xx**. Afterwards `GET /v1/slots/1` should report `available: 0`,
never a negative number.

## What I would add next

- Rate limiting per user on hold requests
- Metrics (request latency, pool usage, sweeper counts) with Prometheus and Grafana
- Payment provider webhook handling with the same idempotency approach
- Splitting a very hot slot's inventory across several rows
