-- EcoWaste schema (PostgreSQL / Neon). Safe to run more than once.

CREATE TABLE IF NOT EXISTS divisions (
  id   SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS districts (
  id          SERIAL PRIMARY KEY,
  division_id INT  NOT NULL REFERENCES divisions (id),
  name        TEXT NOT NULL,
  UNIQUE (division_id, name)
);

CREATE TABLE IF NOT EXISTS waste_categories (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  description TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  phone         TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('household', 'collector', 'municipal_officer', 'recycler', 'admin')),
  district_id   INT REFERENCES districts (id),
  location_address TEXT,
  latitude      DOUBLE PRECISION,
  longitude     DOUBLE PRECISION,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (role = 'admin' OR district_id IS NOT NULL)
);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS location_address TEXT,
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;

-- Sessions store a hash of the token, never the token itself.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS pickup_requests (
  id                    SERIAL PRIMARY KEY,
  household_id          INT NOT NULL REFERENCES users (id),
  district_id           INT NOT NULL REFERENCES districts (id),
  waste_category_id     INT NOT NULL REFERENCES waste_categories (id),
  collector_id          INT REFERENCES users (id),
  estimated_quantity_kg NUMERIC(10, 2) NOT NULL,
  actual_quantity_kg    NUMERIC(10, 2),
  pickup_address        TEXT NOT NULL,
  pickup_latitude       DOUBLE PRECISION,
  pickup_longitude      DOUBLE PRECISION,
  description           TEXT,
  preferred_pickup_date DATE,
  scheduled_at          TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN (
    'requested', 'accepted', 'scheduled', 'in_progress',
    'collected', 'verified', 'completed', 'cancelled'
  )),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE pickup_requests
  ADD COLUMN IF NOT EXISTS pickup_latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_longitude DOUBLE PRECISION;

CREATE INDEX IF NOT EXISTS pickup_requests_district_status ON pickup_requests (district_id, status);
CREATE INDEX IF NOT EXISTS pickup_requests_household ON pickup_requests (household_id, status);
CREATE INDEX IF NOT EXISTS pickup_requests_collector ON pickup_requests (collector_id, status);

CREATE TABLE IF NOT EXISTS pickup_request_status_logs (
  id                SERIAL PRIMARY KEY,
  pickup_request_id INT NOT NULL REFERENCES pickup_requests (id) ON DELETE CASCADE,
  actor_id          INT REFERENCES users (id),
  from_status       TEXT,
  to_status         TEXT NOT NULL,
  note              TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A collector who declines a request leaves that request's queue, but the request stays open for other collectors.
CREATE TABLE IF NOT EXISTS pickup_request_rejections (
  id                SERIAL PRIMARY KEY,
  pickup_request_id INT NOT NULL REFERENCES pickup_requests (id) ON DELETE CASCADE,
  collector_id      INT NOT NULL REFERENCES users (id),
  reason            TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (pickup_request_id, collector_id)
);

-- Municipal officers list collected stock (from completed pickups in their district) for recyclers to buy.
CREATE TABLE IF NOT EXISTS marketplace_listings (
  id                SERIAL PRIMARY KEY,
  seller_id         INT NOT NULL REFERENCES users (id),
  district_id       INT NOT NULL REFERENCES districts (id),
  waste_category_id INT NOT NULL REFERENCES waste_categories (id),
  title             TEXT NOT NULL,
  description       TEXT,
  image_url         TEXT,
  quantity_kg       NUMERIC(10, 2) NOT NULL CHECK (quantity_kg > 0),
  remaining_kg      NUMERIC(10, 2) NOT NULL CHECK (remaining_kg >= 0),
  price_per_kg      NUMERIC(10, 2) NOT NULL CHECK (price_per_kg > 0),
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'sold_out', 'withdrawn')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS marketplace_listings_district_status ON marketplace_listings (district_id, status);
CREATE INDEX IF NOT EXISTS marketplace_listings_seller ON marketplace_listings (seller_id);

CREATE TABLE IF NOT EXISTS marketplace_transactions (
  id             SERIAL PRIMARY KEY,
  listing_id     INT NOT NULL REFERENCES marketplace_listings (id),
  buyer_id       INT NOT NULL REFERENCES users (id),
  quantity_kg    NUMERIC(10, 2) NOT NULL CHECK (quantity_kg > 0),
  price_per_kg   NUMERIC(10, 2) NOT NULL,
  total_price    NUMERIC(12, 2) NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'bkash' CHECK (payment_method IN ('bkash', 'nagad')),
  transaction_id TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  verified_by    INT REFERENCES users (id),
  verified_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS marketplace_transactions_buyer ON marketplace_transactions (buyer_id);

-- In-app notifications. user_id is the recipient.
CREATE TABLE IF NOT EXISTS notifications (
  id         SERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  message    TEXT NOT NULL,
  link       TEXT,
  read_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, created_at DESC);

-- Activity history. user_id is the person the entry is about (who may see it); actor_id made the change.
CREATE TABLE IF NOT EXISTS activity_logs (
  id          SERIAL PRIMARY KEY,
  user_id     INT REFERENCES users (id) ON DELETE CASCADE,
  actor_id    INT REFERENCES users (id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  detail      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS activity_logs_user ON activity_logs (user_id, created_at DESC);

-- Generated CSV reports, stored in Vercel Blob. url points at the blob.
CREATE TABLE IF NOT EXISTS reports (
  id         SERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('pickups', 'sales')),
  district_id INT REFERENCES districts (id),
  url        TEXT NOT NULL,
  row_count  INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS reports_user ON reports (user_id, created_at DESC);

-- Collector rating for a completed pickup, read by the district's municipal officer.
CREATE TABLE IF NOT EXISTS feedback (
  id                 SERIAL PRIMARY KEY,
  pickup_request_id  INT NOT NULL UNIQUE REFERENCES pickup_requests (id) ON DELETE CASCADE,
  household_id       INT NOT NULL REFERENCES users (id),
  collector_id       INT NOT NULL REFERENCES users (id),
  district_id        INT NOT NULL REFERENCES districts (id),
  rating             SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment            TEXT NOT NULL CHECK (char_length(btrim(comment)) BETWEEN 1 AND 1000),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS feedback_district_created ON feedback (district_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chat_threads (
  id         SERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_threads_user_updated ON chat_threads (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         SERIAL PRIMARY KEY,
  thread_id  INT NOT NULL REFERENCES chat_threads (id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_messages_thread_created ON chat_messages (thread_id, created_at ASC);
