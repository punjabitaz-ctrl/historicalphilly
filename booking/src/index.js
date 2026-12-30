// Historical Philly booking API: a Cloudflare Worker with a D1 database.
import { addDays, daysBetween, isDate, nights, overlaps, todayPhiladelphia } from "./dates.js";
import { dollars, priceStay, validateStay } from "./pricing.js";
import { buildIcal, parseIcal } from "./ical.js";
import { createCheckoutSession, verifyStripeSignature } from "./stripe.js";
import { handleAdmin } from "./admin.js";

const HOUSES = ["rodman", "hancock", "catherine"];
const PAIR_MAX_GUESTS = 16;
const PAIRS_ALLOWED = [["hancock", "catherine"]]; // next door to each other

// ---------- helpers ----------
function cors(env, req) {
  const origin = req.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "https://historicalphilly.com").split(",").map((s) => s.trim());
  return allowed.includes(origin)
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type", Vary: "Origin" }
    : {};
}
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

async function sha256(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function settings(env) {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

async function log(env, kind, ref, detail) {
  await env.DB.prepare("INSERT INTO event_log (kind, ref, detail) VALUES (?, ?, ?)").bind(kind, ref ?? null, detail ? JSON.stringify(detail) : null).run();
}

async function rateLimited(env, bucket, req, limit) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const ipHash = (await sha256(ip + (env.IP_SALT || ""))).slice(0, 32);
  const hour = nowIso().slice(0, 13);
  await env.DB.prepare("INSERT INTO rate_limits (bucket, ip_hash, hour, count) VALUES (?, ?, ?, 1) ON CONFLICT(bucket, ip_hash, hour) DO UPDATE SET count = count + 1")
    .bind(bucket, ipHash, hour).run();
  const row = await env.DB.prepare("SELECT count FROM rate_limits WHERE bucket = ? AND ip_hash = ? AND hour = ?").bind(bucket, ipHash, hour).first();
  return { limited: row.count > limit, ipHash };
}

async function turnstileOk(env, token, req) {
  if (!env.TURNSTILE_SECRET) return true; // not configured yet
  if (!token) return false;
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: req.headers.get("CF-Connecting-IP") || "" });
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  return (await r.json()).success === true;
}

// Cloudflare Email Sending (send_email binding, Workers Paid plan). Failures are logged, never thrown:
// a booking must not fail because a notification could not be sent.
async function sendEmail(env, { to, subject, text, replyTo }) {
  if (!env.EMAIL || !to) return false;
  try {
    await env.EMAIL.send({
      from: { email: env.MAIL_FROM_ADDRESS || "stay@historicalphilly.com", name: env.MAIL_FROM_NAME || "Historical Philly" },
      to: [].concat(to),
      subject,
      text,
      ...(replyTo ? { headers: { "Reply-To": replyTo } } : {}),
    });
    return true;
  } catch (err) {
    await log(env, "email_failed", subject, { code: err?.code || null, message: String(err?.message || err) }).catch(() => {});
    return false;
  }
}

