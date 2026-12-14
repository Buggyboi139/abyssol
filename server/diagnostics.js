// The diagnostics panels' view model: load time, graphics health, the first minutes and the store's failures, from
// the PostHog sync's windowed snapshots (table game_diagnostics, read with dashboard_diagnostics). A snapshot covers
// its own window (14 days to its reporting day), not the page's range, and is set beside the newest snapshot at
// least a whole window older (`prev`). Pure: no I/O. Any section, key or row may be missing: a missing section
// draws its panel's empty state, and nothing here throws on a shape it doesn't know.
//
// dashboard_diagnostics(p_slug, p_window) answers:
//   { slug, window_days, sections: { load|graphics|funnel|store: { day, at, value } }, prev: { <section>: { day, value } } }
// Each section's value is what sync/sources/posthog_diag.mjs (sectionsOf) writes; test/diag-fixture.mjs spells it out.
import { change } from './change.js';

export const WINDOW_DAYS = 14;
/** The snapshot window config/games.json sets for a game (posthog.diagnostics.window_days), as the sync clamps it. */
export const windowOf = (game) => Math.min(90, Math.max(1, parseInt(game?.posthog?.diagnostics?.window_days, 10) || WINDOW_DAYS));
export const PLATFORM_WORD = { all: 'All platforms', ios: 'iOS', android: 'Android' };
/** The forms the sync splits players by (sync/lib/players.mjs, classOf): Android is one. */
export const FORMS = { iphone: 'iPhone', ipad: 'iPad', android: 'Android' };
export const FORMS_OF = { ios: ['iphone', 'ipad'], android: ['android'] };
const STORE_STEPS = [['open', 'Opened the store'], ['tap', 'Tapped a price'], ['sheet', 'Purchase sheet'], ['bought', 'Bought'], ['cancel', 'Cancelled'], ['pending', 'Pending'], ['error', 'Error'], ['not_ready', 'Store not ready']];
// Below this many on either side, a figure's change against the window before is not shown.
const DELTA_MIN = { loads: 10, launches: 100, taps: 10, players: 10 };

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const arr = (v) => (Array.isArray(v) ? v.filter((x) => obj(x)) : []);
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const count = (v) => Math.max(0, Math.round(num(v) || 0));
const pair = (v) => ({ n: count(obj(v)?.n), players: count(obj(v)?.players) });
const ver = (v) => (v == null || v === '' ? '*' : String(v));
const words = (s) => String(s).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
export const stepLabel = (key) => words(String(key).replace(/^\d+[a-z]?_/, ''));

