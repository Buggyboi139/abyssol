// One reporting clock for both games. Keep absolute event times intact.
import config from '../config/games.json';
export const REPORT_ZONE = config.timezone;

const parts = new Map();
function wall(ms, zone) {
  let f = parts.get(zone);
  if (!f) parts.set(zone, f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') o[p.type] = +p.value;
  return o;
}

/** How far the zone's wall clock is ahead of UTC at that instant, in ms. */
export function offsetMs(ms, zone) {
  const w = wall(ms, zone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

/** The zone's calendar day at an instant, as YYYY-MM-DD. */
export function dayIn(ms, zone = REPORT_ZONE) {
  const w = wall(ms, zone), p = (n) => String(n).padStart(2, '0');
  return `${w.year}-${p(w.month)}-${p(w.day)}`;
}

/** The instant a calendar day starts in the zone, in ms. */
export function dayStart(date, zone = REPORT_ZONE) {
  const guess = Date.parse(`${date}T00:00:00Z`);
  let t = guess - offsetMs(guess, zone);
  // Once more, in case the offset differs on the other side of a clock change.
  t = guess - offsetMs(t, zone);
  return t;
}

// Advance the calendar date before resolving its offset. A local day can last 23 or 25 hours.
export function nextMidnight(ms, zone = REPORT_ZONE) {
  const next = new Date(dayIn(ms, zone) + 'T00:00:00Z');
  next.setUTCDate(next.getUTCDate() + 1);
  return dayStart(next.toISOString().slice(0, 10), zone);
}

/** What to call the zone on screen. */
export function zoneName(zone, ms = Date.now()) {
  if (zone === 'UTC') return 'UTC';
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value;
    return name ? name.replace(/ Time$/, ' time') : zone;
  } catch { return zone; }
}
