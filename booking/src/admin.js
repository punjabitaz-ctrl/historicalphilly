// Owner's admin area at api.historicalphilly.com/admin, behind Cloudflare Access.
import { adminEmail } from "./access.js";
import { isDate, todayPhiladelphia, nights } from "./dates.js";
import { ADMIN_HTML } from "./admin-page.js";

const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const bad = (msg) => json({ ok: false, error: msg }, 400);
const HOUSES = ["rodman", "hancock", "catherine"];
const cents = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) < 10_000_000 ? Math.round(Number(v)) : null);

const SETTINGS = {
  booking_enabled: /^[01]$/, taxes_confirmed: /^[01]$/, show_savings: /^[01]$/,
  direct_discount_pct: /^\d{1,2}(\.\d+)?$/, airbnb_guest_fee_pct: /^\d{1,2}(\.\d+)?$/,
  min_nights_weekend: /^\d{1,2}$/, min_nights_weekday: /^\d{1,2}$/, max_nights_online: /^\d{1,3}$/,
  min_lead_days: /^\d{1,3}$/, max_advance_days: /^\d{1,3}$/, hold_minutes: /^\d{1,3}$/,
  cancellation_policy: /^[\s\S]{0,2000}$/, terms_version: /^[\w.-]{1,40}$/, taxes: null,
};

