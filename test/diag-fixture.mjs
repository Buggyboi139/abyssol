// A diagnostics snapshot shaped the way dashboard_diagnostics answers it: game_diagnostics rows as the PostHog sync
// writes them (sync/sources/posthog_diag.mjs, sectionsOf: sections load, graphics, funnel, store), this window under
// `sections` and the one a window before under `prev`. Every figure is written out here so each test can state what
// it expects; test/diag-e2e.test.js checks that a real sync's rows have every key written here, and no others.
import { addDays } from '../server/metrics.js';

export const TO = '2026-12-08', PREV_TO = '2026-11-24';

const head = (to) => ({ as_of: `${to}T20:00:00Z`, zone: 'America/Los_Angeles', from: addDays(to, -13), to, window_days: 14, players: 640, excluded: { listed: 2, emulator: 1, review: 3, unlisted: 0 }, truncated: false });

/** A loads row: one platform, version and kind of launch. */
export const loadRow = (platform, version, kind, n, p90, p50 = p90 / 2) => ({ platform, version, kind, n, players: kind === 'first' ? n : Math.ceil(n / 4), p50, p75: (p50 + p90) / 2, p90 });

/**
 * The load section. iOS has 60% of each kind's launches, Android the rest; `versions` adds rows for 'all' and iOS.
 * `launches` is every launch by view (the percentiles' launches, and `extra` more that had no time to count).
 */
export function load(to, { first = { n: 120, p90: 14 }, repeat = { n: 900, p90: 8 }, versions = {}, deaths = { n: 6, players: 6, by_version: {} }, extra = 0, launches } = {}) {
  const rows = [];
  for (const [kind, x] of [['first', first], ['repeat', repeat]]) {
    const ios = Math.round(x.n * 0.6);
    rows.push(loadRow('all', '*', kind, x.n, x.p90), loadRow('ios', '*', kind, ios, x.p90), loadRow('android', '*', kind, x.n - ios, x.p90));
  }
  for (const [v, kinds] of Object.entries(versions)) for (const [kind, x] of Object.entries(kinds)) rows.push(loadRow('all', v, kind, x.n, x.p90), loadRow('ios', v, kind, x.n, x.p90));
  const count = (p) => {
    const mine = rows.filter((r) => r.platform === p), n = mine.filter((r) => r.version === '*').reduce((a, r) => a + r.n, 0) + (p === 'all' ? extra : 0);
    const by = {};
    for (const r of mine) if (r.version !== '*') by[r.version] = (by[r.version] || 0) + r.n;
    return { n, players: Math.ceil(n / 4), by_version: by };
  };
  return {
    ...head(to), loads: rows, launches: launches ?? { all: count('all'), ios: count('ios'), android: count('android') },
    slowest: [
      { device: 'SM-A125U', form: 'android', platform: 'android', n: 14, players: 6, p50: 18, p90: 40 },
      { device: '393x852_3', form: 'iphone', platform: 'ios', n: 30, players: 9, p50: 9, p90: 21 },
      { device: '810x1080_2', form: 'ipad', platform: 'ios', n: 8, players: 3, p50: 12, p90: 30 },
    ],
    outliers: 2, stopped: { n: 4, players: 3 }, no_start: { n: 1, players: 1 }, startup_deaths: deaths,
  };
}

export function graphics(to, { play = 4, background = 9, loading = 2, by_version = {}, lost_split = true } = {}) {
  return {
    ...head(to), lost_split,
    context_lost: { play: { n: play, players: play }, background: { n: background, players: 7 }, loading: { n: loading, players: loading }, by_version },
    midplay_deaths: { n: 3, players: 3 },
    levels: [
      { device: '430x932_3', form: 'iphone', platform: 'ios', players: 12, levels: { 1: 9, 4: 3 }, lite: 5, flagship: true },
      { device: 'SM-A125U', form: 'android', platform: 'android', players: 20, levels: { 1: 15, 2: 5 }, lite: 2, flagship: false },
    ],
    flagships_low: [{ device: '430x932_3', platform: 'ios', players: 12, at_level_1: 9, lite_2: 5 }],
    lite: { 1: { players: 21, by_model: 13, launches_after: 40, launches_lite: 22, sticky: 0.55 }, 2: { players: 4, by_model: 0, launches_after: 6, launches_lite: 6, sticky: 1 } },
  };
}

