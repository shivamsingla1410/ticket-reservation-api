CREATE TABLE IF NOT EXISTS slots (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  capacity INT NOT NULL CHECK (capacity >= 0),
  -- The CHECK is a second line of defence: even a buggy query cannot oversell
  available INT NOT NULL CHECK (available >= 0 AND available <= capacity)
);

CREATE TABLE IF NOT EXISTS reservations (
  id SERIAL PRIMARY KEY,
  slot_id INT NOT NULL REFERENCES slots(id),
  user_id TEXT NOT NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL DEFAULT 'held'
    CHECK (status IN ('held', 'confirmed', 'cancelled', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The sweeper looks up held reservations by expiry time
CREATE INDEX IF NOT EXISTS reservations_held_expiry_idx
  ON reservations (expires_at) WHERE status = 'held';