function randomToken() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function handleAdmin(req, env, { syncAll, log }) {
  const url = new URL(req.url);
  const who = await adminEmail(req, env);
  if (!who) return new Response("Sign in through Cloudflare Access.", { status: 403 });
  if (url.pathname === "/admin" || url.pathname === "/admin/") {
    return new Response(ADMIN_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'", "X-Frame-Options": "DENY" } });
  }
  // Writes must come from the admin page itself (blocks cross-site requests).
  if (req.method === "POST" && req.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403 });
  const DB = env.DB;
  const q = (sql, ...b) => DB.prepare(sql).bind(...b).all().then((r) => r.results);
  const p = url.pathname.replace(/^\/admin\/api\//, "");
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};

  if (p === "overview" && req.method === "GET") {
    const today = todayPhiladelphia();
    const houses = (await q("SELECT id, name, max_guests, active, airbnb_ical_url IS NOT NULL AS has_airbnb, ical_export_token FROM houses ORDER BY rowid")).map((h) => ({
      ...h, export_url: h.ical_export_token ? `${url.origin}/ical/${h.id}.ics?token=${h.ical_export_token}` : null, ical_export_token: undefined,
    }));
    return json({
      ok: true, admin: who, today, houses,
      rates: await q("SELECT * FROM rates"),
      overrides: await q("SELECT * FROM rate_overrides WHERE night >= ? ORDER BY night", today),
      blocks: await q("SELECT * FROM manual_blocks WHERE end >= ? ORDER BY start", today),
      bookings: await q("SELECT id, group_id, house_id, checkin, checkout, guests, status, guest_name, guest_email, guest_phone, total_cents, created_at FROM bookings WHERE checkout >= ? AND status IN ('confirmed','conflict','hold') ORDER BY checkin", today),
      leads: await q("SELECT * FROM leads ORDER BY created_at DESC LIMIT 100"),
      sync: await q("SELECT * FROM sync_status"),
      settings: Object.fromEntries((await q("SELECT key, value FROM settings")).map((r) => [r.key, r.value])),
      log: await q("SELECT * FROM event_log ORDER BY id DESC LIMIT 50"),
    });
  }
  if (req.method !== "POST") return bad("Unknown request");

  if (p === "rates") {
    const { house_id } = body, w = cents(body.weekday_cents), we = cents(body.weekend_cents), cl = cents(body.cleaning_cents);
    if (!HOUSES.includes(house_id) || w == null || we == null || cl == null) return bad("Enter all three prices.");
    await DB.prepare("INSERT INTO rates (house_id, weekday_cents, weekend_cents, cleaning_cents, updated_at) VALUES (?, ?, ?, ?, datetime('now')) ON CONFLICT(house_id) DO UPDATE SET weekday_cents = excluded.weekday_cents, weekend_cents = excluded.weekend_cents, cleaning_cents = excluded.cleaning_cents, updated_at = excluded.updated_at").bind(house_id, w, we, cl).run();
    await log(env, "admin_rates", house_id, { by: who, w, we, cl });
    return json({ ok: true });
  }
  if (p === "override") {
    const { house_id, from, to, note } = body, v = cents(body.nightly_cents);
    if (!HOUSES.includes(house_id) || !isDate(from) || !isDate(to) || to <= from || v == null) return bad("Choose a house, dates and a price.");
    const ns = nights(from, to);
    if (ns.length > 120) return bad("At most 120 nights at a time.");
    await DB.batch(ns.map((n) => DB.prepare("INSERT OR REPLACE INTO rate_overrides (house_id, night, nightly_cents, note) VALUES (?, ?, ?, ?)").bind(house_id, n, v, String(note || "").slice(0, 200))));
    await log(env, "admin_override", house_id, { by: who, from, to, v });
    return json({ ok: true });
  }
  if (p === "override-delete") {
    await DB.prepare("DELETE FROM rate_overrides WHERE house_id = ? AND night = ?").bind(body.house_id, body.night).run();
    return json({ ok: true });
  }
  if (p === "block") {
    const { house_id, start, end, note } = body;
    if (!HOUSES.includes(house_id) || !isDate(start) || !isDate(end) || end <= start) return bad("Choose a house and dates.");
    await DB.prepare("INSERT INTO manual_blocks (id, house_id, start, end, note) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), house_id, start, end, String(note || "").slice(0, 200)).run();
    await log(env, "admin_block", house_id, { by: who, start, end });
    return json({ ok: true });
  }
  if (p === "block-delete") {
    await DB.prepare("DELETE FROM manual_blocks WHERE id = ?").bind(body.id).run();
    return json({ ok: true });
  }
  if (p === "settings") {
    const { key } = body; let value = String(body.value ?? "");
    if (!(key in SETTINGS)) return bad("That setting cannot be changed here.");
    if (key === "taxes") {
      try {
        const t = JSON.parse(value);
        if (!Array.isArray(t) || !t.every((x) => typeof x.name === "string" && Number.isFinite(x.pct) && x.pct >= 0 && x.pct < 50)) throw 0;
        value = JSON.stringify(t);
      } catch { return bad('Taxes must look like [{"name":"…","pct":8.5,"under_nights":30}].'); }
    } else if (!SETTINGS[key].test(value)) return bad("That value is not allowed.");
    await DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
    await log(env, "admin_setting", key, { by: who, value: key === "cancellation_policy" ? "(text)" : value });
    return json({ ok: true });
  }
  if (p === "house") {
    const { id } = body;
    if (!HOUSES.includes(id)) return bad("Unknown house.");
    if (body.airbnb_ical_url !== undefined) {
      const u = String(body.airbnb_ical_url).trim();
      if (u && !/^https:\/\/([a-z0-9-]+\.)*airbnb\.[a-z.]+\/calendar\/ical\/[\w-]+\.ics(\?[\w=&.%-]*)?$/i.test(u)) return bad("Paste the Airbnb calendar export link (it ends in .ics).");
      await DB.prepare("UPDATE houses SET airbnb_ical_url = ? WHERE id = ?").bind(u || null, id).run();
    }
    if (body.new_export_token) await DB.prepare("UPDATE houses SET ical_export_token = ? WHERE id = ?").bind(randomToken(), id).run();
    if (body.active !== undefined) await DB.prepare("UPDATE houses SET active = ? WHERE id = ?").bind(body.active ? 1 : 0, id).run();
    await log(env, "admin_house", id, { by: who });
    return json({ ok: true });
  }
  if (p === "lead-status") {
    if (!["new", "replied", "quoted", "booked", "lost", "spam"].includes(body.status)) return bad("Unknown status.");
    await DB.prepare("UPDATE leads SET status = ? WHERE id = ?").bind(body.status, body.id).run();
    return json({ ok: true });
  }
  if (p === "sync") return json({ ok: true, results: await syncAll(env) });
  if (p === "cancel") {
    const rows = await q("SELECT * FROM bookings WHERE group_id = ?", body.group_id);
    if (!rows.length) return bad("Booking not found.");
    const refund = body.refund_cents == null || body.refund_cents === "" ? 0 : cents(body.refund_cents);
    if (refund == null || refund > rows.reduce((a, r) => a + r.total_cents, 0)) return bad("Refund amount is more than was paid.");
    let refundId = null;
    if (refund > 0) {
      const pi = rows[0].stripe_payment_intent;
      if (!pi) return bad("No Stripe payment found to refund.");
      const r = await fetch("https://api.stripe.com/v1/refunds", { method: "POST", headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ payment_intent: pi, amount: String(refund) }) });
      const d = await r.json();
      if (!r.ok) return bad(`Stripe refused the refund: ${d.error?.message || r.status}`);
      refundId = d.id;
    }
    await DB.prepare("UPDATE bookings SET status = 'cancelled', updated_at = datetime('now') WHERE group_id = ?").bind(body.group_id).run();
    await log(env, "admin_cancel", body.group_id, { by: who, refund, refundId });
    return json({ ok: true, refund_id: refundId });
  }
  return bad("Unknown request");
}
