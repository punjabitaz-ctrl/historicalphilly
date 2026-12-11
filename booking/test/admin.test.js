import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import worker from "../src/index.js";
import { resetAccessCache } from "../src/access.js";
import { makeDB } from "./d1.js";

const TEAM = "hp.cloudflareaccess.com", AUD = "aud-123", ADMIN = "https://api.historicalphilly.com";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(claims = {}, key = privateKey, kid = "k1") {
  const head = b64({ alg: "RS256", kid }), body = b64({ aud: [AUD], iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 600, email: "stefne@historicalphilly.com", ...claims });
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key).toString("base64url");
  return `${head}.${body}.${sig}`;
}

let env, stripeCalls, certFetches;
const call = (path, { method = "GET", body, token = jwt(), origin = ADMIN } = {}) =>
  worker.fetch(new Request(ADMIN + path, { method, headers: { ...(token ? { "Cf-Access-Jwt-Assertion": token } : {}), ...(origin ? { Origin: origin } : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), env);

beforeEach(() => {
  resetAccessCache();
  env = { DB: makeDB(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: "stefne@historicalphilly.com, hello@historicalphilly.com", STRIPE_SECRET_KEY: "sk_test_x", EMAIL: { send: async () => ({}) }, SITE_URL: "https://historicalphilly.com" };
  stripeCalls = []; certFetches = 0;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url === `https://${TEAM}/cdn-cgi/access/certs`) { certFetches++; return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" }] }); }
    if (url === "https://api.stripe.com/v1/refunds") { stripeCalls.push(new URLSearchParams(String(init.body))); return Response.json({ id: "re_1" }); }
    if (url.startsWith("https://airbnb.example/")) return new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n");
    throw new Error("unexpected fetch " + url);
  };
});

test("admin: only signed-in owners get in", async () => {
  assert.equal((await call("/admin", { token: null })).status, 403);
  assert.equal((await call("/admin", { token: "x.y.z" })).status, 403);
  assert.equal((await call("/admin", { token: jwt({}, other.privateKey) })).status, 403, "wrong signing key");
  assert.equal((await call("/admin", { token: jwt({ aud: ["someone-else"] }) })).status, 403, "wrong audience");
  assert.equal((await call("/admin", { token: jwt({ iss: "https://evil.cloudflareaccess.com" }) })).status, 403, "wrong issuer");
  assert.equal((await call("/admin", { token: jwt({ exp: Math.floor(Date.now() / 1000) - 5 }) })).status, 403, "expired");
  assert.equal((await call("/admin", { token: jwt({ email: "intruder@example.com" }) })).status, 403, "not on the list");
  assert.equal((await call("/admin", { token: jwt({}, privateKey, "k2") })).status, 403, "unknown key id");
  const ok = await call("/admin", { token: jwt({ email: "Hello@HistoricalPhilly.com" }) });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.match(await ok.text(), /Historical Philly admin/);
  assert.equal(certFetches, 1, "certificates are cached");
});

test("admin: writes from another site are refused", async () => {
  const r = await call("/admin/api/settings", { method: "POST", body: { key: "booking_enabled", value: "1" }, origin: "https://evil.example" });
  assert.equal(r.status, 403);
  assert.equal(env.DB.raw.prepare("SELECT value FROM settings WHERE key = 'booking_enabled'").get().value, "0");
});

test("admin: prices, event nights, blocks and settings", async () => {
  const post = async (p, body) => (await call("/admin/api/" + p, { method: "POST", body })).json();
  assert.equal((await post("rates", { house_id: "rodman", weekday_cents: 30000, weekend_cents: 40000, cleaning_cents: 15000 })).ok, true);
  assert.equal((await post("rates", { house_id: "nowhere", weekday_cents: 1, weekend_cents: 1, cleaning_cents: 1 })).ok, false);
  assert.equal((await post("override", { house_id: "rodman", from: "2027-01-01", to: "2027-01-03", nightly_cents: 60000, note: "Mummers" })).ok, true);
  assert.equal((await post("block", { house_id: "hancock", start: "2027-02-01", end: "2027-02-04", note: "Paint" })).ok, true);
  assert.equal((await post("settings", { key: "direct_discount_pct", value: "12" })).ok, true);
  assert.equal((await post("settings", { key: "direct_discount_pct", value: "abc" })).ok, false);
  assert.equal((await post("settings", { key: "NOTIFY_TO", value: "x" })).ok, false, "unknown keys are refused");
  assert.equal((await post("settings", { key: "taxes", value: "not json" })).ok, false);
  assert.equal((await post("settings", { key: "taxes", value: '[{"name":"Philadelphia Hotel Tax","pct":8.5,"under_nights":30}]' })).ok, true);
  const o = await (await call("/admin/api/overview")).json();
  assert.equal(o.admin, "stefne@historicalphilly.com");
  assert.equal(o.overrides.length, 2);
  assert.equal(o.blocks[0].note, "Paint");
  assert.equal(o.settings.direct_discount_pct, "12");
  assert.ok(o.log.some((l) => l.kind === "admin_setting"));
  assert.equal((await post("block-delete", { id: o.blocks[0].id })).ok, true);
  assert.equal((await (await call("/admin/api/overview")).json()).blocks.length, 0);
});

test("admin: Airbnb link is stored but never shown back; export link can be rotated", async () => {
  const post = async (body) => (await call("/admin/api/house", { method: "POST", body })).json();
  assert.equal((await post({ id: "rodman", airbnb_ical_url: "https://example.com/feed.ics" })).ok, false);
  assert.equal((await post({ id: "rodman", airbnb_ical_url: "https://www.airbnb.com/calendar/ical/12345.ics?s=abc123" })).ok, true);
  assert.equal((await post({ id: "rodman", new_export_token: true })).ok, true);
  const o = await (await call("/admin/api/overview")).json();
  const h = o.houses.find((x) => x.id === "rodman");
  assert.equal(h.has_airbnb, 1);
  assert.ok(!JSON.stringify(o).includes("12345.ics"), "Airbnb link not echoed");
  assert.match(h.export_url, /^https:\/\/api\.historicalphilly\.com\/ical\/rodman\.ics\?token=[0-9a-f]{48}$/);
  const feed = await worker.fetch(new Request(h.export_url), env);
  assert.equal(feed.status, 200);
});

test("admin: lead status and cancel with refund", async () => {
  const db = env.DB.raw;
  db.exec(`INSERT INTO leads (id, name, email, message, status, created_at) VALUES ('L1', 'Pat', 'pat@example.com', 'Hi', 'new', datetime('now'))`);
  const post = async (p, body) => (await call("/admin/api/" + p, { method: "POST", body })).json();
  assert.equal((await post("lead-status", { id: "L1", status: "quoted" })).ok, true);
  assert.equal((await post("lead-status", { id: "L1", status: "hacked" })).ok, false);
  assert.equal(db.prepare("SELECT status FROM leads WHERE id = 'L1'").get().status, "quoted");

  const cols = db.prepare("PRAGMA table_info(bookings)").all().filter((c) => c.notnull && c.dflt_value == null).map((c) => c.name);
  const row = (id, house) => { const v = { id, group_id: "G1", house_id: house, checkin: "2027-03-05", checkout: "2027-03-07", guests: 8, status: "confirmed", guest_name: "Pat", guest_email: "pat@example.com", total_cents: 100000, stripe_payment_intent: "pi_1", created_at: "2026-12-01", updated_at: "2026-12-01" };
    for (const c of cols) if (!(c in v)) v[c] = c.endsWith("_cents") ? 0 : "x";
    const k = Object.keys(v); db.prepare(`INSERT INTO bookings (${k}) VALUES (${k.map(() => "?")})`).run(...Object.values(v)); };
  row("B1", "hancock"); row("B2", "catherine");
  assert.equal((await post("cancel", { group_id: "G1", refund_cents: 200001 })).ok, false, "cannot refund more than paid");
  const r = await post("cancel", { group_id: "G1", refund_cents: 150000 });
  assert.equal(r.ok, true); assert.equal(r.refund_id, "re_1");
  assert.equal(stripeCalls[0].get("payment_intent"), "pi_1"); assert.equal(stripeCalls[0].get("amount"), "150000");
  assert.deepEqual(db.prepare("SELECT DISTINCT status FROM bookings WHERE group_id = 'G1'").all().map((x) => x.status), ["cancelled"]);
});
