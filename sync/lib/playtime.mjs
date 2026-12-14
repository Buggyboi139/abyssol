import { clean, ms } from './players.mjs';

// The two games send Area:<name> when an area ends. Pearl Tide only sends
// Session:Leave:<name> when backgrounded. Its value is cumulative since boot,
// so adding Leave values or adding screen times would double count play.
// Use only the time *between* observed game events for unclosed intervals.
const GAP = 30 * 60 * 1000;
const firstArea = { 'FTUE:07_Out': 'Sea', 'FTUE:12_Home': 'House', 'FTUE:15_Runway': 'Runway' };

export function summarizeEvents(rows, since) {
  const events = new Map(), areas = new Map();
  let start, last, session, area, floor = since;
  const add = (name, elapsed, estimated) => {
    const secs = Math.round(elapsed / 1000);
    if (!(secs > 0)) return;
    if (!areas.has(name)) areas.set(name, { name, secs: 0, estimated_secs: 0 });
    const item = areas.get(name);
    item.secs += secs;
    if (estimated) item.estimated_secs += secs;
  };
  const finish = () => {
    if (last != null) {
      add(area || 'Unassigned', last - start, true);
      floor = last;
    }
    start = last = session = area = undefined;
  };
  const sorted = rows.map(r => ({ ...r, t: ms(r.ts) })).sort((a, b) => a.t - b.t);
  for (let i = 0; i < sorted.length; i++) {
    const { event, t, amount, chapter, sid } = sorted[i];
    const value = Number(amount) || 0;
    if (!events.has(event)) events.set(event, { event, n: 0, sum: 0, max: 0, chapters: [] });
    const e = events.get(event);
    e.n++;
    e.sum += value;
    e.max = Math.max(e.max, value);
    if (clean(chapter) && !e.chapters.includes(String(chapter))) e.chapters.push(String(chapter));
    if (!Number.isFinite(t) || t < since || !event.includes(':') || event.startsWith('$')) continue;

    // Load stages, app boot and device metadata aren't evidence of time in play.
    if (event === 'Load:Ready') {
      finish();
      start = last = floor = t;
      session = clean(sid);
      continue;
    }
    if (/^(Load|Device):|^Session:(Open|UncleanExit):/.test(event)) continue;
    if (last != null && ((session && clean(sid) && session !== sid) || t - last >= GAP)) {
      finish();
      floor = t;
    }
    session ||= clean(sid);
    start ??= t;
    last = t;
    floor ??= start;
    if (event.startsWith('Area:')) {
      // A timer can include background time. Clip at the last observed boundary.
      const reported = Math.min(t - floor, Math.max(0, value * 1000));
      add(event.slice(5), reported, false);
      if (!reported && t > start) add(event.slice(5), t - start, true);
      floor = start = t;
      area = undefined;
    } else if (event.startsWith('Session:Leave:')) {
      // Lake emits its measured timer immediately after Leave. Prefer that
      // timer if present, regardless of ordering at the same millisecond.
      const next = sorted[i + 1];
      if (next?.event === 'Area:' + event.slice(14) && next.t - t < 1000) continue;
      area = event.slice(14);
      finish();
      floor = undefined;
    } else if (event.startsWith('FTUE:Start:')) area = event.slice(11);
    else if (Object.hasOwn(firstArea, event)) area = firstArea[event];
  }
  finish();
  return { events: [...events.values()], areas: [...areas.values()].sort((a, b) => b.secs - a.secs) };
}