export const vparts = (v) => String(v || '').split('.').map((x) => parseInt(x, 10) || 0);
/** Compares two version strings part by part: 1.3.10 is after 1.3.9. */
export function vcmp(a, b) {
  const x = vparts(a), y = vparts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
/** The versions in a list, newest first, without the '*' that stands for all of them. */
export const newestFirst = (vs) => [...new Set(vs.map(ver).filter((v) => v !== '*'))].sort((a, b) => vcmp(b, a));

/** A section's value from a dashboard_diagnostics answer: this window's, or (`which` 'prev') the one a window before. */
export const section = (snap, name, which = 'sections') => obj(obj(obj(obj(snap)?.[which])?.[name])?.value);
// A calendar day as YYYY-MM-DD, or null for anything else (a snapshot's value is any JSON object).
const dateOnly = (v) => { const s = String(v ?? '').slice(0, 10); return /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`)) ? s : null; };
const instant = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
const dayOf = (snap, name, which = 'sections') => dateOnly(obj(obj(obj(snap)?.[which])?.[name])?.day);
/** Whether the answer holds any section at all. */
export const hasSection = (snap) => ['load', 'graphics', 'funnel', 'store'].some((k) => section(snap, k));

// A sync can write the fact while the history function is missing, down or
// behind. Prefer the table for an equally recent snapshot and its real history.
export function latestSnapshot(history, fallback) {
  const stamp = s => Date.parse(section(s, 'load')?.as_of) || 0;
  if (!hasSection(fallback) || !stamp(fallback)) return history;
  if (!hasSection(history) || stamp(fallback) > stamp(history)) return fallback;
  return history;
}

/**
 * Whether the snapshot holds anything of one platform's own (its loads, launches, funnel groups, devices or store
 * rows): a platform still in review shows nothing borrowed from the one that is live.
 */
export function hasPlatform(snap, platform) {
  const load = section(snap, 'load'), gfx = section(snap, 'graphics'), funnel = section(snap, 'funnel'), store = section(snap, 'store');
  const mine = (rows) => arr(rows).some((r) => r.platform === platform && (r.n == null || count(r.n) > 0) && (r.players == null || count(r.players) > 0));
  return count(obj(obj(load?.launches)?.[platform])?.n) > 0 || mine(load?.loads) || mine(load?.slowest) || mine(funnel?.groups)
    || mine(gfx?.levels) || mine(gfx?.flagships_low) || mine(store?.errors) || mine(store?.not_ready);
}

/** A platform's and version's first and repeat loads ({n, players, p50, p75, p90}), or null for a kind with no row. */
export function loadsOf(load, platform = 'all', version = '*') {
  const rows = arr(load?.loads).filter((r) => r.platform === platform && ver(r.version) === version);
  const pick = (kind) => { const r = rows.find((x) => x.kind === kind); return r ? { n: count(r.n), players: count(r.players), p50: num(r.p50), p75: num(r.p75), p90: num(r.p90) } : null; };
  return { first: pick('first'), repeat: pick('repeat') };
}

/**
 * Launches (Load:Ready) on a platform and version: the snapshot's own count of every launch (`launches`), else (an
 * older snapshot) first and repeat loads added; for 'all' with no row of its own, the platforms' sum.
 */
export function launchesOf(load, platform = 'all', version = '*') {
  const L = obj(obj(load?.launches)?.[platform]);
  if (L && version === '*' && num(L.n) != null) return count(L.n);
  if (L && version !== '*' && obj(L.by_version) && version in L.by_version) return count(L.by_version[version]);
  const { first, repeat } = loadsOf(load, platform, version);
  if (first || repeat) return (first?.n || 0) + (repeat?.n || 0);
  if (platform !== 'all') return null;
  const parts = ['ios', 'android'].map((p) => launchesOf(load, p, version)).filter((v) => v != null);
  return parts.length ? parts.reduce((a, v) => a + v, 0) : null;
}

/** Context losses with the page in front (in play or while loading), for one version or all of them. */
export function lostInFront(gfx, version = '*') {
  const cl = obj(gfx?.context_lost);
  if (!cl) return null;
  if (version === '*') return pair(cl.play).n + pair(cl.loading).n;
  const v = obj(obj(cl.by_version)?.[version]);
  return v ? count(v.play) + count(v.loading) : null;
}

/** A funnel group by platform, form and version ('*' for all), or null. */
export const groupOf = (funnel, platform, form = '*', version = '*') => arr(funnel?.groups).find((g) => g.platform === platform && ver(g.form) === form && ver(g.version) === version) || null;

/** Each step's share of a group's cohort, reached within the first minutes: { key: share }. Never above 1. */
export function stepShares(group) {
  const n = count(group?.players), out = {};
  if (!n) return out;
  for (const s of arr(group.steps)) if (/^\d/.test(String(s.key || ''))) out[s.key] = Math.min(1, count(s.in_first) / n);
  return out;
}

/** Whether a snapshot's store section carries every failure code with its own players (`reasons`), not just rows. */
export const hasAllReasons = (store) => Array.isArray(store?.reasons);

/**
 * Store failure codes: an error's reason (null today: the games send none, so 'unknown'), a not-ready's why. From the
 * snapshot's complete list (`reasons`: each code once, its players counted once) where it has one; an older snapshot's
 * are added up from its top rows, which can miss a code and count a player once a product.
 */
export function reasonsOf(store, platform = 'all') {
  const sort = (xs) => xs.filter((r) => r.n > 0).sort((a, b) => b.n - a.n || a.code.localeCompare(b.code));
  if (hasAllReasons(store)) {
    return sort(arr(store.reasons).filter((r) => (r.platform ?? 'all') === platform)
      .map((r) => ({ kind: r.kind === 'not_ready' ? 'not_ready' : 'error', code: r.code ? String(r.code) : 'unknown', n: count(r.n), players: count(r.players) })));
  }
  const m = new Map(), add = (kind, code, n, players) => {
    const k = `${kind}|${code}`, r = m.get(k) || m.set(k, { kind, code, n: 0, players: 0 }).get(k);
    r.n += n; r.players += players;
  };
  const mine = (e) => platform === 'all' || e.platform == null || e.platform === platform;
  for (const e of arr(store?.errors)) if (mine(e)) add('error', e.reason ? String(e.reason) : 'unknown', count(e.n), count(e.players));
  for (const e of arr(store?.not_ready)) if (mine(e)) add('not_ready', e.why ? String(e.why) : 'unknown', count(e.n), count(e.players));
  return sort([...m.values()]);
}

// ---------------------------------------------------------------------------------------------------------------

function loadView(cur, prev, platform, none) {
  const { first, repeat } = loadsOf(cur, platform), before = loadsOf(prev, platform);
  const slowest = arr(cur.slowest).filter((r) => platform === 'all' || r.platform === platform).slice(0, 10)
    .map((r) => ({ device: String(r.device || r.form || '?'), form: r.form || null, platform: r.platform || null, n: count(r.n), players: count(r.players), p50: num(r.p50), p90: num(r.p90) }));
  const deaths = pair(cur.startup_deaths), stopped = pair(cur.stopped), noStart = pair(cur.no_start);
  // A window with failures and no timed launch (a renderer that never came up) still shows its failures.
  const failures = deaths.n + stopped.n + noStart.n > 0;
  if (!first && !repeat && !slowest.length && !failures && !(launchesOf(cur, platform) > 0)) return { empty: none(platform === 'all' ? 'No launches in the window' : `No ${PLATFORM_WORD[platform]} launches in the window`) };
  const withDelta = (x, b) => x && { ...x, delta: change(x.p90, b?.p90 ?? null, x.n >= DELTA_MIN.loads && (b?.n || 0) >= DELTA_MIN.loads, { upGood: false }) };
  const launches = launchesOf(cur, 'all'), launchesBefore = launchesOf(prev, 'all');
  const deathsBefore = prev ? pair(prev.startup_deaths) : null;
  const rate = launches > 0 ? deaths.n / launches : null, rateBefore = launchesBefore > 0 && deathsBefore ? deathsBefore.n / launchesBefore : null;
  const versions = newestFirst(arr(cur.loads).filter((r) => r.platform === platform).map((r) => r.version)).slice(0, 6)
    .map((v) => ({ version: v, ...loadsOf(cur, platform, v) }));
  return {
    first: withDelta(first, before.first), repeat: withDelta(repeat, before.repeat), launches: launchesOf(cur, platform),
    slowest, versions, outliers: count(cur.outliers), stopped, no_start: noStart,
    startup_deaths: { ...deaths, rate, launches, delta: change(rate, rateBefore, launches >= DELTA_MIN.launches && launchesBefore >= DELTA_MIN.launches, { pp: true, upGood: false }) },
    // Stopped, didn't start and quit while loading are counted over both platforms.
    both_platforms: platform !== 'all',
  };
}

function gfxView(cur, prev, load, loadPrev, platform, none) {
  const cl = obj(cur.context_lost) || {};
  const lost = { play: pair(cl.play), background: pair(cl.background), loading: pair(cl.loading) };
  const launches = launchesOf(load, 'all'), launchesBefore = launchesOf(loadPrev, 'all');
  const front = lostInFront(cur), frontBefore = lostInFront(prev);
  const rate = launches > 0 ? front / launches : null, rateBefore = launchesBefore > 0 && frontBefore != null ? frontBefore / launchesBefore : null;
  const lite = Object.entries(obj(cur.lite) || {}).map(([level, x]) => {
    const players = count(x?.players), byModel = Math.min(players, count(x?.by_model));
    return { level, players, by_model: byModel, after_loss: players - byModel, launches_after: count(x?.launches_after), launches_lite: count(x?.launches_lite), sticky: num(x?.sticky) };
  }).filter((l) => l.players > 0).sort((a, b) => vcmp(a.level, b.level));
  const mine = (r) => platform === 'all' || r.platform === platform;
  const levels = arr(cur.levels).filter(mine).slice(0, 12).map((r) => {
    const dist = Object.entries(obj(r.levels) || {}).map(([level, n]) => ({ level, players: count(n) })).filter((x) => x.players > 0).sort((a, b) => vcmp(a.level, b.level));
    const players = count(r.players), top = dist.slice().sort((a, b) => b.players - a.players)[0]?.level ?? null;
    return { device: String(r.device || r.form || '?'), form: r.form || null, platform: r.platform || null, players, levels: dist, most: top, at_level_1: dist.find((x) => x.level === '1')?.players || 0, lite: count(r.lite), flagship: !!r.flagship };
  });
  const flagshipsLow = arr(cur.flagships_low).filter(mine).map((r) => {
    const at1 = count(r.at_level_1), lite2 = Math.min(at1, count(r.lite_2));
    return { device: String(r.device || '?'), platform: r.platform || null, players: count(r.players), at_level_1: at1, lite_2: lite2, auto: at1 - lite2 };
  }).filter((r) => r.at_level_1 > 0);
  const byVersion = newestFirst(Object.keys(obj(cl.by_version) || {})).slice(0, 6).map((v) => {
    const x = obj(cl.by_version[v]) || {}, n = launchesOf(load, 'all', v), f = count(x.play) + count(x.loading);
    return { version: v, play: count(x.play), background: count(x.background), loading: count(x.loading), launches: n, rate: n > 0 ? f / n : null };
  });
  const anything = launches != null || lite.length || levels.length || lost.play.n + lost.background.n + lost.loading.n > 0;
  if (!anything) return { empty: none('Nothing reported in the window') };
  return {
    lost, front, launches, loss_rate: rate,
    delta_loss: change(rate, rateBefore, launches >= DELTA_MIN.launches && launchesBefore >= DELTA_MIN.launches, { pp: true, upGood: false }),
    midplay_deaths: pair(cur.midplay_deaths), lite, levels, flagships_low: flagshipsLow, by_version: byVersion,
    // Losses, Lite and the mid-play deaths are counted over both platforms; devices and levels are the platform's own.
    both_platforms: platform !== 'all',
  };
}

function funnelView(cur, prev, platform, live, none) {
  const plats = platform === 'all' ? live : [platform];
  const picks = platform === 'all'
    ? [['all', groupOf(cur, 'all'), groupOf(prev, 'all'), 'All players'], ...plats.flatMap((p) => FORMS_OF[p].map((f) => [f, groupOf(cur, p, f), groupOf(prev, p, f), FORMS[f]]))]
    // A platform with one form (Android) has nothing to split: its own row is that form.
    : [[platform, groupOf(cur, platform), groupOf(prev, platform), `All ${PLATFORM_WORD[platform]}`], ...(FORMS_OF[platform].length > 1 ? FORMS_OF[platform] : []).map((f) => [f, groupOf(cur, platform, f), groupOf(prev, platform, f), FORMS[f]])];
  const found = picks.filter(([, g]) => count(g?.players) > 0);
  // The steps of this window and of the one before: a step that lost every player stays on the chart at 0.
  const keys = [...new Set(found.flatMap(([, g, b]) => [...arr(g.steps), ...arr(b?.steps)].map((s) => String(s.key || '')).filter((k) => /^\d/.test(k))))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!found.length || !keys.length) return { empty: none('No new players in the window') };
  const classes = found.map(([id, g, b, label]) => {
    const n = count(g.players), shares = stepShares(g), before = stepShares(b), nb = count(b?.players);
    const steps = keys.map((key, i) => {
      const s = arr(g.steps).find((x) => x.key === key), inFirst = count(s?.in_first), ever = count(s?.ever);
      const share = shares[key] ?? (n ? 0 : null), shareBefore = before[key] ?? (nb ? 0 : null);
      const prevStep = i ? arr(g.steps).find((x) => x.key === keys[i - 1]) : null;
      return {
        key, label: stepLabel(key), players: inFirst, ever, share, ever_share: n ? Math.min(1, ever / n) : null,
        of_prev: prevStep && count(prevStep.in_first) > 0 ? Math.min(1, inFirst / count(prevStep.in_first)) : null,
        delta: change(share, shareBefore, n >= DELTA_MIN.players && nb >= DELTA_MIN.players, { pp: true }),
      };
    });
    return { id, label, n, steps };
  });
  const versions = plats.flatMap((p) => newestFirst(arr(cur.groups).filter((g) => g.platform === p && ver(g.form) === '*').map((g) => g.version)).slice(0, 4).map((v) => {
    const g = groupOf(cur, p, '*', v), shares = stepShares(g);
    return { platform: p, version: v, n: count(g?.players), shares: keys.map((k) => shares[k] ?? null) };
  })).filter((v) => v.n > 0);
  const stuck = obj(cur.stuck);
  return {
    first_secs: num(cur.first_secs) || 300, first_event: cur.first_event || null, keys, labels: keys.map(stepLabel), classes, versions,
    stuck: stuck ? { n: count(stuck.n), players: count(stuck.players), areas: Object.entries(obj(stuck.areas) || {}).map(([area, n]) => ({ area, n: count(n) })).filter((a) => a.n > 0).sort((a, b) => b.n - a.n).slice(0, 8) } : null,
  };
}

function storeView(cur, prev, platform, none) {
  const own = obj(cur.by_platform?.[platform]);
  const f = own || obj(cur.funnel) || {}, fb = own ? obj(prev?.by_platform?.[platform]) : obj(prev?.funnel);
  const taps = count(f.tap), errors = count(f.error), tapsBefore = fb ? count(fb.tap) : 0;
  const rate = taps > 0 ? errors / taps : null, rateBefore = tapsBefore > 0 ? count(fb.error) / tapsBefore : null;
  const steps = STORE_STEPS.filter(([k]) => count(f[k]) > 0).map(([key, label]) => ({ key, label, count: count(f[key]) }));
  const errorRows = arr(cur.errors).filter((r) => platform === 'all' || r.platform === platform)
    .map((r) => ({ sku: String(r.sku || '?'), reason: r.reason ? String(r.reason) : null, platform: r.platform || null, version: r.version || null, n: count(r.n), players: count(r.players), sheet_secs_p50: num(r.sheet_secs_p50) }))
    .filter((r) => r.n > 0).sort((a, b) => b.n - a.n).slice(0, 10);
  // Not-ready rows carry their platform (an older snapshot's don't, and show on every view).
  const notReady = arr(cur.not_ready).filter((r) => platform === 'all' || r.platform == null || r.platform === platform)
    .map((r) => ({ sku: String(r.sku || '?'), why: r.why ? String(r.why) : 'unknown', platform: r.platform || null, n: count(r.n), players: count(r.players) })).filter((r) => r.n > 0).sort((a, b) => b.n - a.n).slice(0, 10);
  const s = obj(cur.shortage);
  const shortage = s ? {
    event: s.event || null, n: count(s.n), players: count(s.players), short_p50: num(s.short_p50), opens_short: count(s.opens_short), opens_browse: count(s.opens_browse),
    then_tapped: count(s.then_tapped), then_bought: count(s.then_bought), left_unbought: pair(s.left_unbought),
    from: Object.entries(obj(s.from) || {}).map(([k, n]) => ({ key: k, n: count(n) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n),
  } : null;
  if (!steps.length && !errorRows.length && !notReady.length && !(shortage?.n > 0)) return { empty: none('No store visits in the window') };
  return {
    steps, attempts: taps, errors: errors, bought: count(f.bought), not_ready_n: count(f.not_ready), error_rate: rate,
    delta_error: change(rate, rateBefore, taps >= DELTA_MIN.taps && tapsBefore >= DELTA_MIN.taps, { pp: true, upGood: false }),
    error_rows: errorRows, not_ready: notReady, reasons: reasonsOf(cur, platform).slice(0, 10),
    unknown_reasons: errorRows.length > 0 && errorRows.every((r) => !r.reason), shortage,
    // Older snapshots had no per-platform checkout totals.
    both_platforms: platform !== 'all' && !own,
  };
}

/**
 * The four panels' view model for one game and platform. `snap` is dashboard_diagnostics's answer, or null when there
 * is none to read (the migration isn't in, or the read failed). `live` is the game's live platforms; `why` is
 * buildGame's reason for an empty panel.
 */
export function buildDiagnostics(snap, { platform = 'all', live = ['ios', 'android'], why = null, unavailable = false } = {}) {
  const missing = unavailable ? { kind: 'none', badge: 'Could not read the snapshot', text: 'The database didn\'t answer for the diagnostics this time.' }
    : why ? why(['posthog'], 'No snapshot yet') : { kind: 'none', badge: 'No snapshot yet', text: '' };
  // A section that is there but has nothing for this view says so plainly, whatever the game's state.
  const none = (badge) => ({ kind: 'none', badge, text: '' });
  const cur = (k) => section(snap, k), before = (k) => section(snap, k, 'prev');
  const head = cur('load') || cur('graphics') || cur('funnel') || cur('store');
  const name = ['load', 'graphics', 'funnel', 'store'].find((k) => cur(k));
  const sections = ['load', 'graphics', 'funnel', 'store'].map(cur).filter(Boolean);
  // Dates are checked here, at the boundary: a value's own from/to can be anything, and the typed SQL day stands in.
  const to = dateOnly(head?.to) || dayOf(snap, name);
  return {
    window_days: num(snap?.window_days) || num(head?.window_days) || WINDOW_DAYS,
    from: to ? dateOnly(head?.from) : null, to, as_of: instant(head?.as_of),
    prev_to: name ? dayOf(snap, name, 'prev') : null,
    players: head ? count(head.players) : null, excluded: obj(head?.excluded),
    truncated: sections.some((s) => s.truncated === true),
    load: cur('load') ? loadView(cur('load'), before('load'), platform, none) : { empty: missing },
    gfx: cur('graphics') ? gfxView(cur('graphics'), before('graphics'), cur('load'), before('load'), platform, none) : { empty: missing },
    funnel: cur('funnel') ? funnelView(cur('funnel'), before('funnel'), platform, live, none) : { empty: missing },
    store: cur('store') ? storeView(cur('store'), before('store'), platform, none) : { empty: missing },
  };
}
