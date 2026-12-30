// Browser test of book.html and enquiry.js against the real Worker code (Stripe and Airbnb faked).
// Run: npm run e2e   (uses the Playwright installed on the machine)
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { execSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = require(path.join(execSync("npm root -g").toString().trim(), "playwright"))); }
const worker = (await import("../src/index.js")).default;
const { makeDB } = await import("./d1.js");
const { addDays, todayPhiladelphia, weekday } = await import("../src/dates.js");
const SITE = path.resolve(new URL("../..", import.meta.url).pathname);
const SHOTS = process.env.SHOTS;
// Apply the production security headers (from _headers) to every page, so a policy that blocks
// something the booking page needs fails this test.
const HEADERS = Object.fromEntries((await readFile(path.join(SITE, "_headers"), "utf8")).split("\n/*\n")[1].split("\n\n")[0].split("\n").filter((l) => /^\s+\S+:/.test(l)).map((l) => { const i = l.indexOf(":"); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".webp": "image/webp" };

function makeEnv({ enabled, synced = false }) {
  const env = { DB: makeDB(), STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_x", NOTIFY_TO: "owner@example.com", SITE_URL: "https://historicalphilly.com", ALLOWED_ORIGINS: "https://historicalphilly.com", EMAIL: { send: async () => ({}) } };
  env.DB.raw.exec(`INSERT INTO rates (house_id, weekday_cents, weekend_cents, cleaning_cents) VALUES ('rodman',30000,40000,15000),('hancock',35000,45000,15000),('catherine',30000,40000,15000)`);
  env.DB.raw.exec(`UPDATE settings SET value = '${enabled ? 1 : 0}' WHERE key = 'booking_enabled'`);
  if (synced) env.DB.raw.exec(`INSERT INTO sync_status (house_id, source, last_ok) VALUES ('rodman','airbnb','now')`);
  return env;
}
// Every page in the browser talks to this: site files from disk, the API from the Worker, everything else blocked.
async function open(browser, { env, apiDown = false, url, viewport }) {
  const ctx = await browser.newContext({ viewport: viewport || { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const log = { errors: [], formsubmit: [], stripe: [], api: [] };
  page.on("pageerror", (e) => log.errors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) log.errors.push("CSP: " + m.text()); });
  await page.route("**/*", async (route) => {
    const r = route.request(), u = new URL(r.url());
    if (u.host === "historicalphilly.com") {
      const file = path.join(SITE, u.pathname === "/" ? "index.html" : u.pathname);
      if (!file.startsWith(SITE)) return route.fulfill({ status: 404 });
      try { return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || "application/octet-stream", headers: path.extname(file) === ".html" ? HEADERS : {}, body: await readFile(file) }); } catch { return route.fulfill({ status: 404, body: "nf" }); }
    }
    if (u.host === "api.historicalphilly.com") {
      if (apiDown) return route.abort("namenotresolved");
      log.api.push(u.pathname);
      const res = await worker.fetch(new Request(r.url(), { method: r.method(), headers: r.headers(), body: r.postData() ?? undefined }), env);
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    }
    if (u.host === "formsubmit.co") { log.formsubmit.push(new URLSearchParams(r.postData() || "")); return route.fulfill({ status: 200, contentType: "text/html", body: "<p>formsubmit ok</p>" }); }
    if (u.host === "checkout.stripe.com") return route.fulfill({ status: 200, contentType: "text/html", body: "<p>stripe checkout</p>" });
    return route.abort();
  });
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.startsWith("https://api.stripe.com/")) { log.stripe.push(url); return url.endsWith("/expire") ? Response.json({ status: "expired" }) : Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" }); }
    throw new Error("unexpected fetch " + url);
  };
  await page.goto(url);
  return { page, ctx, log };
}

let fri = addDays(todayPhiladelphia(), 21); while (weekday(fri) !== 5) fri = addDays(fri, 1);
const sun = addDays(fri, 2);
const browser = await chromium.launch();
const results = [];
async function check(name, fn) { try { await fn(); results.push(["ok", name]); } catch (e) { results.push(["FAIL", name, e.message]); } }

await check("booking service down: page still takes enquiries through FormSubmit", async () => {
  const { page, ctx, log } = await open(browser, { env: makeEnv({ enabled: true }), apiDown: true, url: "https://historicalphilly.com/book.html" });
  await page.waitForTimeout(300);
  assert.equal(await page.isVisible("#cal"), false); assert.equal(await page.isVisible("#next"), false); assert.equal(await page.isVisible(".legend"), false);
  assert.equal(await page.isVisible("#checkin"), true); assert.equal(await page.isVisible("#checkout"), true);
  assert.equal(await page.textContent("#go"), "Send enquiry");
  await page.fill("#checkin", fri); await page.dispatchEvent("#checkin", "change");
  await page.fill("#checkout", sun); await page.dispatchEvent("#checkout", "change");
  await page.fill("[name=name]", "Pat Guest"); await page.fill("[name=email]", "pat@example.com");
  await Promise.all([page.waitForURL(/formsubmit/), page.click("#go")]);
  assert.equal(log.formsubmit[0].get("checkin"), fri);
  assert.equal(log.formsubmit[0].get("name"), "Pat Guest");
  assert.deepEqual(log.errors, []);
  await ctx.close();
});

await check("booking switched off: live price shown, enquiry saved as a lead", async () => {
  const env = makeEnv({ enabled: false });
  const { page, ctx, log } = await open(browser, { env, url: `https://historicalphilly.com/book.html?house=hancock,catherine&checkin=${fri}&checkout=${sun}&guests=16` });
  await page.waitForSelector("#quote table");
  assert.equal(await page.isVisible("#cal"), false, "Airbnb calendars not read yet: calendar stays hidden");
  assert.match(await page.textContent("#quote"), /Total \(USD\)/);
  assert.match(await page.textContent("#quote"), /Philadelphia Hotel Tax/);
  assert.equal(await page.textContent("#go"), "Send enquiry");
  assert.equal(await page.isHidden("#termsbox"), true);
  await page.fill("[name=name]", "Pat Guest"); await page.fill("[name=email]", "pat@example.com"); await page.fill("[name=message]", "Family reunion");
  await Promise.all([page.waitForURL(/status=sent/), page.click("#go")]);
  await page.waitForSelector("#bkstatus:not([hidden])");
  const lead = env.DB.raw.prepare("SELECT * FROM leads").get();
  assert.equal(lead.houses, "hancock,catherine"); assert.equal(lead.guests, 16); assert.equal(lead.checkin, fri); assert.equal(lead.source_page, "book.html");
  assert.equal(log.formsubmit.length, 0);
  assert.deepEqual(log.errors, []);
  await ctx.close();
});

await check("booking on: pick dates on the calendar, accept terms, go to Stripe", async () => {
  const env = makeEnv({ enabled: true, synced: true });
  env.DB.raw.exec(`INSERT INTO external_blocks (house_id, source, uid, start, end, synced_at) VALUES ('rodman','airbnb','x','${addDays(fri, 7)}','${addDays(fri, 9)}','now')`);
  const { page, ctx, log } = await open(browser, { env, url: "https://historicalphilly.com/book.html" });
  await page.waitForFunction(() => !document.getElementById("calbox").hidden);
  const month = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "long" });
  for (let i = 0; i < 14 && !(await page.isVisible(`.mon h3:text-is("${month(fri)} ${fri.slice(0, 4)}")`)); i++) { await page.click("#next"); await page.waitForTimeout(80); }
  const blockedLabel = new Date(addDays(fri, 7) + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });
  if (fri.slice(0, 7) === addDays(fri, 7).slice(0, 7) || true) {
    const b = page.locator(`button[aria-label^="${blockedLabel}"]`);
    if (await b.count()) assert.equal(await b.isDisabled(), true, "Airbnb night cannot be a check-in");
  }
  const label = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });
  await page.click(`button[aria-label^="${label(fri)}"]`);
  await page.click(`button[aria-label^="${label(sun)}"]`);
  await page.waitForSelector("#quote table");
  assert.equal(await page.inputValue("#checkin"), fri); assert.equal(await page.inputValue("#checkout"), sun);
  assert.match(await page.textContent("#quote"), /You save/);
  assert.equal(await page.textContent("#go"), "Continue to secure payment");
  if (SHOTS) await page.screenshot({ path: SHOTS + "/book-desktop.png", fullPage: true });
  await page.fill("[name=name]", "Pat Guest"); await page.fill("[name=email]", "pat@example.com");
  await page.click("#go");
  assert.match(await page.textContent("#formerr"), /rental agreement/);
  await page.check("#terms");
  await Promise.all([page.waitForURL(/checkout\.stripe\.com/), page.click("#go")]);
  const b = env.DB.raw.prepare("SELECT * FROM bookings").get();
  assert.equal(b.status, "hold"); assert.equal(b.checkin, fri); assert.equal(b.guest_email, "pat@example.com");
  assert.deepEqual(log.errors, []);
  await ctx.close();
});

