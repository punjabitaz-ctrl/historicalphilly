import { daysBetween, isDate, isWeekendNight, nights, weekday } from "./dates.js";

const pct = (cents, p) => Math.round((cents * p) / 100);

/**
 * Minimum stay: 2 nights when check-in is a Friday or Saturday, 3 nights otherwise.
 */
export function minNights(checkin, settings) {
  const w = weekday(checkin);
  return w === 5 || w === 6 ? Number(settings.min_nights_weekend) : Number(settings.min_nights_weekday);
}

/**
 * Validate a requested stay. Returns a list of plain-English problems (empty when fine).
 */
export function validateStay({ checkin, checkout, guests, maxGuests, today }, settings) {
  const errors = [];
  if (!isDate(checkin) || !isDate(checkout)) return ["Choose a check-in and a check-out date."];
  const n = daysBetween(checkin, checkout);
  if (n <= 0) return ["Check-out must be after check-in."];
  const lead = daysBetween(today, checkin);
  if (lead < Number(settings.min_lead_days)) errors.push(`Online bookings start at least ${settings.min_lead_days} day(s) ahead. For sooner dates, send us an enquiry.`);
  if (lead > Number(settings.max_advance_days)) errors.push(`Online bookings open ${settings.max_advance_days} days ahead.`);
  const min = minNights(checkin, settings);
  if (n < min) errors.push(`The minimum stay for this check-in day is ${min} nights.`);
  if (n > Number(settings.max_nights_online)) errors.push(`For stays of ${Number(settings.max_nights_online) + 1} nights or more, please send us an enquiry.`);
  if (!Number.isInteger(guests) || guests < 1) errors.push("Enter the number of guests.");
  else if (maxGuests && guests > maxGuests) errors.push(`This booking sleeps up to ${maxGuests} guests.`);
  return errors;
}

/**
 * Price one house for one stay.
 * rate: { weekday_cents, weekend_cents, cleaning_cents }
 * overrides: Map night -> nightly_cents
 * Airbnb equivalent = (nightly total + cleaning) plus Airbnb's guest fee, if any.
 * Direct price = Airbnb equivalent minus the direct discount. Taxes are added on top.
 */
export function priceStay({ checkin, checkout, rate, overrides = new Map() }, settings) {
  const list = nights(checkin, checkout).map((night) => ({
    night,
    cents: overrides.has(night) ? overrides.get(night) : isWeekendNight(night) ? rate.weekend_cents : rate.weekday_cents,
  }));
  const nightsCents = list.reduce((s, x) => s + x.cents, 0);
  const listingSubtotal = nightsCents + rate.cleaning_cents;
  const airbnbEquivalent = listingSubtotal + pct(listingSubtotal, Number(settings.airbnb_guest_fee_pct));
  const discount = pct(airbnbEquivalent, Number(settings.direct_discount_pct));
  const subtotal = airbnbEquivalent - discount;
  // Each tax can apply only to shorter stays, e.g. Philadelphia and Pennsylvania hotel taxes on stays under 30 nights.
  const taxes = JSON.parse(settings.taxes || "[]")
    .filter((t) => !t.under_nights || list.length < t.under_nights)
    .map((t) => ({ name: t.name, pct: t.pct, cents: pct(subtotal, t.pct) }));
  const total = subtotal + taxes.reduce((s, t) => s + t.cents, 0);
  return {
    nights: list,
    nights_cents: nightsCents,
    cleaning_cents: rate.cleaning_cents,
    airbnb_equivalent_cents: airbnbEquivalent,
    discount_cents: discount,
    subtotal_cents: subtotal,
    taxes,
    total_cents: total,
  };
}

export const dollars = (cents) => "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
