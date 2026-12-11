import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "../src/index.js";
import { addDays, todayPhiladelphia, weekday } from "../src/dates.js";
import { makeDB } from "./d1.js";

let env, sent, stripeCalls, airbnbIcal, expireOk;
const ORIGIN = "https://historicalphilly.com";
// Next Friday at least 14 days out, so lead time and minimum stay rules are predictable.
let fri = addDays(todayPhiladelphia(), 14); while (weekday(fri) !== 5) fri = addDays(fri, 1);
const sun = addDays(fri, 2);

const call = (path, { method = "GET", body, headers = {} } = {}) =>
  worker.fetch(new Request("https://api.historicalphilly.com" + path, { method, headers: { Origin: ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env);

beforeEach(() => {
  env = { DB: makeDB(), STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_x", EMAIL: { send: async (m) => { sent.push(m); return { messageId: "m1" }; } }, NOTIFY_TO: "owner@example.com", SITE_URL: ORIGIN };
  const db = env.DB.raw;
  db.exec(`INSERT INTO rates (house_id, weekday_cents, weekend_cents, cleaning_cents) VALUES ('rodman', 30000, 40000, 15000), ('hancock', 35000, 45000, 15000), ('catherine', 30000, 40000, 15000)`);
  db.exec(`UPDATE houses SET airbnb_ical_url = 'https://airbnb.example/' || id || '.ics', ical_export_token = 'tok-' || id`);
  db.exec(`UPDATE settings SET value = '1' WHERE key IN ('booking_enabled', 'taxes_confirmed')`);
  sent = []; stripeCalls = []; airbnbIcal = {}; expireOk = true;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.startsWith("https://airbnb.example/")) {
      const h = url.split("/").pop().replace(".ics", "");
      return new Response(airbnbIcal[h] || "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n");
    }
    if (url.endsWith("/expire")) return expireOk ? Response.json({ status: "expired" }) : Response.json({ error: { message: "This Checkout Session is complete" } }, { status: 400 });
    if (url.startsWith("https://api.stripe.com/")) { stripeCalls.push(new URLSearchParams(String(init.body))); return Response.json({ id: "cs_test_" + stripeCalls.length, url: "https://checkout.stripe.com/c/pay/cs_test" }); }
    throw new Error("unexpected fetch " + url);
  };
});

// Direct subtotal plus Philadelphia 8.5% and Pennsylvania 6% hotel taxes, each rounded to the cent.
const withTax = (sub) => sub + Math.round(sub * 0.085) + Math.round(sub * 0.06);
const guest = { name: "Pat Guest", email: "pat@example.com", phone: "+1 555 0100", accept_terms: true };

function signed(event) {
  const payload = JSON.stringify(event), t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", "whsec_x").update(`${t}.${payload}`).digest("hex");
  return { method: "POST", body: payload, headers: { "Stripe-Signature": `t=${t},v1=${v1}` } };
}

test("quote: pair booking, CORS, savings", async () => {
  const r = await call("/api/quote", { method: "POST", body: { houses: ["hancock", "catherine"], checkin: fri, checkout: sun, guests: 18 } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const q = await r.json();
  assert.equal(q.items.length, 2);
  assert.equal(q.total_cents, withTax((45000 * 2 + 15000) * 0.9) + withTax((40000 * 2 + 15000) * 0.9));
  assert.equal(q.items.find((i) => i.house === "catherine").total_cents, 97898); // $855.00 + $72.68 + $51.30
  const bad = await (await call("/api/quote", { method: "POST", body: { houses: ["rodman", "catherine"], checkin: fri, checkout: sun, guests: 4 } })).json();
  assert.match(bad.errors[0], /Only Hancock House and Catherine House/);
  const tooMany = await (await call("/api/quote", { method: "POST", body: { houses: ["hancock", "catherine"], checkin: fri, checkout: sun, guests: 19 } })).json();
  assert.match(tooMany.errors[0], /up to 18/);
});

test("Airbnb reservations block dates, fetched fresh at hold time", async () => {
  const d = (s) => s.replace(/-/g, "");
  airbnbIcal.rodman = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${d(addDays(fri, 1))}\r\nDTEND;VALUE=DATE:${d(addDays(fri, 4))}\r\nUID:x1\r\nSUMMARY:Reserved\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const r = await call("/api/hold", { method: "POST", body: { house: "rodman", checkin: fri, checkout: sun, guests: 4, ...guest } });
  assert.equal(r.status, 409);
  assert.match((await r.json()).errors[0], /not available/);
  const a = await (await call(`/api/availability?house=rodman&from=${fri}&to=${addDays(fri, 7)}`)).json();
  assert.deepEqual(a.blocked, [addDays(fri, 1), addDays(fri, 2), addDays(fri, 3)]);
  assert.equal(stripeCalls.length, 0);
});

test("hold -> Stripe checkout -> webhook confirms, emails, and feeds Airbnb", async () => {
  const r = await call("/api/hold", { method: "POST", body: { house: "rodman", checkin: fri, checkout: sun, guests: 4, ...guest } });
  assert.equal(r.status, 200);
  const h = await r.json();
  assert.equal(h.checkout_url, "https://checkout.stripe.com/c/pay/cs_test");
  assert.equal(stripeCalls[0].get("line_items[0][price_data][unit_amount]"), String(withTax((40000 * 2 + 15000) * 0.9)));
  assert.equal(stripeCalls[0].get("metadata[group_id]"), h.ref);
  // the held dates are blocked for everyone else
  const second = await call("/api/hold", { method: "POST", body: { house: "rodman", checkin: fri, checkout: sun, guests: 2, ...guest, email: "other@example.com" } });
  assert.equal(second.status, 409);
  // bad signature is rejected
  assert.equal((await call("/api/stripe/webhook", { method: "POST", body: "{}", headers: { "Stripe-Signature": "t=1,v1=00" } })).status, 400);
  const ok = await call("/api/stripe/webhook", signed({ type: "checkout.session.completed", data: { object: { metadata: { group_id: h.ref }, payment_status: "paid", payment_intent: "pi_1" } } }));
  assert.equal(ok.status, 200);
  const row = env.DB.raw.prepare("SELECT status, stripe_payment_intent FROM bookings WHERE group_id = ?").get(h.ref);
  assert.deepEqual({ ...row }, { status: "confirmed", stripe_payment_intent: "pi_1" });
  assert.equal(sent.length, 2);
  assert.match(sent[0].subject, /New direct booking/);
  assert.match(sent[0].text, /Block these dates on Airbnb now/);
  assert.equal(sent[1].to[0], "pat@example.com");
  // calendar feed for Airbnb: needs the token, shows dates only
  assert.equal((await call("/ical/rodman.ics?token=wrong")).status, 404);
  const feed = await (await call("/ical/rodman.ics?token=tok-rodman")).text();
  assert.match(feed, new RegExp(`DTSTART;VALUE=DATE:${fri.replace(/-/g, "")}`));
  assert.doesNotMatch(feed, /Pat|example\.com/);
  // a repeated webhook does not send more emails
  await call("/api/stripe/webhook", signed({ type: "checkout.session.completed", data: { object: { metadata: { group_id: h.ref }, payment_status: "paid" } } }));
  assert.equal(sent.length, 2);
});

test("booking stays closed until switched on and taxes are confirmed", async () => {
  env.DB.raw.exec("UPDATE settings SET value = '0' WHERE key = 'taxes_confirmed'");
  const r = await call("/api/hold", { method: "POST", body: { house: "rodman", checkin: fri, checkout: sun, guests: 4, ...guest } });
  assert.equal(r.status, 409);
  assert.match((await r.json()).errors[0], /not open yet/);
});

test("enquiry is stored, the owner is emailed, bots and floods are stopped", async () => {
  const r = await call("/api/inquiry", { method: "POST", body: { name: "Sam", email: "sam@example.com", checkin: fri, checkout: sun, guests: 12, houses: ["hancock", "catherine"], message: "Family reunion", page: "/group-stays.html", consent_marketing: true } });
  assert.equal(r.status, 200);
  const lead = env.DB.raw.prepare("SELECT name, guests, houses, consent_marketing, status FROM leads").get();
  assert.deepEqual({ ...lead }, { name: "Sam", guests: 12, houses: "hancock,catherine", consent_marketing: 1, status: "new" });
  assert.equal(sent[0].headers["Reply-To"], "sam@example.com");
  assert.equal(sent[0].from.email, "stay@historicalphilly.com");
  await call("/api/inquiry", { method: "POST", body: { name: "Bot", email: "b@example.com", _honey: "x" } });
  assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM leads").get().n, 1);
  let last;
  for (let i = 0; i < 6; i++) last = await call("/api/inquiry", { method: "POST", body: { name: "Flood", email: "f@example.com" } });
  assert.equal(last.status, 429);
});

test("an Airbnb reservation that lands on a paid direct booking raises an alarm", async () => {
  const h = await (await call("/api/hold", { method: "POST", body: { house: "catherine", checkin: fri, checkout: sun, guests: 4, ...guest } })).json();
  await call("/api/stripe/webhook", signed({ type: "checkout.session.completed", data: { object: { metadata: { group_id: h.ref }, payment_status: "paid" } } }));
  sent.length = 0;
  airbnbIcal.catherine = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${fri.replace(/-/g, "")}\r\nDTEND;VALUE=DATE:${addDays(fri, 1).replace(/-/g, "")}\r\nUID:x2\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const waits = [];
  await worker.scheduled({}, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.match(sent[0].subject, /URGENT: possible double booking at Catherine House/);
});

test("a failed email is logged and never breaks the booking", async () => {
  env.EMAIL = { send: async () => { const e = new Error("no"); e.code = "E_SENDER_NOT_VERIFIED"; throw e; } };
  const h = await (await call("/api/hold", { method: "POST", body: { house: "hancock", checkin: fri, checkout: sun, guests: 4, ...guest } })).json();
  const r = await call("/api/stripe/webhook", signed({ type: "checkout.session.completed", data: { object: { metadata: { group_id: h.ref }, payment_status: "paid" } } }));
  assert.equal(r.status, 200);
  assert.equal(env.DB.raw.prepare("SELECT status FROM bookings WHERE group_id = ?").get(h.ref).status, "confirmed");
  assert.ok(env.DB.raw.prepare("SELECT count(*) AS n FROM event_log WHERE kind = 'email_failed'").get().n >= 1);
});

test("config tells the booking page the rules, taxes and whether booking is open", async () => {
  const c = await (await call("/api/config")).json();
  assert.equal(c.booking_enabled, true);
  assert.deepEqual(c.houses.map((h) => [h.id, h.max_guests]), [["rodman", 8], ["hancock", 10], ["catherine", 8]]);
  assert.equal(c.min_nights_weekend, 2);
  assert.deepEqual(c.taxes.map((t) => t.pct), [8.5, 6]);
  assert.match(c.cancellation_policy, /30 days/);
});

test("guest returns from Stripe without paying: dates are freed so they can try again", async () => {
  const body = { house: "rodman", checkin: fri, checkout: sun, guests: 4, ...guest };
  const h = await (await call("/api/hold", { method: "POST", body })).json();
  assert.equal((await call("/api/hold", { method: "POST", body })).status, 409, "blocked by their own hold");
  assert.equal((await call("/api/release", { method: "POST", body: { ref: "not-a-ref" } })).status, 400);
  assert.equal((await call("/api/release", { method: "POST", body: { ref: h.ref } })).status, 200);
  assert.equal(env.DB.raw.prepare("SELECT status FROM bookings WHERE group_id = ?").get(h.ref).status, "expired");
  const again = await call("/api/hold", { method: "POST", body });
  assert.equal(again.status, 200);
  // If Stripe says the session was already paid, the hold is left for the webhook to confirm.
  expireOk = false;
  const h2 = await again.json();
  assert.equal((await call("/api/release", { method: "POST", body: { ref: h2.ref } })).status, 409);
  assert.equal(env.DB.raw.prepare("SELECT status FROM bookings WHERE group_id = ?").get(h2.ref).status, "hold");
});
