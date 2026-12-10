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
  ADD COLUMN IF NOT EXISTS pickup_longitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS photo_url TEXT,
  ADD COLUMN IF NOT EXISTS verified_quantity_kg NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS verified_by INT REFERENCES users (id),
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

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
  id              SERIAL PRIMARY KEY,
  listing_id      INT NOT NULL REFERENCES marketplace_listings (id),
  buyer_id        INT NOT NULL REFERENCES users (id),
  quantity_kg     NUMERIC(10, 2) NOT NULL CHECK (quantity_kg > 0),
  price_per_kg    NUMERIC(10, 2) NOT NULL,
  total_price     NUMERIC(12, 2) NOT NULL,
  credits_applied NUMERIC(12, 2) NOT NULL DEFAULT 0,
  cash_amount     NUMERIC(12, 2),
  payment_method  TEXT NOT NULL DEFAULT 'bkash' CHECK (payment_method IN ('bkash', 'nagad')),
  transaction_id  TEXT,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  verified_by     INT REFERENCES users (id),
  verified_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE marketplace_transactions
  ADD COLUMN IF NOT EXISTS credits_applied NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cash_amount NUMERIC(12, 2);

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

-- Per-district collector buy rates and household eco-credit rates per category.
CREATE TABLE IF NOT EXISTS collector_rates (
  id                SERIAL PRIMARY KEY,
  district_id       INT NOT NULL REFERENCES districts (id) ON DELETE CASCADE,
  waste_category_id INT NOT NULL REFERENCES waste_categories (id) ON DELETE CASCADE,
  rate_per_kg       NUMERIC(10, 2) NOT NULL CHECK (rate_per_kg >= 0),
  credit_per_kg     NUMERIC(10, 2) NOT NULL DEFAULT 2 CHECK (credit_per_kg >= 0),
  updated_by        INT REFERENCES users (id),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (district_id, waste_category_id)
);

-- Collector delivery batches handed over to the municipal center for intake weighing.
CREATE TABLE IF NOT EXISTS delivery_batches (
  id                SERIAL PRIMARY KEY,
  collector_id      INT NOT NULL REFERENCES users (id),
  district_id       INT NOT NULL REFERENCES districts (id),
  waste_category_id INT NOT NULL REFERENCES waste_categories (id),
  claimed_kg        NUMERIC(10, 2) NOT NULL CHECK (claimed_kg > 0),
  intake_kg         NUMERIC(10, 2) CHECK (intake_kg > 0),
  is_flagged        BOOLEAN NOT NULL DEFAULT FALSE,
  flag_note         TEXT,
  status            TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'verified', 'paid')),
  verified_by       INT REFERENCES users (id),
  verified_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS delivery_batches_district_status ON delivery_batches (district_id, status);
CREATE INDEX IF NOT EXISTS delivery_batches_collector ON delivery_batches (collector_id, created_at DESC);

ALTER TABLE pickup_requests
  ADD COLUMN IF NOT EXISTS delivery_batch_id INT REFERENCES delivery_batches (id);

-- Municipal payouts to collectors for verified delivery batches.
CREATE TABLE IF NOT EXISTS collector_payouts (
  id                SERIAL PRIMARY KEY,
  delivery_batch_id INT NOT NULL UNIQUE REFERENCES delivery_batches (id) ON DELETE CASCADE,
  collector_id      INT NOT NULL REFERENCES users (id),
  officer_id        INT NOT NULL REFERENCES users (id),
  district_id       INT NOT NULL REFERENCES districts (id),
  quantity_kg       NUMERIC(10, 2) NOT NULL CHECK (quantity_kg > 0),
  rate_per_kg       NUMERIC(10, 2) NOT NULL CHECK (rate_per_kg >= 0),
  amount            NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  payment_method    TEXT NOT NULL CHECK (payment_method IN ('bkash', 'nagad')),
  transaction_id    TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'disputed')),
  dispute_note      TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS collector_payouts_collector ON collector_payouts (collector_id, created_at DESC);
CREATE INDEX IF NOT EXISTS collector_payouts_district ON collector_payouts (district_id, created_at DESC);

-- Recycled products sold by recyclers to households (per piece/unit).
CREATE TABLE IF NOT EXISTS recycled_products (
  id          SERIAL PRIMARY KEY,
  recycler_id INT NOT NULL REFERENCES users (id),
  district_id INT NOT NULL REFERENCES districts (id),
  title       TEXT NOT NULL,
  description TEXT,
  image_url   TEXT,
  unit_price  NUMERIC(10, 2) NOT NULL CHECK (unit_price > 0),
  stock_units INT NOT NULL CHECK (stock_units >= 0),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'sold_out', 'withdrawn')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS recycled_products_status ON recycled_products (status, created_at DESC);
CREATE INDEX IF NOT EXISTS recycled_products_recycler ON recycled_products (recycler_id, created_at DESC);

-- Household orders of recycled products.
CREATE TABLE IF NOT EXISTS product_orders (
  id             SERIAL PRIMARY KEY,
  product_id     INT NOT NULL REFERENCES recycled_products (id),
  household_id   INT NOT NULL REFERENCES users (id),
  quantity       INT NOT NULL CHECK (quantity > 0),
  unit_price     NUMERIC(10, 2) NOT NULL,
  subtotal       NUMERIC(12, 2) NOT NULL,
  credits_used   NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (credits_used >= 0),
  cash_amount    NUMERIC(12, 2) NOT NULL CHECK (cash_amount >= 0),
  payment_method TEXT NOT NULL DEFAULT 'bkash' CHECK (payment_method IN ('bkash', 'nagad')),
  transaction_id TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  verified_by    INT REFERENCES users (id),
  verified_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_orders_household ON product_orders (household_id, created_at DESC);
CREATE INDEX IF NOT EXISTS product_orders_product ON product_orders (product_id, created_at DESC);

-- Eco-credit ledger for households (earned/spent/refunded) and recyclers (reimbursed/offset).
CREATE TABLE IF NOT EXISTS credit_ledger (
  id             SERIAL PRIMARY KEY,
  user_id        INT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  amount         NUMERIC(12, 2) NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN (
    'pickup_earned', 'order_spent', 'order_refunded', 'recycler_reimbursed', 'material_offset'
  )),
  reference_type TEXT,
  reference_id   INT,
  note           TEXT,
  expires_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS credit_ledger_user_created ON credit_ledger (user_id, created_at DESC);

-- Allow 'payouts' in reports.kind.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'reports_kind_check'
  ) THEN
    ALTER TABLE reports DROP CONSTRAINT reports_kind_check;
  END IF;
  ALTER TABLE reports ADD CONSTRAINT reports_kind_check CHECK (kind IN ('pickups', 'sales', 'payouts'));
END $$;
