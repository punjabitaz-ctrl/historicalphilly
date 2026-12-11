# Historical Philly direct booking

A small booking service for historicalphilly.com that runs on Cloudflare's free tier.
The website stays on GitHub Pages; this service answers at `api.historicalphilly.com`.

## What it does

| Endpoint | Purpose |
|---|---|
| `GET /api/availability?house=&from=&to=` | Booked nights for a house (Airbnb + direct + manual blocks) |
| `POST /api/quote` | Price for one house, or Hancock + Catherine together |
| `POST /api/hold` | Holds the dates for 30 minutes and opens Stripe Checkout |
| `POST /api/release` | Guest left Stripe without paying: closes the checkout and frees the dates |
| `POST /api/stripe/webhook` | Confirms paid bookings, emails the owner and the guest |
| `POST /api/inquiry` | Saves a website enquiry as a lead and emails the owner |
| `GET /ical/<house>.ics?token=` | Our direct bookings, for Airbnb to import |
| `GET /api/config` | Houses, pairs, minimum stays, discount, taxes and policy for the booking page |
| `/admin` | Owner's admin page (Cloudflare Access sign-in) |
| every 15 minutes | Re-reads each Airbnb calendar, releases unpaid holds, raises a double-booking alarm |

## Rules built in

- Minimum stay: 2 nights when check-in is Friday or Saturday, 3 nights otherwise.
- Stays of 30 nights or more go through an enquiry, not online booking.
- Direct price = Airbnb price (nightly prices + cleaning fee + any Airbnb guest fee) minus 10% (placeholder until confirmed with the owner).
- Taxes on stays under 30 nights: Philadelphia Hotel Tax 8.5% and Pennsylvania Hotel Occupancy Tax 6%, on the direct price.
- Guests pay in full at booking. Cancellation policy text lives in `settings.cancellation_policy`.
- Hancock House and Catherine House can be booked together (up to 16 guests); no other pairs.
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
   npx wrangler email sending enable historicalphilly.com   # Cloudflare Email Sending (Workers Paid plan)
   npx wrangler secret put NOTIFY_TO              # where booking and enquiry alerts go
   npx wrangler secret put IP_SALT                # any long random string
   npx wrangler secret put TURNSTILE_SECRET       # optional: Cloudflare Turnstile spam check
   npx wrangler secret put ADMIN_EMAILS           # who may open /admin, comma-separated (same as the Access policy)
   npx wrangler deploy
   ```
3. Stripe: add a webhook to `https://api.historicalphilly.com/api/stripe/webhook` for
   `checkout.session.completed` and `checkout.session.expired`.
4. Admin sign-in: in Cloudflare Zero Trust (free for up to 50 users), add a self-hosted Access
   application for `api.historicalphilly.com/admin`, allow only the owner's email addresses
   (one-time PIN by email is fine), then copy the team domain and the AUD tag into
   `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.toml` and deploy again.
   The Worker checks the Access login token itself, so the page stays closed even if Access is misconfigured.
5. Open `https://api.historicalphilly.com/admin`:
   - Houses: paste each Airbnb calendar export link (Availability > Connect calendars > Export),
     press "Create link", and import that link back into the same Airbnb listing.
   - Prices: the Airbnb nightly prices and cleaning fee; event-night prices.
   - Settings: once the accountant confirms the tax lines, set `taxes_confirmed` and
     `booking_enabled` to `1`.

## Email

Mailboxes (stefne@, hello@, stay@) run on cfmail-oss, a separate open-source Worker on the same
Cloudflare account. This service sends its booking and enquiry emails through the same Cloudflare
Email Sending, from `stay@historicalphilly.com`, with replies going to the owner's address.

## Admin page

Overview (upcoming stays, Airbnb sync health, activity log), Enquiries (status: new, replied,
quoted, booked, lost, spam), Prices, Blocked dates, Houses (calendar links) and Settings.
Cancelling a booking can refund any amount up to what was paid, through Stripe.
The Airbnb calendar link is saved but never shown again, because anyone holding it can read the calendar.

## Tests

`npm test` runs the pricing, calendar, Stripe signature and end-to-end booking tests
against a local SQLite copy of the database (Node 22 or later).

## Known limit

Airbnb only re-reads imported calendars every few hours. Until it does, a direct booking
is not yet blocked on Airbnb, so the owner gets an email telling them to block the dates
on Airbnb immediately, and the service alarms if an Airbnb reservation lands on a paid
direct booking.

## Launch checklist (before merging to main)

- [ ] Cloudflare: Workers Paid plan, D1 database, deploy, `api.historicalphilly.com` live
- [ ] Cloudflare Access on `/admin` (and the mail app); `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` set
- [ ] Email: mailboxes working (see EMAIL-SETUP.md); `NOTIFY_TO` set
- [ ] Stripe: live keys and webhook secret; one real low-value test booking, then refund it
- [ ] Airbnb calendar links pasted in admin; our feed imported into each Airbnb listing
- [ ] Real prices entered; discount, minimum stays, cancellation policy confirmed by Stefne
- [ ] Taxes confirmed by the accountant, then `taxes_confirmed` = 1
- [ ] Rental agreement approved by the attorney; remove the DRAFT banner; set `terms_version`
- [ ] Quiet hours, check-in and check-out times, minimum age and damage deposit filled in everywhere
- [ ] `book.html`: remove `noindex`, add to sitemap.xml; footer text "direct booking coming soon" updated
- [ ] `npm test` and `npm run e2e` pass; switch on `booking_enabled`