await check("back from Stripe without paying: dates released (phone screen)", async () => {
  const env = makeEnv({ enabled: true, synced: true });
  env.DB.raw.exec(`INSERT INTO bookings (id, group_id, house_id, checkin, checkout, guests, status, hold_expires_at, guest_name, guest_email, quote_json, total_cents, terms_version, stripe_session_id) VALUES ('b1','11111111-2222-3333-4444-555555555555','rodman','${fri}','${sun}',4,'hold','2999-01-01T00:00:00Z','Pat','pat@example.com','{}',1,'t','cs_test_1')`);
  const { page, ctx, log } = await open(browser, { env, url: "https://historicalphilly.com/book.html?status=cancelled&ref=11111111-2222-3333-4444-555555555555", viewport: { width: 390, height: 844 } });
  await page.waitForSelector("#bkstatus:not([hidden])");
  await page.waitForFunction(() => !document.getElementById("calbox").hidden);
  await page.waitForTimeout(300);
  assert.ok(log.api.includes("/api/release"));
  assert.equal(env.DB.raw.prepare("SELECT status FROM bookings").get().status, "expired");
  if (SHOTS) await page.screenshot({ path: SHOTS + "/book-mobile.png", fullPage: true });
  assert.deepEqual(log.errors, []);
  await ctx.close();
});

