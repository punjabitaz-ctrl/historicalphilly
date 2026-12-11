// Calendar dates as 'YYYY-MM-DD' strings, handled in UTC so time zones never shift a night.
const RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDate(s) {
  if (typeof s !== "string" || !RE.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(s, n) {
  const d = new Date(s + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

/** The nights of a stay: checkin up to, not including, checkout. */
export function nights(checkin, checkout) {
  const out = [];
  for (let d = checkin; d < checkout; d = addDays(d, 1)) out.push(d);
  return out;
}

/** 0 = Sunday ... 6 = Saturday */
export function weekday(s) {
  return new Date(s + "T00:00:00Z").getUTCDay();
}

/** Friday and Saturday nights are weekend nights. */
export function isWeekendNight(s) {
  const w = weekday(s);
  return w === 5 || w === 6;
}

/** Today's date in Philadelphia. */
export function todayPhiladelphia(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Do the stays [a1, a2) and [b1, b2) share any night? */
export function overlaps(a1, a2, b1, b2) {
  return a1 < b2 && b1 < a2;
}
