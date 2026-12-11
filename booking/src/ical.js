// Read Airbnb's calendar export and write our own feed for Airbnb to import.
import { addDays } from "./dates.js";

function unfold(text) {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
}

function toDate(value) {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(value.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** Parse VEVENTs into { uid, start, end, summary } with all-day dates. */
export function parseIcal(text) {
  const events = [];
  let cur = null;
  for (const line of unfold(text).split("\n")) {
    if (line === "BEGIN:VEVENT") cur = {};
    else if (line === "END:VEVENT") {
      if (cur && cur.start) {
        if (!cur.end || cur.end <= cur.start) cur.end = addDays(cur.start, 1);
        cur.uid = cur.uid || `${cur.start}_${cur.end}`;
        events.push(cur);
      }
      cur = null;
    } else if (cur) {
      const i = line.indexOf(":");
      if (i < 0) continue;
      const name = line.slice(0, i).split(";")[0].toUpperCase();
      const value = line.slice(i + 1);
      if (name === "DTSTART") cur.start = toDate(value);
      else if (name === "DTEND") cur.end = toDate(value);
      else if (name === "UID") cur.uid = value.trim();
      else if (name === "SUMMARY") cur.summary = value.trim();
    }
  }
  return events;
}

const ics = (d) => d.replace(/-/g, "");

/** Our confirmed direct bookings and manual blocks, for Airbnb to import. No guest details. */
export function buildIcal(houseName, blocks, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Historical Philly//Direct bookings//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${houseName} direct bookings`,
  ];
  for (const b of blocks) {
    lines.push("BEGIN:VEVENT", `UID:${b.uid}@historicalphilly.com`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ics(b.start)}`, `DTEND;VALUE=DATE:${ics(b.end)}`, "SUMMARY:Not available", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
