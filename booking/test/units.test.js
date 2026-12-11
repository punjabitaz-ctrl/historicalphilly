import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, isDate, nights, isWeekendNight, overlaps } from "../src/dates.js";
import { minNights, priceStay, validateStay } from "../src/pricing.js";
import { parseIcal, buildIcal } from "../src/ical.js";
import { verifyStripeSignature } from "../src/stripe.js";
import { createHmac } from "node:crypto";

const S = { min_nights_weekend: "2", min_nights_weekday: "3", max_nights_online: "29", min_lead_days: "1", max_advance_days: "365", direct_discount_pct: "10", airbnb_guest_fee_pct: "0", taxes: "[]" };

test("dates", () => {
  assert.equal(isDate("2027-02-29"), false);
  assert.equal(isDate("2028-02-29"), true);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.deepEqual(nights("2027-01-01", "2027-01-04"), ["2027-01-01", "2027-01-02", "2027-01-03"]);
  assert.equal(isWeekendNight("2027-01-01"), true);  // Friday
  assert.equal(isWeekendNight("2027-01-03"), false); // Sunday
  assert.equal(overlaps("2027-01-01", "2027-01-03", "2027-01-03", "2027-01-05"), false); // checkout day = next checkin
});

test("minimum stay: 2 nights from Fri/Sat check-in, 3 otherwise", () => {
  assert.equal(minNights("2027-01-01", S), 2); // Fri
  assert.equal(minNights("2027-01-02", S), 2); // Sat
  assert.equal(minNights("2027-01-03", S), 3); // Sun
  assert.equal(minNights("2027-01-07", S), 3); // Thu
  const base = { guests: 4, maxGuests: 8, today: "2026-12-11" };
  assert.deepEqual(validateStay({ ...base, checkin: "2027-01-01", checkout: "2027-01-03" }, S), []);
  assert.match(validateStay({ ...base, checkin: "2027-01-04", checkout: "2027-01-06" }, S)[0], /minimum stay .* 3 nights/);
  assert.match(validateStay({ ...base, checkin: "2027-01-01", checkout: "2027-01-31" }, S)[0], /30 nights or more/);
  assert.match(validateStay({ ...base, guests: 9, checkin: "2027-01-01", checkout: "2027-01-03" }, S)[0], /up to 8/);
  assert.match(validateStay({ ...base, checkin: "2026-12-11", checkout: "2026-12-14" }, S)[0], /at least 1 day/);
});

test("pricing: 10% below the Airbnb price, overrides, taxes on top", () => {
  const rate = { weekday_cents: 30000, weekend_cents: 40000, cleaning_cents: 15000 };
  // Fri + Sat nights: 400 + 400 + 150 cleaning = 950; minus 10% = 855
  let p = priceStay({ checkin: "2027-01-01", checkout: "2027-01-03", rate }, S);
  assert.equal(p.airbnb_equivalent_cents, 95000);
  assert.equal(p.discount_cents, 9500);
  assert.equal(p.total_cents, 85500);
  // Airbnb guest fee of 14% on top before the discount; event-night override; two taxes
  const S2 = { ...S, airbnb_guest_fee_pct: "14", taxes: JSON.stringify([{ name: "City", pct: 8.5 }, { name: "State", pct: 6 }]) };
  p = priceStay({ checkin: "2027-01-01", checkout: "2027-01-03", rate, overrides: new Map([["2027-01-01", 60000]]) }, S2);
  assert.equal(p.nights_cents, 100000);
  assert.equal(p.airbnb_equivalent_cents, 131100);   // 1150 * 1.14
  assert.equal(p.subtotal_cents, 117990);            // minus 10%
  assert.deepEqual(p.taxes.map((t) => t.cents), [10029, 7079]);
  assert.equal(p.total_cents, 117990 + 10029 + 7079);
  // Philadelphia 8.5% + Pennsylvania 6% apply to stays under 30 nights only
  const S3 = { ...S, taxes: JSON.stringify([{ name: "Philadelphia Hotel Tax", pct: 8.5, under_nights: 30 }, { name: "Pennsylvania Hotel Occupancy Tax", pct: 6, under_nights: 30 }]) };
  assert.equal(priceStay({ checkin: "2027-01-01", checkout: "2027-01-31", rate }, S3).taxes.length, 0);  // 30 nights
  const p29 = priceStay({ checkin: "2027-01-01", checkout: "2027-01-30", rate }, S3);
  assert.deepEqual(p29.taxes.map((t) => t.name), ["Philadelphia Hotel Tax", "Pennsylvania Hotel Occupancy Tax"]);
  assert.equal(p29.taxes[0].cents, Math.round(p29.subtotal_cents * 0.085));
});

test("ical: parse Airbnb export (folded lines, all-day dates) and build our feed", () => {
  const airbnb = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nDTEND;VALUE=DATE:20270105\r\nDTSTART;VALUE=DATE:20270101\r\nUID:abc-123@air\r\n bnb.com\r\nSUMMARY:Reserved\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270110\r\nSUMMARY:Airbnb (Not available)\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  const ev = parseIcal(airbnb);
  assert.equal(ev.length, 2);
  assert.deepEqual(ev[0], { end: "2027-01-05", start: "2027-01-01", uid: "abc-123@airbnb.com", summary: "Reserved" });
  assert.equal(ev[1].end, "2027-01-11"); // missing DTEND means one night
  const out = buildIcal("Rodman House", [{ uid: "b1", start: "2027-02-01", end: "2027-02-04" }], new Date("2026-12-11T00:00:00Z"));
  assert.match(out, /DTSTART;VALUE=DATE:20270201\r\nDTEND;VALUE=DATE:20270204/);
  assert.doesNotMatch(out, /@.*\.(com|org).*guest/i);
  assert.deepEqual(parseIcal(out).map((e) => [e.start, e.end]), [["2027-02-01", "2027-02-04"]]);
});

test("stripe webhook signature", async () => {
  const secret = "whsec_test", payload = '{"id":"evt_1"}', t = 1765400000;
  const sig = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  assert.equal(await verifyStripeSignature(payload, `t=${t},v1=${sig}`, secret, t + 10), true);
  assert.equal(await verifyStripeSignature(payload + " ", `t=${t},v1=${sig}`, secret, t + 10), false);
  assert.equal(await verifyStripeSignature(payload, `t=${t},v1=${sig}`, secret, t + 1000), false); // too old
  assert.equal(await verifyStripeSignature(payload, `t=${t},v1=${sig}`, "whsec_other", t), false);
});