const KEYS = ['01_Loaded', '02_Swam', '03_Dressed', '04_Runway'];
/** A funnel group: `shares` is each step's share of the cohort reached within the first minutes. */
export const group = (platform, form, version, n, shares) => ({ platform, form, version, players: n, steps: shares.map((s, i) => ({ key: KEYS[i], in_first: Math.round(n * s), ever: Math.round(n * Math.min(1, s + 0.1)) })) });
export const groups = (shares = [1, 0.8, 0.6, 0.4], { iphone = shares } = {}) => [
  group('all', '*', '*', 200, shares), group('ios', '*', '*', 120, shares), group('ios', 'iphone', '*', 90, iphone), group('ios', 'ipad', '*', 30, shares),
  group('android', '*', '*', 80, shares), group('android', 'android', '*', 80, shares),
];
export const funnel = (to, list = groups()) => ({ ...head(to), first_event: 'FTUE:01_Loaded', first_secs: 300, groups: list, stuck: { n: 5, players: 4, areas: { Sea: 3, Reef: 2 } } });

/** Every failure code once a view (all and each platform), added up from rows: what the sync's `reasons` holds. */
export function reasonsFrom(errors, notReady) {
  const m = new Map(), add = (platform, kind, code, n, players) => {
    const k = `${platform}|${kind}|${code}`, r = m.get(k) || m.set(k, { platform, kind, code, n: 0, players: 0 }).get(k);
    r.n += n; r.players += players;
  };
  for (const e of errors) for (const p of new Set(['all', e.platform || 'all'])) add(p, 'error', e.reason || 'unknown', e.n, e.players);
  for (const e of notReady) for (const p of new Set(['all', e.platform || 'all'])) add(p, 'not_ready', e.why || 'unknown', e.n, e.players);
  return [...m.values()];
}

export function store(to, { tap = 200, error = 4, errors, not_ready, reasons } = {}) {
  const errs = errors ?? [
    { sku: 'pearls.pouch', reason: null, platform: 'ios', version: '1.3.13', n: 3, players: 2, sheet_secs_p50: 4.2 },
    { sku: 'pearls.chest', reason: null, platform: 'android', version: '1.3.13', n: 1, players: 1, sheet_secs_p50: null },
  ], nr = not_ready ?? [{ sku: 'pearls.pouch', why: 'loading', platform: 'ios', n: 3, players: 2 }];
  return {
    ...head(to), funnel: { open: 400, tap, sheet: 150, bought: 30, cancel: 90, pending: 1, error, not_ready: 3 },
    errors: errs, not_ready: nr, reasons: reasons ?? reasonsFrom(errs, nr),
    shortage: { event: 'Pearls:Short', n: 12, players: 8, short_p50: 40, opens_short: 9, opens_browse: 30, from: { wardrobe: 7, runway: 2 }, then_tapped: 5, then_bought: 2, left_unbought: { n: 4, players: 3 } },
  };
}

export const full = (to) => ({ load: load(to), graphics: graphics(to), funnel: funnel(to), store: store(to) });

/** dashboard_diagnostics's answer for `cur` sections (this window) and `prev` ones (the window before). */
export function snapOf(cur, prev = {}, slug = 'pearl-tide') {
  const wrap = (o, day, at) => Object.fromEntries(Object.entries(o).filter(([, v]) => v).map(([k, value]) => [k, at ? { day, at: `${day}T20:00:00Z`, value } : { day, value }]));
  return { slug, window_days: 14, sections: wrap(cur, TO, true), prev: wrap(prev, PREV_TO, false) };
}