const clean = (v, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// ---------- availability ----------
async function blockedNights(env, houseId, from, to) {
  const now = nowIso();
  const q = (sql, ...b) => env.DB.prepare(sql).bind(...b).all().then((r) => r.results);
  const ranges = [
    ...(await q("SELECT start, end FROM external_blocks WHERE house_id = ? AND start < ? AND end > ?", houseId, to, from)),
    ...(await q("SELECT start, end FROM manual_blocks WHERE house_id = ? AND start < ? AND end > ?", houseId, to, from)),
    ...(await q("SELECT checkin AS start, checkout AS end FROM bookings WHERE house_id = ? AND checkin < ? AND checkout > ? AND (status = 'confirmed' OR (status = 'hold' AND hold_expires_at > ?))", houseId, to, from, now)),
  ];
  const set = new Set();
  for (const r of ranges) for (const n of nights(r.start > from ? r.start : from, r.end < to ? r.end : to)) set.add(n);
  return set;
}

async function isFree(env, houseId, checkin, checkout) {
  return (await blockedNights(env, houseId, checkin, checkout)).size === 0;
}

// ---------- quotes ----------
async function quote(env, body, s) {
  const houses = [...new Set(Array.isArray(body.houses) ? body.houses : [body.house])].filter(Boolean);
  const { checkin, checkout } = body;
  const guests = Number(body.guests);
  if (!houses.length || houses.some((h) => !HOUSES.includes(h))) return { ok: false, errors: ["Choose a house."] };
  if (houses.length > 1 && !PAIRS_ALLOWED.some((p) => p.length === houses.length && p.every((h) => houses.includes(h))))
    return { ok: false, errors: ["Only Hancock House and Catharine House can be booked together."] };
  const rows = await env.DB.prepare(`SELECT h.id, h.name, h.max_guests, r.weekday_cents, r.weekend_cents, r.cleaning_cents FROM houses h LEFT JOIN rates r ON r.house_id = h.id WHERE h.active = 1 AND h.id IN (${houses.map(() => "?").join(",")})`).bind(...houses).all();
  const hs = rows.results.sort((a, b) => houses.indexOf(a.id) - houses.indexOf(b.id));
  if (hs.length !== houses.length) return { ok: false, errors: ["That house is not available to book online."] };
  if (hs.some((h) => h.weekday_cents == null)) return { ok: false, errors: ["Online prices are not set up yet. Please send us an enquiry."] };
  // Hancock + Catharine together take up to 16 guests (owner's limit), not the sum of the two houses.
  const maxGuests = hs.length > 1 ? Math.min(PAIR_MAX_GUESTS, hs.reduce((a, h) => a + h.max_guests, 0)) : hs[0].max_guests;
  const errors = validateStay({ checkin, checkout, guests, maxGuests, today: todayPhiladelphia() }, s);
  if (errors.length) return { ok: false, errors };
  const items = [];
  for (const h of hs) {
    if (!(await isFree(env, h.id, checkin, checkout))) return { ok: false, errors: [`${h.name} is not available for those dates.`] };
    const ov = await env.DB.prepare("SELECT night, nightly_cents FROM rate_overrides WHERE house_id = ? AND night >= ? AND night < ?").bind(h.id, checkin, checkout).all();
    const overrides = new Map(ov.results.map((r) => [r.night, r.nightly_cents]));
    items.push({ house: h.id, name: h.name, max_guests: h.max_guests, ...priceStay({ checkin, checkout, rate: h, overrides }, s) });
  }
  const total = items.reduce((a, i) => a + i.total_cents, 0);
  const savings = items.reduce((a, i) => a + i.discount_cents, 0);
  return {
    ok: true, checkin, checkout, guests, nights: daysBetween(checkin, checkout), items, total_cents: total,
    total: dollars(total), savings_cents: s.show_savings === "1" ? savings : 0,
    taxes_confirmed: s.taxes_confirmed === "1",
  };
}

// ---------- calendar sync ----------
export async function syncHouse(env, house) {
  if (!house.airbnb_ical_url) return { house: house.id, skipped: true };
  try {
    const res = await fetch(house.airbnb_ical_url, { headers: { "User-Agent": "HistoricalPhilly-CalendarSync/1.0" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (!text.includes("BEGIN:VCALENDAR")) throw new Error("Not a calendar");
    const events = parseIcal(text).filter((e) => e.start && e.end);
    const at = nowIso();
    const stmts = [env.DB.prepare("DELETE FROM external_blocks WHERE house_id = ? AND source = 'airbnb'").bind(house.id)];
    for (const e of events) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO external_blocks (house_id, source, uid, start, end, synced_at) VALUES (?, 'airbnb', ?, ?, ?, ?)").bind(house.id, e.uid, e.start, e.end, at));
    stmts.push(env.DB.prepare("INSERT INTO sync_status (house_id, source, last_ok) VALUES (?, 'airbnb', ?) ON CONFLICT(house_id, source) DO UPDATE SET last_ok = excluded.last_ok").bind(house.id, at));
    await env.DB.batch(stmts);
    // A direct booking that now overlaps an Airbnb reservation is a double booking: flag it loudly.
    const clash = await env.DB.prepare(`SELECT b.id, b.checkin, b.checkout FROM bookings b JOIN external_blocks x ON x.house_id = b.house_id AND x.source = 'airbnb' AND x.start < b.checkout AND x.end > b.checkin WHERE b.house_id = ? AND b.status = 'confirmed'`).bind(house.id).all();
    if (clash.results.length) {
      await log(env, "double_booking", house.id, clash.results);
      await sendEmail(env, { to: env.NOTIFY_TO, subject: `URGENT: possible double booking at ${house.name}`, text: `A direct booking overlaps an Airbnb reservation:\n${JSON.stringify(clash.results, null, 2)}` });
    }
    return { house: house.id, events: events.length };
  } catch (err) {
    await env.DB.prepare("INSERT INTO sync_status (house_id, source, last_error, last_error_at) VALUES (?, 'airbnb', ?, ?) ON CONFLICT(house_id, source) DO UPDATE SET last_error = excluded.last_error, last_error_at = excluded.last_error_at").bind(house.id, String(err.message || err), nowIso()).run();
    return { house: house.id, error: String(err.message || err) };
  }
}

async function syncAll(env, only) {
  const { results } = await env.DB.prepare("SELECT * FROM houses WHERE active = 1").all();
  const out = [];
  for (const h of results) if (!only || only.includes(h.id)) out.push(await syncHouse(env, h));
  return out;
}

// ---------- holds and checkout ----------
async function createHold(env, req, body, s) {
  if (s.booking_enabled !== "1") return json({ ok: false, errors: ["Online booking is not open yet. Please send us an enquiry."] }, 409);
  if (s.taxes_confirmed !== "1") return json({ ok: false, errors: ["Online booking is not open yet. Please send us an enquiry."] }, 409);
  if ((await rateLimited(env, "hold", req, 10)).limited) return json({ ok: false, errors: ["Too many attempts. Please try again later."] }, 429);
  if (!(await turnstileOk(env, body.turnstile, req))) return json({ ok: false, errors: ["Please complete the security check."] }, 400);
  const name = clean(body.name, 120), email = clean(body.email, 200).toLowerCase(), phone = clean(body.phone, 40);
  if (!name || !emailOk(email)) return json({ ok: false, errors: ["Enter your name and a valid email address."] }, 400);
  if (body.accept_terms !== true) return json({ ok: false, errors: ["Please accept the rental agreement."] }, 400);

  // Re-read Airbnb right now, so a reservation made minutes ago still blocks the dates.
  const houses = [...new Set(Array.isArray(body.houses) ? body.houses : [body.house])].filter((h) => HOUSES.includes(h));
  await syncAll(env, houses);
  const q = await quote(env, body, s);
  if (!q.ok) return json(q, 409);

  const groupId = uid();
  const expires = new Date(Date.now() + Number(s.hold_minutes) * 60000).toISOString();
  await env.DB.batch(q.items.map((i) => env.DB.prepare(
    "INSERT INTO bookings (id, group_id, house_id, checkin, checkout, guests, status, hold_expires_at, guest_name, guest_email, guest_phone, quote_json, total_cents, terms_version) VALUES (?, ?, ?, ?, ?, ?, 'hold', ?, ?, ?, ?, ?, ?, ?)"
  ).bind(uid(), groupId, i.house, q.checkin, q.checkout, q.guests, expires, name, email, phone, JSON.stringify(i), i.total_cents, s.terms_version)));
  // Two people can race for the same dates: if another hold slipped in, keep the earlier one.
  for (const i of q.items) {
    const rivals = await env.DB.prepare("SELECT group_id FROM bookings WHERE house_id = ? AND checkin < ? AND checkout > ? AND (status = 'confirmed' OR (status = 'hold' AND hold_expires_at > ?)) ORDER BY created_at, id").bind(i.house, q.checkout, q.checkin, nowIso()).all();
    if (rivals.results.length && rivals.results[0].group_id !== groupId) {
      await env.DB.prepare("UPDATE bookings SET status = 'expired', updated_at = ? WHERE group_id = ?").bind(nowIso(), groupId).run();
      return json({ ok: false, errors: [`${i.name} was just booked by someone else for those dates.`] }, 409);
    }
  }
  const site = env.SITE_URL || "https://historicalphilly.com";
  const session = await createCheckoutSession(env, {
    lines: q.items.map((i) => ({ name: `${i.name}: ${q.checkin} to ${q.checkout} (${q.nights} nights)`, cents: i.total_cents })),
    email, groupId,
    successUrl: `${site}/book.html?status=paid&ref=${groupId}`,
    cancelUrl: `${site}/book.html?status=cancelled&ref=${groupId}`,
    expiresAt: Math.floor(Date.parse(expires) / 1000) + 60,
  });
  await env.DB.prepare("UPDATE bookings SET stripe_session_id = ?, updated_at = ? WHERE group_id = ?").bind(session.id, nowIso(), groupId).run();
  await log(env, "hold", groupId, { houses, checkin: q.checkin, checkout: q.checkout, total: q.total_cents });
  return json({ ok: true, ref: groupId, checkout_url: session.url, hold_expires_at: expires });
}

// Guest came back from Stripe without paying: close their checkout session and free the dates,
// so they can try again at once instead of being blocked by their own hold.
async function releaseHold(env, ref) {
  if (!/^[0-9a-f-]{36}$/.test(String(ref || ""))) return json({ ok: false }, 400);
  const row = await env.DB.prepare("SELECT stripe_session_id FROM bookings WHERE group_id = ? AND status = 'hold' LIMIT 1").bind(ref).first();
  if (!row) return json({ ok: true });
  if (row.stripe_session_id) {
    const r = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(row.stripe_session_id)}/expire`, { method: "POST", headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } });
    if (!r.ok) return json({ ok: false }, 409); // already paid or already closed: leave it to the webhook
  }
  await env.DB.prepare("UPDATE bookings SET status = 'expired', updated_at = ? WHERE group_id = ? AND status = 'hold'").bind(nowIso(), ref).run();
  await log(env, "released", ref, {});
  return json({ ok: true });
}

async function stripeWebhook(env, req) {
  const payload = await req.text();
  if (!(await verifyStripeSignature(payload, req.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET))) return new Response("bad signature", { status: 400 });
  const event = JSON.parse(payload);
  const obj = event.data?.object || {};
  const groupId = obj.metadata?.group_id || obj.client_reference_id;
  if (!groupId) return new Response("ok");
  if (event.type === "checkout.session.completed" && obj.payment_status === "paid") {
    const rows = (await env.DB.prepare("SELECT * FROM bookings WHERE group_id = ?").bind(groupId).all()).results;
    if (!rows.length || rows.every((r) => r.status === "confirmed")) return new Response("ok");
    await env.DB.prepare("UPDATE bookings SET status = 'confirmed', stripe_payment_intent = ?, updated_at = ? WHERE group_id = ?").bind(obj.payment_intent || null, nowIso(), groupId).run();
    // Payment arrived; make sure nothing else took the dates while the guest was paying.
    let conflict = false;
    for (const r of rows) {
      const ext = await env.DB.prepare("SELECT 1 FROM external_blocks WHERE house_id = ? AND start < ? AND end > ? LIMIT 1").bind(r.house_id, r.checkout, r.checkin).first();
      const other = await env.DB.prepare("SELECT 1 FROM bookings WHERE house_id = ? AND group_id != ? AND status = 'confirmed' AND checkin < ? AND checkout > ? LIMIT 1").bind(r.house_id, groupId, r.checkout, r.checkin).first();
      if (ext || other) conflict = true;
    }
    if (conflict) await env.DB.prepare("UPDATE bookings SET status = 'conflict', updated_at = ? WHERE group_id = ?").bind(nowIso(), groupId).run();
    const r0 = rows[0];
    const summary = rows.map((r) => `${JSON.parse(r.quote_json).name}: ${r.checkin} to ${r.checkout}, ${r.guests} guests, ${dollars(r.total_cents)}`).join("\n");
    await log(env, conflict ? "paid_conflict" : "confirmed", groupId, { summary });
    await sendEmail(env, {
      to: env.NOTIFY_TO,
      subject: conflict ? `ACTION NEEDED: paid booking overlaps another reservation (${groupId.slice(0, 8)})` : `New direct booking: ${r0.guest_name}`,
      text: `${conflict ? "This booking was paid but overlaps another reservation. Refund or move it in Stripe and contact the guest.\n\n" : "Block these dates on Airbnb now, so nobody books them there before the calendars sync.\n\n"}${summary}\n\nGuest: ${r0.guest_name} <${r0.guest_email}> ${r0.guest_phone || ""}\nRef: ${groupId}`,
    });
    if (!conflict) await sendEmail(env, {
      to: r0.guest_email, replyTo: env.NOTIFY_TO,
      subject: "Your Historical Philly booking is confirmed",
      text: `Hi ${r0.guest_name},\n\nThank you for booking directly with us. Your stay is confirmed:\n\n${summary}\n\nWe will send entry details and a house guide before you arrive. Reply to this email with any questions.\n\nHistorical Philly\nhttps://historicalphilly.com\n\nRef: ${groupId}`,
    });
  } else if (event.type === "checkout.session.expired") {
    await env.DB.prepare("UPDATE bookings SET status = 'expired', updated_at = ? WHERE group_id = ? AND status = 'hold'").bind(nowIso(), groupId).run();
  }
  return new Response("ok");
}

// ---------- enquiries ----------
async function inquiry(env, req, body) {
  if (clean(body._honey || body.website)) return json({ ok: true }); // bots fill hidden fields
  const rl = await rateLimited(env, "inquiry", req, 5);
  if (rl.limited) return json({ ok: false, errors: ["Too many messages. Please try again later."] }, 429);
  if (!(await turnstileOk(env, body.turnstile, req))) return json({ ok: false, errors: ["Please complete the security check."] }, 400);
  const name = clean(body.name, 120), email = clean(body.email, 200).toLowerCase();
  if (!name || !emailOk(email)) return json({ ok: false, errors: ["Enter your name and a valid email address."] }, 400);
  const checkin = isDate(body.checkin) ? body.checkin : null, checkout = isDate(body.checkout) ? body.checkout : null;
  const guests = Number.isInteger(Number(body.guests)) && Number(body.guests) > 0 ? Number(body.guests) : null;
  const houses = (Array.isArray(body.houses) ? body.houses : [body.house]).filter((h) => HOUSES.includes(h)).join(",") || null;
  const lead = { id: uid(), name, email, phone: clean(body.phone, 40) || null, checkin, checkout, guests, houses, message: clean(body.message, 4000) || null, source_page: clean(body.page, 200) || null, consent_marketing: body.consent_marketing === true || body.consent_marketing === "on" ? 1 : 0 };
  await env.DB.prepare("INSERT INTO leads (id, name, email, phone, checkin, checkout, guests, houses, message, source_page, consent_marketing, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(lead.id, lead.name, lead.email, lead.phone, lead.checkin, lead.checkout, lead.guests, lead.houses, lead.message, lead.source_page, lead.consent_marketing, rl.ipHash).run();
  await sendEmail(env, {
    to: env.NOTIFY_TO, replyTo: email, subject: `New enquiry: ${name}${checkin ? ` (${checkin} to ${checkout || "?"})` : ""}`,
    text: Object.entries(lead).filter(([k, v]) => v != null && k !== "id").map(([k, v]) => `${k}: ${v}`).join("\n") + `\n\nReply to this email to answer ${name}.`,
  });
  return json({ ok: true, ref: lead.id });
}

// ---------- calendar feed for Airbnb ----------
async function icalFeed(env, houseId, token) {
  const h = await env.DB.prepare("SELECT * FROM houses WHERE id = ?").bind(houseId).first();
  if (!h || !h.ical_export_token || token !== h.ical_export_token) return new Response("Not found", { status: 404 });
  const today = todayPhiladelphia();
  const b = (await env.DB.prepare("SELECT id AS uid, checkin AS start, checkout AS end FROM bookings WHERE house_id = ? AND status = 'confirmed' AND checkout >= ?").bind(houseId, today).all()).results;
  const m = (await env.DB.prepare("SELECT id AS uid, start, end FROM manual_blocks WHERE house_id = ? AND end >= ?").bind(houseId, today).all()).results;
  return new Response(buildIcal(h.name, [...b, ...m]), { headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-store" } });
}

// ---------- router ----------
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const c = cors(env, req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: c });
    try {
      const p = url.pathname;
      if (p === "/api/health") return json({ ok: true }, 200, c);
      if (p === "/admin" || p.startsWith("/admin/")) return await handleAdmin(req, env, { syncAll, log });
      if (p === "/api/stripe/webhook" && req.method === "POST") return await stripeWebhook(env, req);
      const ical = /^\/ical\/([a-z]+)\.ics$/.exec(p);
      if (ical && req.method === "GET") return await icalFeed(env, ical[1], url.searchParams.get("token"));
      const s = await settings(env);
      if (p === "/api/config" && req.method === "GET") {
        const hs = (await env.DB.prepare("SELECT id, name, max_guests FROM houses WHERE active = 1 ORDER BY rowid").all()).results;
        return json({
          ok: true, houses: hs, pairs: PAIRS_ALLOWED, pair_max_guests: PAIR_MAX_GUESTS, booking_enabled: s.booking_enabled === "1" && s.taxes_confirmed === "1",
          min_nights_weekend: Number(s.min_nights_weekend), min_nights_weekday: Number(s.min_nights_weekday), max_nights_online: Number(s.max_nights_online),
          direct_discount_pct: Number(s.direct_discount_pct), cancellation_policy: s.cancellation_policy || "", terms_version: s.terms_version,
          taxes: JSON.parse(s.taxes || "[]"),
        }, 200, { ...c, "Cache-Control": "max-age=300" });
      }
      if (p === "/api/availability" && req.method === "GET") {
        const house = url.searchParams.get("house"), from = url.searchParams.get("from"), to = url.searchParams.get("to");
        if (!HOUSES.includes(house) || !isDate(from) || !isDate(to) || to <= from || daysBetween(from, to) > 400) return json({ ok: false, errors: ["Bad request"] }, 400, c);
        const sync = await env.DB.prepare("SELECT last_ok FROM sync_status WHERE house_id = ? AND source = 'airbnb'").bind(house).first();
        return json({ ok: true, house, from, to, airbnb_connected: !!sync?.last_ok, blocked: [...(await blockedNights(env, house, from, to))].sort(), booking_enabled: s.booking_enabled === "1" }, 200, { ...c, "Cache-Control": "max-age=60" });
      }
      if (req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        if (p === "/api/quote") { const q = await quote(env, body, s); return json(q, q.ok ? 200 : 422, c); }
        if (p === "/api/hold") { const r = await createHold(env, req, body, s); return new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...c } }); }
        if (p === "/api/release") { const r = await releaseHold(env, body.ref); return new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...c } }); }
        if (p === "/api/inquiry") { const r = await inquiry(env, req, body); return new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...c } }); }
      }
      return json({ ok: false, errors: ["Not found"] }, 404, c);
    } catch (err) {
      await log(env, "error", url.pathname, { message: String(err.message || err) }).catch(() => {});
      return json({ ok: false, errors: ["Something went wrong. Please send us an enquiry instead."] }, 500, c);
    }
  },

  // Every 15 minutes: refresh the Airbnb calendars and release unpaid holds.
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      await syncAll(env);
      await env.DB.prepare("UPDATE bookings SET status = 'expired', updated_at = ? WHERE status = 'hold' AND hold_expires_at < ?").bind(nowIso(), nowIso()).run();
      await env.DB.prepare("DELETE FROM rate_limits WHERE hour < ?").bind(new Date(Date.now() - 2 * 3600000).toISOString().slice(0, 13)).run();
    })());
  },
};
