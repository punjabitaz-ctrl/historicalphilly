-- Historical Philly direct booking: Cloudflare D1 (SQLite) schema.
-- Money is stored in integer cents. Dates are 'YYYY-MM-DD'. A stay covers the
-- nights from checkin up to, not including, checkout.

CREATE TABLE IF NOT EXISTS houses (
  id TEXT PRIMARY KEY,                 -- 'rodman' | 'hancock' | 'catherine'
  name TEXT NOT NULL,
  max_guests INTEGER NOT NULL,
  airbnb_ical_url TEXT,                -- Airbnb calendar export link (secret: set in admin, not in git)
  ical_export_token TEXT,              -- random token for our own calendar feed that Airbnb imports
  active INTEGER NOT NULL DEFAULT 1
);

-- Stefne's Airbnb listing prices. Direct prices are derived from these.
CREATE TABLE IF NOT EXISTS rates (
  house_id TEXT PRIMARY KEY REFERENCES houses(id),
  weekday_cents INTEGER NOT NULL,      -- Sun-Thu nights
  weekend_cents INTEGER NOT NULL,      -- Fri and Sat nights
  cleaning_cents INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One-off nightly prices: holidays, big events, seasonal changes.
CREATE TABLE IF NOT EXISTS rate_overrides (
  house_id TEXT NOT NULL REFERENCES houses(id),
  night TEXT NOT NULL,
  nightly_cents INTEGER NOT NULL,
  note TEXT,
  PRIMARY KEY (house_id, night)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Nights blocked by other calendars (Airbnb now; Vrbo or Booking.com later).
CREATE TABLE IF NOT EXISTS external_blocks (
  house_id TEXT NOT NULL REFERENCES houses(id),
  source TEXT NOT NULL,
  uid TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (house_id, source, uid)
);

-- Owner's manual blocks (maintenance, personal use).
CREATE TABLE IF NOT EXISTS manual_blocks (
  id TEXT PRIMARY KEY,
  house_id TEXT NOT NULL REFERENCES houses(id),
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS sync_status (
  house_id TEXT NOT NULL,
  source TEXT NOT NULL,
  last_ok TEXT,
  last_error TEXT,
  last_error_at TEXT,
  PRIMARY KEY (house_id, source)
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,              -- shared by both rows when Hancock + Catherine are booked together
  house_id TEXT NOT NULL REFERENCES houses(id),
  checkin TEXT NOT NULL,
  checkout TEXT NOT NULL,
  guests INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('hold', 'confirmed', 'cancelled', 'expired', 'conflict')),
  hold_expires_at TEXT,
  guest_name TEXT NOT NULL,
  guest_email TEXT NOT NULL,
  guest_phone TEXT,
  quote_json TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  terms_version TEXT NOT NULL,
  stripe_session_id TEXT,
  stripe_payment_intent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS bookings_house_dates ON bookings (house_id, checkin, checkout);
CREATE INDEX IF NOT EXISTS bookings_group ON bookings (group_id);
CREATE INDEX IF NOT EXISTS bookings_session ON bookings (stripe_session_id);

-- Every enquiry from the website, the start of the guest pipeline.
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  checkin TEXT,
  checkout TEXT,
  guests INTEGER,
  houses TEXT,
  message TEXT,
  source_page TEXT,
  consent_marketing INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'replied', 'quoted', 'booked', 'lost', 'spam')),
  ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS leads_created ON leads (created_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  hour TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, ip_hash, hour)
);

CREATE TABLE IF NOT EXISTS event_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL,
  ref TEXT,
  detail TEXT
);
