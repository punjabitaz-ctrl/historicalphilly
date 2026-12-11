# Historical Philly direct booking

A small booking service for historicalphilly.com that runs on Cloudflare's free tier.
The website stays on GitHub Pages; this service answers at `api.historicalphilly.com`.

## What it does

| Endpoint | Purpose |
|---|---|
| `GET /api/availability?house=&from=&to=` | Booked nights for a house (Airbnb + direct + manual blocks) |
| `POST /api/quote` | Price for one house, or Hancock + Catherine together |
| `POST /api/hold` | Holds the dates for 30 minutes and opens Stripe Checkout |
| `POST /api/stripe/webhook` | Confirms paid bookings, emails the owner and the guest |
| `POST /api/inquiry` | Saves a website enquiry as a lead and emails the owner |
| `GET /ical/<house>.ics?token=` | Our direct bookings, for Airbnb to import |
| every 15 minutes | Re-reads each Airbnb calendar, releases unpaid holds, raises a double-booking alarm |

## Rules built in

- Minimum stay: 2 nights when check-in is Friday or Saturday, 3 nights otherwise.
- Stays of 30 nights or more go through an enquiry, not online booking.
- Direct price = Airbnb price (nightly prices + cleaning fee + any Airbnb guest fee) minus 10%. Taxes are added on top.
- Hancock House and Catherine House can be booked together (up to 18 guests); no other pairs.
- Airbnb's calendar is re-read at the moment a guest starts checkout, and again every 15 minutes.
- Booking stays switched off until `booking_enabled` and `taxes_confirmed` are both set to `1`.
- No guest names, emails or door codes ever go into the calendar feed or this repository.

## Setup (once the accounts exist)

1. Cloudflare: add the `historicalphilly.com` site (free plan) and switch the domain's nameservers to Cloudflare at the registrar.
   Before switching, confirm Cloudflare copied every existing DNS record, especially the GitHub Pages records and any email (MX) records.
   Keep the GitHub Pages records "DNS only" (grey cloud) so GitHub keeps serving the site's certificate.
2. From this folder:
   ```
   npx wrangler login
   npx wrangler d1 create historicalphilly        # paste the database_id into wrangler.toml
   npm run db:init
   npx wrangler secret put STRIPE_SECRET_KEY      # from Stripe > Developers > API keys
   npx wrangler secret put STRIPE_WEBHOOK_SECRET  # from the webhook created in step 3
   npx wrangler secret put RESEND_API_KEY         # resend.com, after verifying historicalphilly.com
   npx wrangler secret put NOTIFY_TO              # where booking and enquiry alerts go
   npx wrangler secret put IP_SALT                # any long random string
   npx wrangler secret put TURNSTILE_SECRET       # optional: Cloudflare Turnstile spam check
   npx wrangler deploy
   ```
3. Stripe: add a webhook to `https://api.historicalphilly.com/api/stripe/webhook` for
   `checkout.session.completed` and `checkout.session.expired`.
4. Airbnb: for each listing, copy the calendar export link (Availability > Connect calendars > Export)
   into `houses.airbnb_ical_url`, set a random `houses.ical_export_token`, and import
   `https://api.historicalphilly.com/ical/<house>.ics?token=<token>` back into the listing.
5. Enter the real prices in `rates` and `rate_overrides`, the tax lines in `settings.taxes`
   (confirmed by the accountant), then set `taxes_confirmed` and `booking_enabled` to `1`.

## Tests

`npm test` runs the pricing, calendar, Stripe signature and end-to-end booking tests
against a local SQLite copy of the database (Node 22 or later).

## Known limit

Airbnb only re-reads imported calendars every few hours. Until it does, a direct booking
is not yet blocked on Airbnb, so the owner gets an email telling them to block the dates
on Airbnb immediately, and the service alarms if an Airbnb reservation lands on a paid
direct booking.