await check("site enquiry forms: saved as leads, FormSubmit when the service is down", async () => {
  const env = makeEnv({ enabled: false });
  let { page, ctx, log } = await open(browser, { env, url: "https://historicalphilly.com/group-stays.html" });
  const f = page.locator("form.sign").first();
  await f.locator("[name=name]").fill("Sam"); await f.locator("[name=email]").fill("sam@example.com");
  await f.locator("[name=trip]").selectOption("Game weekend"); await f.locator("[name=message]").fill("Eagles game, 12 people");
  await f.locator("button[type=submit]").click();
  await page.waitForSelector(".sent", { state: "visible" });
  const lead = env.DB.raw.prepare("SELECT * FROM leads").get();
  assert.match(lead.message, /^Trip: Game weekend\nEagles game/); assert.equal(lead.source_page, "group-stays.html"); assert.equal(log.formsubmit.length, 0);
  await ctx.close();
  ({ page, ctx, log } = await open(browser, { env, apiDown: true, url: "https://historicalphilly.com/hancock-house.html" }));
  const g = page.locator("form.sign").first();
  await g.locator("[name=name]").fill("Sam"); await g.locator("[name=email]").fill("sam@example.com");
  await Promise.all([page.waitForURL(/formsubmit/), g.locator("button[type=submit]").click()]);
  assert.equal(log.formsubmit[0].get("email"), "sam@example.com");
  await ctx.close();
});

await check("every enquiry form: offers box starts unchecked, and only a checked box means consent", async () => {
  await Promise.all(["index", "rodman-house", "hancock-house", "catharine-house", "group-stays", "medical", "gameday"].map(async (p) => {
    for (const tick of [false, true]) for (const apiDown of [false, true]) {
      const env = makeEnv({ enabled: false }), at = `${p} tick=${tick} apiDown=${apiDown}`;
      const { page, ctx, log } = await open(browser, { env, apiDown, url: `https://historicalphilly.com/${p}.html` });
      const f = page.locator("form.sign");
      assert.equal(await f.count(), 1, at);
      assert.equal(await f.locator("button[type=submit]").textContent(), "Send my question", at);
      assert.equal(await f.locator("[name=consent_marketing]").isChecked(), false, at);
      await f.locator("[name=name]").fill("Sam"); await f.locator("[name=email]").fill("sam@example.com");
      if (tick) await f.locator("[name=consent_marketing]").check();
      if (apiDown) {
        await Promise.all([page.waitForURL(/formsubmit/), f.locator("button[type=submit]").click()]);
        assert.equal(log.formsubmit[0].get("consent_marketing"), tick ? "on" : null, at);
      } else {
        await f.locator("button[type=submit]").click();
        await page.waitForSelector(".sent", { state: "visible" });
        assert.equal(env.DB.raw.prepare("SELECT consent_marketing AS c FROM leads").get().c, tick ? 1 : 0, at);
      }
      // The map library (Leaflet, "L") comes from unpkg.com, which this test blocks.
      assert.deepEqual(log.errors.filter((e) => e !== "L is not defined"), [], at);
      await ctx.close();
    }
  }));
});

await check("old Catherine House address goes to the new page", async () => {
  const { page, ctx } = await open(browser, { env: makeEnv({ enabled: false }), url: "https://historicalphilly.com/catherine-house.html" });
  await page.waitForURL(/catharine-house\.html$/);
  assert.match(await page.title(), /^Catharine House/);
  await ctx.close();
});

await browser.close();
for (const r of results) console.log(r.join("  "));
if (results.some((r) => r[0] === "FAIL")) process.exit(1);
