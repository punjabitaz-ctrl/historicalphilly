-- Starting data. Prices are placeholders: Stefne replaces them with her
-- Airbnb listing prices before direct booking is switched on.
INSERT OR IGNORE INTO houses (id, name, max_guests) VALUES
  ('rodman', 'Rodman House', 8),
  ('hancock', 'Hancock House', 10),
  ('catherine', 'Catherine House', 8);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('booking_enabled', '0'),            -- stays 0 until rates, taxes, terms and Stripe are confirmed
  ('direct_discount_pct', '10'),       -- direct price is 10% below the Airbnb price
  ('airbnb_guest_fee_pct', '0'),       -- the guest service fee Airbnb adds on top of the listing price, if any
  ('min_nights_weekend', '2'),         -- check-in on Friday or Saturday
  ('min_nights_weekday', '3'),         -- check-in Sunday to Thursday
  ('max_nights_online', '29'),         -- 30+ nights by enquiry only (different city rules)
  ('min_lead_days', '1'),
  ('max_advance_days', '365'),
  ('hold_minutes', '30'),
  ('taxes', '[]'),                     -- e.g. [{"name":"Philadelphia hotel tax","pct":0}], confirmed by the accountant
  ('taxes_confirmed', '0'),
  ('terms_version', 'draft-2026-12'),
  ('show_savings', '1');
