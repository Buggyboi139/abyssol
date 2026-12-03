// Exact-day retention. A player counts on day N only if they played on that exact calendar day (day 0 is their first
// launch); the days between are never filled in, so the curve need not fall. Day N is counted only once it has ended
// for a player: its denominator is the players whose day N is over, and every point carries that n.
//
// Two sources, never joined (a player cannot be followed from one to the other):
//   - PostHog (fact posthog.cohorts, from the sync): one row a player, [platform, day 0, version, [days seen]], days
//     in the cohort zone (Central time). Day N is over when it is before the sync's `today`.
//   - GameAnalytics (fact manual.ga_cohorts, read by hand): counts by first version and install day, UTC, iOS only,
//     { v, d0, n, n_new, back: { N: count }, came }. Its returns stop at last_day (1.3.8 removed its SDK).
const DAY = 86400000;
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (d, n) => ymd(Date.parse(d) + n * DAY);
export const LAST_DAY = 30;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (d) => `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;
/** The Monday that starts a day's week. */
export const weekOf = (d) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
const vparts = (v) => String(v || '').split('.').map((x) => parseInt(x, 10) || 0);
const vcmp = (a, b) => { const x = vparts(a), y = vparts(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
const PLAT = { ios: 'iOS', android: 'Android' };

/** Every cohort unit a view can see, from both facts: a PostHog player or a GameAnalytics group. */
export function units({ ph, ga, platform }) {
  const out = [];
  if (ph?.players?.length) {
    const today = ph.today;
    for (const [p, d0, v, seen] of ph.players) {
      if (platform !== 'all' && p !== platform) continue;
      const set = new Set(seen);
      out.push({ source: 'posthog', p, d0, v, n: 1, done: (N) => addDays(d0, N) < today, back: (N) => (N === 0 || set.has(N) ? 1 : 0), seen });
    }
  }
  if (ga?.groups?.length && (platform === 'all' || (ga.platform || 'ios') === platform)) {
    for (const g of ga.groups) {
      if (!(g.n > 0)) continue;
      out.push({ source: 'gameanalytics', p: ga.platform || 'ios', d0: g.d0, v: g.v, n: g.n, n_new: g.n_new ?? null, done: (N) => addDays(g.d0, N) <= ga.last_day, back: (N) => (N === 0 ? g.n : +(g.back?.[N] ?? g.back?.[`d${N}`]) || 0), came: g.came ?? null });
    }
  }
  return out;
}

/** Day 0 to 30: of the units whose day N is over, how many played that exact day. A day nobody has finished is null. */
export function points(list) {
  const out = [];
  for (let N = 0; N <= LAST_DAY; N++) {
    let n = 0, back = 0;
    for (const u of list) if (N === 0 || u.done(N)) { n += u.n; back += u.back(N); }
    out.push({ day: N, n, back, rate: n ? back / n : null });
  }
  return out;
}

/** Day N among the units whose day N fell between two dates (and is over). */
export function keptIn(list, N, from, to) {
  let n = 0, back = 0;
  for (const u of list) { const d = addDays(u.d0, N); if (d >= from && d <= to && u.done(N)) { n += u.n; back += u.back(N); } }
  return n ? { rate: back / n, back, size: n } : null;
}

/** Day N over every unit whose day N is over. */
export function keptAll(list, N) {
  let n = 0, back = 0;
  for (const u of list) if (u.done(N)) { n += u.n; back += u.back(N); }
  return n ? { rate: back / n, back, size: n } : null;
}

/** Came back at least once: of the units whose day 1 is over, the share seen on any later day that is over. */
export function cameBack(list) {
  let n = 0, back = 0;
  for (const u of list) {
    if (!u.done(1)) continue;
    n += u.n;
    back += u.source === 'posthog' ? (u.seen.some((N) => u.done(N)) ? 1 : 0) : +u.came || 0;
  }
  return n ? { rate: back / n, back, size: n } : null;
}

/** Days played in the first 7 (days 0 to 6), from 1 to 7, among the players whose day 6 is over. PostHog only. */
export function daysPlayed(list) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  let n = 0;
  for (const u of list) {
    if (u.source !== 'posthog' || !u.done(6)) continue;
    n++; counts[u.seen.filter((N) => N <= 6).length]++;
  }
  return n ? { n, counts: counts.map((c, i) => ({ days: i + 1, players: c, share: c / n })) } : null;
}

const SOURCE_NAME = { posthog: 'PostHog', gameanalytics: 'GameAnalytics' };
const versionSpan = (list) => { const vs = [...new Set(list.map((u) => u.v).filter(Boolean))].sort(vcmp); return vs.length > 1 ? `${vs[0]}–${vs.at(-1)}` : vs[0] || ''; };

/**
 * The retention chart for a view: lines a source (and a platform, in the all-platforms view), by the version a player
 * started on, and by the week they started; with D1, D7, came back and days played for each source.
 */
export function cohortChart({ ph, ga, platform }) {
  const list = units({ ph, ga, platform });
  if (!list.length) return null;
  const both = platform === 'all' && new Set(list.map((u) => u.p)).size > 1;
  const key = (u) => `${u.source}:${both ? u.p : ''}`;
  const tagOf = (u) => [both ? PLAT[u.p] : null, u.source === 'gameanalytics' ? 'GameAnalytics' : null].filter(Boolean).join(' · ');
  const line = (id, label, members, extra = {}) => ({ id, label, source: SOURCE_NAME[members[0].source], platform: members[0].p, n: members.reduce((s, u) => s + u.n, 0), points: points(members), ...extra });
  const groupBy = (f) => { const m = new Map(); for (const u of list) { const k = f(u); if (!m.has(k)) m.set(k, []); m.get(k).push(u); } return [...m.entries()]; };

  // Newest source first: PostHog's iOS, then Android, then GameAnalytics.
  const order = (a, b) => (a.source === b.source ? (a.p < b.p ? 1 : a.p > b.p ? -1 : 0) : a.source === 'posthog' ? -1 : 1);
  const sources = groupBy(key).map(([, m]) => m).sort((a, b) => order(a[0], b[0]));
  const total = sources.map((m) => {
    const u = m[0], name = [both ? PLAT[u.p] : null, versionSpan(m)].filter(Boolean).join(' ');
    return line(`total:${key(u)}`, `${name}${u.source === 'gameanalytics' ? ' · GameAnalytics' : ''}`, m);
  });
  const sub = (f, label) => sources.flatMap((m) => {
    const groups = new Map();
    for (const u of m) { const k = f(u); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(u); }
    return [...groups.entries()].map(([k, g]) => line(`${key(g[0])}:${k}`, [label(k), tagOf(g[0])].filter(Boolean).join(' · '), g, { group: k }));
  });
  const version = sub((u) => u.v || '?', (v) => v).sort((a, b) => (a.source === b.source ? (a.platform === b.platform ? vcmp(b.group, a.group) : a.platform < b.platform ? 1 : -1) : a.source === 'PostHog' ? -1 : 1));
  const week = sub((u) => weekOf(u.d0), (w) => `Week of ${short(w)}`).sort((a, b) => (a.group === b.group ? (a.source < b.source ? 1 : -1) : a.group < b.group ? 1 : -1));

  const summary = sources.map((m) => {
    const u = m[0], src = u.source;
    return {
      source: SOURCE_NAME[src], platform: u.p, versions: versionSpan(m), n: m.reduce((s, x) => s + x.n, 0),
      n_new: src === 'gameanalytics' ? m.reduce((s, x) => s + (x.n_new || 0), 0) : null,
      d1: keptAll(m, 1), d7: keptAll(m, 7), came: cameBack(m), days: src === 'posthog' ? daysPlayed(m) : null,
      zone: src === 'posthog' ? ph.zone : ga.zone || 'UTC', through: src === 'posthog' ? addDays(ph.today, -1) : ga.last_day,
      excluded: src === 'posthog' ? ph.excluded || null : ga.excluded || null,
    };
  });
  return { lines: { total, version, week }, summary, list };
}
