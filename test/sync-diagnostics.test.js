// The sync's side of the diagnostics: who counts as a player, the readout's numbers from a fixed cast, the
// migrations (game_diagnostics and the alerts kind) in a local Postgres, the hourly throttle, and the sync staying
// ok when the database doesn't have the new table yet. (test/diagnostics.test.js is the server's and the page's;
// test/diag-e2e.test.js runs a sync through the database to the API, the Markdown and the push.)
import { test, expect, beforeAll } from 'bun:test';
import { makeDb, dbFetch, rpc, LOCAL_KEY } from '../scripts/localdb.mjs';
import { sync } from '../sync/run.mjs';
import { loadGames, gameRows } from '../sync/lib/config.mjs';
import { fixtureGames } from './games.mjs';
import { mockFetch, mockEnv, mockGames, diagCast, DIAG_COLS, MOCK_ON_SALE } from '../sync/mock/fetch.mjs';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { verdict, classOf, deviceOf, quantile, screenOf, platformFrom, ms } from '../sync/lib/players.mjs';
import { build, settings, doneStep, prepare, queries, pull } from '../sync/sources/posthog_diag.mjs';
import { dayIn } from '../server/zone.js';

const DB = 'http://db.test', ZONE = 'America/Chicago', H = 3600000, DAYMS = 86400000;
let pg;
beforeAll(async () => {
  pg = await makeDb();
  await rpc(pg, 'dashboard_sync_games', { p_games: gameRows(fixtureGames(), ZONE) });
});

const objects = (cols, list) => list.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
const castRows = (today, now) => { const c = diagCast(today, now); return { players: objects(DIAG_COLS.players, c.players), events: objects(DIAG_COLS.events, c.events), lost: objects(DIAG_COLS.lost, c.lost) }; };
const pearl = () => mockGames(fixtureGames()).find((g) => g.slug === 'pearl-tide');
const RULES = { listed: new Set(), onSale: { ios: MOCK_ON_SALE, android: MOCK_ON_SALE }, cities: { ios: ['Cupertino'] } };
// A time whose next hour is the same reporting day, so the throttle's checks don't straddle midnight.
const steadyNow = () => { let t = Date.now(); if (dayIn(t + 2 * H, ZONE) !== dayIn(t, ZONE)) t -= 3 * H; return t; };
const readout = (now = steadyNow()) => {
  const today = dayIn(now, ZONE);
  return build(castRows(today, now), { rules: RULES, platforms: ['ios', 'android'], today, now, zone: ZONE, cfg: settings(pearl()) });
};

// One posthog pass for Pearl Tide against the mock APIs and the local database.
const posthogSync = ({ games = mockGames(fixtureGames()), now, wrap = (f) => f, dryRun = false } = {}) => {
  const fake = mockFetch();
  return sync({ what: 'posthog', only: 'pearl-tide', games, days: 3, now, dryRun, env: { ...mockEnv(games), ...(dryRun ? {} : { SUPABASE_URL: DB, SUPABASE_SERVICE_ROLE_KEY: LOCAL_KEY }) }, fetchImpl: wrap(dryRun ? fake : dbFetch(pg, DB, fake)), pause: 0 });
};
const forgetReadout = () => pg.query(`delete from game_facts where game_slug = 'pearl-tide' and key = 'posthog.diagnostics'`);

test('a player is anyone but the owner, an emulator, App Review, or a version with no on-sale time', () => {
  const onSale = { ios: { '1.3.12': '2026-12-03T02:32:24Z', '1.3.13': '2026-12-05T15:05:04Z' } };
  const rules = { listed: new Set(['me']), onSale, cities: { ios: ['Cupertino'] } };
  const x = (o) => verdict({ id: 'p', platform: 'ios', version: '1.3.13', t0: Date.parse('2026-12-06T00:00:00Z'), ua: 'Mozilla/5.0', city: 'Austin', ...o }, rules);
  expect(x({ id: 'me' })).toBe('listed');
  expect(x({ ua: 'Mozilla/5.0 (Linux; Android 14; sdk_gphone64_arm64)' })).toBe('emulator');
  expect(x({ model: 'iPhone99.7' })).toBe('emulator');
  expect(x({ model: 'iPhone99,1' })).toBe('emulator');
  expect(x({ city: 'Cupertino' })).toBe('review');
  expect(x({ t0: Date.parse('2026-12-05T15:00:00Z') })).toBe('review'); // five minutes before it went on sale
  expect(x({})).toBe('player');
  expect(x({ version: '1.3.14' })).toBe('unlisted'); // newer than every one listed
  expect(x({ version: '1.3.11' })).toBe('unlisted'); // older than every one listed
  expect(x({ version: '' })).toBe('player');
  expect(x({ platform: 'android', version: '9.9.9' })).toBe('player'); // nothing listed for Android
});

test('a device is told by its class, its model or its screen', () => {
  expect(screenOf('Device:Screen:810x1080_2')).toBe('810x1080_2');
  expect(screenOf('Gfx:Level:2')).toBe('');
  expect(classOf('ios', '393x852_3')).toBe('iphone');
  expect(classOf('ios', '810x1080_2')).toBe('ipad');
  expect(classOf('ios', '1080x810_2')).toBe('ipad'); // landscape
  expect(classOf('ios', '', 'mac os x')).toBe('ipad');
  expect(classOf('android', '800x1280_2')).toBe('android');
  expect(platformFrom('', 'Mac OS X')).toBe('ios');
  expect(platformFrom('iPadOS', '')).toBe('ios');
  expect(deviceOf({ platform: 'ios', model: 'iPhone16,2', screen: '430x932_3' })).toBe('iPhone16,2');
  expect(deviceOf({ platform: 'android', ua: 'Mozilla/5.0 (Linux; Android 14; SM-A125U Build/UP1A.231005.007; wv)', screen: '412x915_2.6' })).toBe('SM-A125U');
  expect(deviceOf({ platform: 'android', ua: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36', screen: '412x915_2.6' })).toBe('412x915_2.6');
  expect(deviceOf({ platform: 'ios', model: 'null', screen: '393x852_3' })).toBe('393x852_3');
  expect(quantile([1, 2, 3, 4], 0.5)).toBe(3); // quantileExact's pick
  expect(quantile([4, 1, 3, 2], 0.9)).toBe(4);
  expect(quantile([], 0.5)).toBeNull();
});

test('the readout from a fixed cast: loads, graphics, the first five minutes and the store, each worked out by hand', () => {
  const { fact, snapshots, unlisted } = readout();
  expect(fact).toMatchObject({ v: 1, zone: ZONE, window_days: 14, first_secs: 300, players: 12, excluded: { listed: 0, emulator: 1, review: 0, unlisted: 1 }, truncated: false });
  expect(unlisted).toEqual(['iOS 9.9.9']);
  // The sections and their shapes are the contract server/diagnostics.js reads (test/diag-fixture.mjs).
  expect(snapshots.map((s) => s.section)).toEqual(['load', 'graphics', 'funnel', 'store']);
  const at = (section) => snapshots.find((s) => s.section === section).value;
  for (const s of snapshots) expect(s.value).toMatchObject({ window_days: 14, players: 12, excluded: { emulator: 1, unlisted: 1 }, truncated: false });
  const row = (p, v, kind) => at('load').loads.find((r) => r.platform === p && r.version === v && r.kind === kind);

  // First launches 8, 10, 11, 12, 15, 16, 17, 30, 30, 40 s; repeat launches without the 900 s one.
  const load = at('load');
  expect(row('all', '*', 'first')).toEqual({ platform: 'all', version: '*', kind: 'first', n: 10, players: 10, p50: 16, p75: 30, p90: 40 });
  expect(row('all', '*', 'repeat')).toEqual({ platform: 'all', version: '*', kind: 'repeat', n: 12, players: 9, p50: 10, p75: 20, p90: 25 });
  expect(row('ios', '*', 'first')).toMatchObject({ n: 7, p50: 12, p90: 40 });
  expect(row('android', '*', 'first')).toMatchObject({ n: 3, p50: 16, p90: 17 });
  expect(row('ios', '1.3.12', 'repeat')).toMatchObject({ n: 4, players: 1, p90: 13 });
  expect(row('all', '1.3.12', 'first')).toBeUndefined(); // a kind with no launches has no row
  expect(load).toMatchObject({ outliers: 1, stopped: { n: 0, players: 0 }, no_start: { n: 0, players: 0 }, slowest: [] });
  expect(load.startup_deaths).toEqual({ n: 1, players: 1, by_version: { '1.3.13': 1, '1.3.12': 0 } });
  // Every launch, the 900 s one the percentiles leave out too: 23, the rates' denominator.
  expect(load.launches).toEqual({ all: { n: 23, players: 12, by_version: { '1.3.13': 19, '1.3.12': 4 } }, ios: { n: 16, players: 9, by_version: { '1.3.13': 12, '1.3.12': 4 } }, android: { n: 7, players: 3, by_version: { '1.3.13': 7 } } });

  const gfx = at('graphics');
  expect(gfx.context_lost).toEqual({ play: { n: 1, players: 1 }, background: { n: 1, players: 1 }, loading: { n: 0, players: 0 }, by_version: { '1.3.13': { play: 0, background: 1, loading: 0 }, '1.3.12': { play: 1, background: 0, loading: 0 } } });
  expect(gfx.lost_split).toBe(true);
  expect(gfx.midplay_deaths).toEqual({ n: 0, players: 0 });
  // The iPads are Lite 1 by model; the flagship went Lite 2 after a loss and stayed on it both launches since.
  expect(gfx.lite).toEqual({ 1: { players: 2, by_model: 2, launches_after: 0, launches_lite: 0, sticky: null }, 2: { players: 1, by_model: 0, launches_after: 2, launches_lite: 2, sticky: 1 } });
  expect(gfx.levels).toEqual([
    { device: '393x852_3', form: 'iphone', platform: 'ios', players: 4, levels: { 4: 4 }, lite: 0, flagship: false },
    { device: '810x1080_2', form: 'ipad', platform: 'ios', players: 2, levels: { 2: 2 }, lite: 2, flagship: false },
    { device: '430x932_3', form: 'iphone', platform: 'ios', players: 1, levels: { 1: 1 }, lite: 1, flagship: true },
  ]);
  expect(gfx.flagships_low).toEqual([{ device: '430x932_3', platform: 'ios', players: 1, at_level_1: 1, lite_2: 1 }]);

  const f = at('funnel');
  expect(f).toMatchObject({ first_secs: 300, first_event: 'FTUE:01_Loaded', stuck: { n: 1, players: 1, areas: { Sea: 1 } } });
  const g = (p, form = '*', v = '*') => f.groups.find((x) => x.platform === p && x.form === form && x.version === v);
  expect(f.groups.map((x) => `${x.platform}/${x.form}/${x.version}`)).toEqual(['all/*/*', 'ios/*/*', 'ios/iphone/*', 'ios/ipad/*', 'ios/*/1.3.13', 'android/*/*', 'android/android/*', 'android/*/1.3.13']);
  expect(g('all').players).toBe(10);
  expect(g('all').steps).toEqual([{ key: '01_Loaded', in_first: 10, ever: 10 }, { key: '02_Wardrobe', in_first: 10, ever: 10 }, { key: '03_Gift', in_first: 4, ever: 4 }, { key: '04_Tapped', in_first: 0, ever: 2 }]);
  expect([g('ios', 'iphone').players, g('ios', 'ipad').players, g('android', 'android').players]).toEqual([5, 2, 3]);
  // A step nobody on Android reached is there at 0, not missing, so a step that loses everyone shows up as a drop.
  expect(g('android').steps).toEqual([{ key: '01_Loaded', in_first: 3, ever: 3 }, { key: '02_Wardrobe', in_first: 3, ever: 3 }, { key: '03_Gift', in_first: 0, ever: 0 }, { key: '04_Tapped', in_first: 0, ever: 0 }]);

  const store = at('store');
  expect(store.funnel).toEqual({ open: 1, tap: 4, sheet: 4, bought: 2, cancel: 0, pending: 0, error: 2, not_ready: 1 });
  // Store:Error's value is the seconds the sheet was up; the games send no reason yet.
  expect(store.errors).toEqual([
    { sku: 'pearls.handful', reason: null, platform: 'ios', version: '1.3.13', n: 1, players: 1, sheet_secs_p50: 9 },
    { sku: 'pearls.pouch', reason: null, platform: 'android', version: '1.3.13', n: 1, players: 1, sheet_secs_p50: 4 },
  ]);
  expect(store.not_ready).toEqual([{ sku: 'pearls.pouch', why: 'loading', platform: 'ios', n: 1, players: 1 }]);
  // Every failure code once a view, its players counted once (not a top-ten list of product rows).
  expect(store.reasons.filter((r) => r.platform === 'all')).toEqual([{ platform: 'all', kind: 'error', code: 'unknown', n: 2, players: 2 }, { platform: 'all', kind: 'not_ready', code: 'loading', n: 1, players: 1 }]);
  expect(store.reasons.filter((r) => r.platform === 'android')).toEqual([{ platform: 'android', kind: 'error', code: 'unknown', n: 1, players: 1 }]);
  expect(store.shortage).toEqual({ event: 'Pearls:Short', n: 2, players: 2, short_p50: 40, opens_short: 1, opens_browse: 0, from: { wardrobe: 1 }, then_tapped: 2, then_bought: 2, left_unbought: { n: 1, players: 1 } });
  // The currency split stays in the fact's ranges.
  expect(fact.ranges['7d'].all.cur.store.currency).toEqual([{ currency: 'USD', taps: 2, sheets: 2, bought: 1, errors: 1, cancels: 0 }, { currency: 'MXN', taps: 2, sheets: 2, bought: 1, errors: 1, cancels: 0 }]);
});

test('the fact carries every range this period and the one before, and the alerts\' last day and newest version', () => {
  const { fact } = readout();
  expect(Object.keys(fact.ranges)).toEqual(['7d', '30d', '90d']);
  for (const r of Object.values(fact.ranges)) expect(Object.keys(r)).toEqual(['all', 'ios', 'android']);
  expect(fact.ranges['7d'].all.cur.load.first.n).toBe(10);
  expect(fact.ranges['7d'].all.prev.load.first.n).toBe(0);
  expect(fact.ranges['30d'].all.cur.load.first.n).toBe(11); // the flagship's first launch, 20 days back
  expect(fact.ranges['7d'].ios.cur.funnel5.classes.android).toBeUndefined();
  // Detail stays in the history rows.
  expect(fact.ranges['7d'].all.cur.parts).toBeUndefined();

  const w = fact.watch.all;
  expect(w.cur).toMatchObject({ load_first: { n: 1, p90: 11 }, launches: 1, funnel5: { iphone: { n: 1, done: 1 }, ipad: { n: 0, done: 0 }, android: { n: 0, done: 0 } }, funnel5_step: '02_Wardrobe' });
  expect(w.base.load_first.n).toBe(9);
  expect(w.base.store_reasons).toEqual({ unknown: 2 });
  expect(w.version).toMatchObject({ new: '1.3.13', old: '1.3.12' });
  expect(w.version.base.load_repeat).toEqual({ n: 4, p90: 13 });
  expect(Object.keys(fact.watch)).toEqual(['all', 'ios', 'android']);
  expect(Object.keys(fact.watch.android.cur.funnel5)).toEqual(['android']);
  expect(JSON.stringify(fact).length).toBeLessThan(120000);
});

test('a loss before the game appeared is a loading loss, a labelled one is taken at its word, and slow devices need 10 launches', () => {
  const now = steadyNow(), today = dayIn(now, ZONE), t = now - 2 * DAYMS, s = (x) => new Date(x).toISOString().slice(0, 19).replace('T', ' ');
  const ua = 'Mozilla/5.0 (Linux; Android 13; SM-A035F Build/TP1A; wv)';
  const players = [{ id: 'a', plat: 'android', os: 'android', ua, model: '', city: '', country: 'BR', version: '1.3.13', screen: '', f: 1, t0: s(t), v0: '1.3.13', currency: '' }];
  const events = [
    { id: 'a', ts: s(t - 5000), event: 'Load:ContextLost' },
    ...Array.from({ length: 10 }, (_, i) => ({ id: 'a', ts: s(t + i * H), event: 'Load:Ready', value: 20 + i, version: '1.3.13' })),
    { id: 'a', ts: s(t + 30 * 60000), event: 'Load:ContextLost:Back' },
  ].reverse();
  const { fact, snapshots } = build({ players, events, lost: [] }, { rules: RULES, platforms: ['android'], today, now, zone: ZONE, cfg: settings(pearl()) });
  const gfx = snapshots.find((x) => x.section === 'graphics').value, load = snapshots.find((x) => x.section === 'load').value;
  expect(gfx.context_lost).toMatchObject({ play: { n: 0 }, loading: { n: 1, players: 1 }, background: { n: 1, players: 1 } });
  expect(load.slowest).toEqual([{ device: 'SM-A035F', form: 'android', platform: 'android', n: 10, players: 1, p50: 25, p90: 29 }]);
  // With Android alone, no iOS rows anywhere.
  expect(load.loads.map((r) => r.platform)).not.toContain('ios');
  expect(fact.ranges['7d'].all.cur.store.currency).toEqual([]);
  expect(doneStep({ funnel5: { classes: { all: { n: 0, steps: [] } } } }, { done_step: null })).toBeNull();
  expect(doneStep(null, { done_step: '03_Gift' })).toBe('03_Gift');
});

test('config: a flagship pattern that is not a pattern, or a shortage event a query cannot hold, fails with its name', () => {
  const g = pearl();
  expect(() => settings({ ...g, posthog: { ...g.posthog, diagnostics: { flagships: { ios: ['(['] } } } })).toThrow(/flagships\.ios "\(\["/);
  expect(() => settings({ ...g, posthog: { ...g.posthog, diagnostics: { shortage_event: "x'y" } } })).toThrow(/characters a query cannot hold/);
  const chill = fixtureGames().find((x) => x.slug === 'chillwater-lake');
  expect(settings(chill)).toMatchObject({ window_days: 14, first_minutes: 5, shortage_event: null, first_event: 'FTUE:01_Loaded' });
});

test('game_diagnostics: a later run the same day replaces the row, a new day adds one, and bad rows are left out', async () => {
  const row = (o) => ({ game_slug: 'game-4', section: 'load', window_days: 14, day: '2026-12-08', value: { players: 1 }, ...o });
  expect(await rpc(pg, 'dashboard_upsert_diagnostics', { p_rows: [row()] })).toBe(1);
  expect(await rpc(pg, 'dashboard_upsert_diagnostics', { p_rows: [row({ value: { players: 2 } })] })).toBe(1);
  expect(await rpc(pg, 'dashboard_upsert_diagnostics', { p_rows: [row({ day: '2026-11-20', value: { players: 7 } }), row({ day: '2026-12-03', value: { players: 5 } })] })).toBe(2);
  // Two rows for one key in a call: the last one wins, with no "cannot affect row a second time".
  expect(await rpc(pg, 'dashboard_upsert_diagnostics', { p_rows: [row({ section: 'graphics', value: { a: 1 } }), row({ section: 'graphics', value: { a: 2 } })] })).toBe(1);
  expect(await rpc(pg, 'dashboard_upsert_diagnostics', { p_rows: [row({ game_slug: 'nope' }), row({ value: [1, 2] })] })).toBe(0);
  await expect(rpc(pg, 'dashboard_upsert_diagnostics', { p_rows: [row({ section: 'Bad Name' })] })).rejects.toThrow();
  const got = await pg.query(`select section, day::text as day, value from game_diagnostics where game_slug = 'game-4' order by section, day`);
  expect(got.rows.map((r) => `${r.section} ${r.day} ${JSON.stringify(r.value)}`)).toEqual(['graphics 2026-12-08 {"a":2}', 'load 2026-11-20 {"players":7}', 'load 2026-12-03 {"players":5}', 'load 2026-12-08 {"players":2}']);

  // The newest row a section, and beside it the newest one a whole window older (not the one 5 days back).
  const d = await rpc(pg, 'dashboard_diagnostics', { p_slug: 'game-4', p_window: 14 });
  expect(d.sections.load).toMatchObject({ day: '2026-12-08', value: { players: 2 } });
  expect(d.prev.load).toMatchObject({ day: '2026-11-20', value: { players: 7 } });
  expect(d.prev.graphics).toBeUndefined();
  expect((await rpc(pg, 'dashboard_diagnostics', { p_slug: 'game-4', p_window: 14, p_day: '2026-12-05' })).sections.load.day).toBe('2026-12-03');
  expect(await rpc(pg, 'dashboard_diagnostics', { p_slug: 'nope' })).toEqual({ slug: 'nope', window_days: 14, sections: {}, prev: {} });
});

test('alerts: the kind is kept, and every device that already had notifications on gets it', async () => {
  const sub = { p_endpoint: 'https://push.test/alerts-device', p_p256dh: 'k', p_auth: 'a' };
  expect(await rpc(pg, 'dashboard_push_subscribe', { ...sub, p_kinds: ['sales', 'alerts', 'nonsense'] })).toEqual({ kinds: ['alerts', 'sales'] });
  expect(await rpc(pg, 'dashboard_push_subscribe', { ...sub, p_endpoint: 'https://push.test/default' })).toEqual({ kinds: ['alerts', 'downloads', 'players', 'reviews', 'sales', 'sync'] });
  // The state of what is firing lives in the game's fact alerts.state (server/notify.js), not in a function of its own.
  expect((await pg.query(`select count(*)::int as n from pg_proc where proname = 'dashboard_push_alerts'`)).rows[0].n).toBe(0);
  expect(Array.isArray(await rpc(pg, 'dashboard_push_changes', {}))).toBe(true);
});

test('a sync writes the readout fact and four history rows, then waits out the hour', async () => {
  await forgetReadout();
  const now = steadyNow(), today = dayIn(now, ZONE);
  const { runs } = await posthogSync({ now });
  expect(runs[0]).toMatchObject({ source: 'posthog', status: 'ok' });
  expect(runs[0].message).toMatch(/No on-sale time for iOS 9\.9\.9: its players are left out/);
  const fact = await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.diagnostics' });
  expect(fact).toMatchObject({ v: 1, today, players: 12, excluded: { emulator: 1, unlisted: 1 } });
  expect(fact.ranges['7d'].all.cur.load.first).toEqual({ n: 10, avg: 18.9, p50: 16, p90: 40 });
  const rows = await pg.query(`select section, window_days, day::text as day, updated_at from game_diagnostics where game_slug = 'pearl-tide' order by section`);
  expect(rows.rows.map((r) => `${r.section} ${r.window_days} ${r.day}`)).toEqual(['funnel 14 ' + today, 'graphics 14 ' + today, 'load 14 ' + today, 'store 14 ' + today]);
  const d = await rpc(pg, 'dashboard_diagnostics', { p_slug: 'pearl-tide' });
  expect(d.sections.graphics.value.context_lost).toMatchObject({ play: { n: 1 }, background: { n: 1 } });
  const cohorts = await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.cohorts' });
  expect(cohorts.excluded).toMatchObject({ review: 0, unlisted: 0 });
  expect(cohorts.truncated).toBe(false);

  // Ten minutes on: nothing new. An hour on: a new readout.
  await posthogSync({ now: now + 10 * 60000 });
  expect((await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.diagnostics' })).as_of).toBe(fact.as_of);
  const again = await pg.query(`select updated_at from game_diagnostics where game_slug = 'pearl-tide' order by section`);
  expect(again.rows.map((r) => +r.updated_at)).toEqual(rows.rows.map((r) => +r.updated_at));
  await posthogSync({ now: now + 60 * 60000 });
  expect((await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.diagnostics' })).as_of).toBe(new Date(now + 60 * 60000).toISOString());
});

test('a database without the diagnostics table loses the history and nothing else', async () => {
  await forgetReadout();
  await pg.query(`delete from metrics_daily where game_slug = 'pearl-tide' and source = 'posthog'`);
  const wrap = (f) => (url, opts) => (String(url).endsWith('/rpc/dashboard_upsert_diagnostics') ? new Response('{"message":"Could not find the function"}', { status: 404 }) : f(url, opts));
  const { runs } = await posthogSync({ wrap });
  expect(runs[0].status).toBe('ok');
  expect(runs[0].message).toMatch(/Diagnostics history not saved: HTTP 404/);
  expect((await pg.query(`select count(*)::int as n from metrics_daily where game_slug = 'pearl-tide' and source = 'posthog'`)).rows[0].n).toBeGreaterThan(100);
  const fact = await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.diagnostics' });
  expect(fact.v).toBe(1);
  expect(fact.snapshot.sections.store.value.by_platform.android).toMatchObject({ tap: 2, error: 1, not_ready: 0 });
  expect(fact.snapshot.sections.load.day).toBe(fact.today);
  expect(fact.snapshot.prev.load.value.to).toBe(fact.snapshot.prev.load.day);
  expect(Date.parse(fact.today) - Date.parse(fact.snapshot.prev.load.day)).toBe(14 * DAYMS);
});

test('a release missing from on_sale is named in the run, and iOS takes its time from the listing until config has it', async () => {
  const games = mockGames(fixtureGames()).map((g) => (g.slug !== 'pearl-tide' ? g : { ...g, posthog: { ...g.posthog, cohorts: { ...g.posthog.cohorts, on_sale: { ios: { '1.3.9': '2020-01-01T00:00:00Z' }, android: MOCK_ON_SALE } } } }));
  await forgetReadout();
  await pg.query(`delete from game_facts where game_slug = 'pearl-tide' and key = 'listing.ios'`);
  const lagging = await posthogSync({ games });
  expect(lagging.runs[0].message).toMatch(/No on-sale time for .*iOS 1\.3\.13.*: its players are left out \(config\/games\.json, posthog\.cohorts\.on_sale\)/);
  const before = await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.diagnostics' });
  expect(before.excluded.unlisted).toBe(10); // every iOS player in the cast: all on 1.3.12, 1.3.13 or 9.9.9
  expect(before.unlisted).toEqual(['iOS 1.3.12', 'iOS 1.3.13', 'iOS 9.9.9']);

  await rpc(pg, 'dashboard_upsert_facts', { p_facts: [{ game_slug: 'pearl-tide', key: 'listing.ios', value: { version: '1.3.13', version_released: '2020-01-02T00:00:00Z' } }] });
  await forgetReadout();
  const caught = await posthogSync({ games });
  expect(caught.runs[0].message).not.toMatch(/iOS 1\.3\.13/);
  const after = await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.diagnostics' });
  expect(after.excluded.unlisted).toBe(1);
  expect(after.on_sale.ios).toEqual({ '1.3.9': '2020-01-01T00:00:00Z', '1.3.13': '2020-01-02T00:00:00Z' });
  expect((await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.cohorts' })).on_sale.ios['1.3.13']).toBe('2020-01-02T00:00:00Z');
  await pg.query(`delete from game_facts where game_slug = 'pearl-tide' and key = 'listing.ios'`);
});

test('a Lite launch is counted as Lite and never as a graphics level; the new counters land as daily rows', async () => {
  const day = dayIn(Date.now(), ZONE);
  const wrap = (f) => async (url, opts) => {
    const q = String(url).includes('posthog.com') ? JSON.parse(opts.body).query.query : '';
    if (q.includes("'FTUE:%'") && !q.startsWith('/* diag:')) {
      const rows = [[day, 'ios', 'Gfx:Lite:1', 3, 2], [day, 'ios', 'Gfx:Level:2', 5, 5], [day, 'ios', 'Load:Stopped', 2, 1], [day, 'android', 'Help:Stuck:Caves', 4, 3], [day, 'ios', 'Pearls:Short', 6, 4],
        [day, 'ios', 'Store:Error:pearls.pouch', 2, 2], [day, 'android', 'Store:Fail:coins.small', 1, 1], [day, 'ios', 'Store:NotReady:pearls.pouch:busy', 1, 1], [day, 'ios', 'Shop:Open:wardrobe:short:open', 3, 3]];
      return new Response(JSON.stringify({ columns: ['day', 'platform', 'event', 'n', 'users'], results: rows }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return f(url, opts);
  };
  const { daily } = await posthogSync({ wrap, dryRun: true });
  const v = (p, k) => daily.find((r) => r.platform === p && r.date === day && r.metric_key === k)?.metric_value;
  expect(v('ios', 'gfx_lite:1')).toBe(2);
  expect(v('ios', 'gfx_level:2')).toBe(5);
  expect(daily.some((r) => r.metric_key === 'gfx_level:1')).toBe(false);
  expect([v('ios', 'load_stopped'), v('android', 'help_stuck'), v('android', 'help_stuck:Caves'), v('ios', 'shortage')]).toEqual([2, 4, 4, 6]);
  expect([v('ios', 'store_error:pearls.pouch'), v('android', 'store_error:coins.small'), v('all', 'store:Error'), v('ios', 'store_notready:busy'), v('ios', 'store_open_short')]).toEqual([2, 1, 3, 1, 3]);
  expect(v('android', 'load_stopped')).toBe(0);
});

test('the mock answers a query it does not know with an error, not with rows of the wrong shape', async () => {
  const r = await mockFetch()('https://us.posthog.com/api/projects/1/query/', { method: 'POST', body: JSON.stringify({ query: { kind: 'HogQLQuery', query: 'select 1 as anything' } }) });
  expect(r.status).toBe(400);
  expect((await r.json()).detail).toMatch(/no answer/);
  const tagged = await mockFetch()('https://us.posthog.com/api/projects/1/query/', { method: 'POST', body: JSON.stringify({ query: { kind: 'HogQLQuery', query: '/* diag:nope */ select 1' } }) });
  expect(tagged.status).toBe(400);
});

test('times keep the zone they name: an offset is that instant, and only a time with no zone is UTC', () => {
  expect(ms('2026-12-08T09:10:00-06:00')).toBe(Date.parse('2026-12-08T15:10:00Z'));
  expect(ms('2026-12-08T09:10:00.123456-06:00')).toBe(Date.parse('2026-12-08T15:10:00.123Z'));
  expect(ms('2026-12-08 09:10:00-0600')).toBe(Date.parse('2026-12-08T15:10:00Z'));
  expect(ms('2026-12-08T20:40:00+05:30')).toBe(Date.parse('2026-12-08T15:10:00Z'));
  expect(ms('2026-12-08T15:10:00+00')).toBe(Date.parse('2026-12-08T15:10:00Z'));
  expect(ms('2026-12-08T15:10:00Z')).toBe(Date.parse('2026-12-08T15:10:00Z'));
  expect(ms('2026-12-08 15:10:00')).toBe(Date.parse('2026-12-08T15:10:00Z')); // ClickHouse's, no zone: UTC
  expect(ms('2026-12-08T15:10:00.5')).toBe(Date.parse('2026-12-08T15:10:00.500Z'));
  expect(ms('2026-12-08')).toBe(Date.parse('2026-12-08T00:00:00Z'));
  expect(ms(1765206600000)).toBe(1765206600000);
  expect([ms(null), ms('')].every(Number.isNaN)).toBe(true);
  // Pearl Tide's 1.3.13 went on sale at 15:05:04Z: a first launch at 09:10 in Chicago is five minutes after, a player.
  const onSale = { ios: { '1.3.13': '2026-12-05T15:05:04Z' } };
  expect(verdict({ id: 'p', platform: 'ios', version: '1.3.13', t0: ms('2026-12-05T09:10:00-06:00') }, { onSale })).toBe('player');
  expect(verdict({ id: 'p', platform: 'ios', version: '1.3.13', t0: ms('2026-12-05T09:00:00-06:00') }, { onSale })).toBe('review');
});

test('a row that says iPad is an iPad, screen or no screen; the cohorts\' first-launch evidence decides who is a player', () => {
  expect(classOf('ios', '', 'ipados', 'iPadOS', 'iPad14,5')).toBe('ipad');
  expect(classOf('ios', '', 'ios', 'ios', 'iPad14,5')).toBe('ipad');
  expect(classOf('ios', '', 'ios', 'ios', 'iPhone16,2')).toBe('iphone');
  const now = steadyNow(), today = dayIn(now, ZONE), t = now - 2 * DAYMS, s = (x) => new Date(x).toISOString().slice(0, 19).replace('T', ' ');
  const base = { os: 'ios', ua: 'Mozilla/5.0 (iPhone)', model: '', country: 'US', version: '1.3.13', screen: '', f: 1, t0: s(t), v0: '1.3.13', currency: '' };
  const players = [
    // An iPad with no screen event: its platform, OS and model all say so.
    { ...base, id: 'pad', plat: 'iPadOS', os: 'ipados', model: 'iPad14,5', city: 'Austin', plat0: 'iPadOS', os0: 'ipados', ua0: 'Mozilla/5.0 (iPad)', city0: 'Austin' },
    // Started in Cupertino (App Review), seen since in Oakland: the cohorts leave them out, and so do the diagnostics.
    { ...base, id: 'rev', plat: 'ios', city: 'Oakland', plat0: 'ios', os0: 'ios', ua0: base.ua, city0: 'Cupertino' },
  ];
  const events = players.map((p) => ({ id: p.id, ts: s(t), event: 'Load:Ready', value: 9, version: '1.3.13' }));
  const S = prepare({ players, events }, { rules: RULES, live: new Set(['ios']) });
  expect(S.who.get('pad')).toMatchObject({ platform: 'ios', cls: 'ipad' });
  expect(S.who.has('rev')).toBe(false);
  expect(S.excluded.review).toBe(1);
});

test('the events page by a cursor on (timestamp, uuid), never OFFSET, and every row comes back once', async () => {
  const cfg = settings(pearl()), q = queries({ P: 'p', scan: 'timestamp >= x', first: cfg.first_event, shortage: cfg.shortage_event, cap: 2, at: (t) => `T${t}` });
  for (const sql of [q.players, q.events(), q.events({ tus: '1765206600123456', uid: '00000000-0000-7000-8000-000000000001' }), q.lost]) expect(sql).not.toMatch(/\boffset\b/i);
  expect(q.events({ tus: '1765206600123456', uid: '00000000-0000-7000-8000-000000000001' })).toContain("timestamp < T1765206601000 and (toUnixTimestamp64Micro(timestamp) < 1765206600123456 or (toUnixTimestamp64Micro(timestamp) = 1765206600123456 and uuid < toUUID('00000000-0000-7000-8000-000000000001')))");
  // A cursor that isn't a time and a uuid never reaches a query.
  expect(() => q.events({ tus: '1 or 1=1', uid: 'x' })).toThrow(/without its timestamp and uuid/);

  // Against the mock (which refuses OFFSET as PostHog does), 20 rows a page: every event, once, in order.
  const fake = mockFetch(), sent = [];
  const hogql = async (query) => {
    sent.push(query);
    const r = await fake('https://us.posthog.com/api/projects/1/query/', { method: 'POST', body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.json()).detail}`);
    const j = await r.json(); return j.results.map((x) => Object.fromEntries(j.columns.map((c, i) => [c, x[i]])));
  };
  const all = diagCast(dayIn(Date.now(), ZONE)).events.length;
  const paged = await pull({ hogql, P: 'p', scan: 'timestamp >= x', cfg, cap: 20, pages: 1000 });
  expect(paged.events).toHaveLength(all);
  expect(new Set(paged.events.map((e) => e.uid)).size).toBe(all);
  expect(paged.events.map((e) => +e.tus)).toEqual(paged.events.map((e) => +e.tus).sort((a, b) => b - a));
  expect(paged.truncated).toBe(false);
  expect(sent.filter((x) => x.startsWith('/* diag:events */'))).toHaveLength(Math.ceil(all / 20) + (all % 20 ? 0 : 1));
  // Out of pages: what came is kept, and the readout says it was cut short.
  expect(await pull({ hogql, P: 'p', scan: 'timestamp >= x', cfg, cap: 20, pages: 3 })).toMatchObject({ truncated: true, events: { length: 60 } });

  // The mock answers OFFSET, OFFSET 0 included, with PostHog's validation error.
  const ask = (query) => fake('https://us.posthog.com/api/projects/1/query/', { method: 'POST', body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }) });
  for (const bad of [`${q.events()} offset 0`, 'select 1 limit 1 OFFSET 50000']) {
    const r = await ask(bad);
    expect(r.status).toBe(400);
    expect((await r.json()).detail).toMatch(/OFFSET is not allowed/);
  }
  expect((await (await ask("/* diag:nope */ select 1 where event = 'offset'")).json()).detail).toMatch(/no answer/); // a quoted word is not the clause
});

test('a throttled readout is not a success: a PostHog that refuses every query is an error, not ok', async () => {
  await forgetReadout();
  const now = steadyNow();
  expect((await posthogSync({ now })).runs[0].status).toBe('ok');
  // A minute on, the readout's clock holds the diagnostics off, and PostHog answers 401 to everything.
  const down = (f) => (url, opts) => (String(url).includes('posthog.com') ? new Response('{"detail":"bad key"}', { status: 401 }) : f(url, opts));
  const { runs } = await posthogSync({ now: now + 60000, wrap: down });
  expect(runs[0].status).toBe('error');
  expect(runs[0].message).toMatch(/cohorts: HTTP 401/);
});

test('a readout whose history the database refused is read and written again on the next run, not held off for the hour', async () => {
  await forgetReadout();
  await pg.query(`delete from game_diagnostics where game_slug = 'pearl-tide'`);
  const now = steadyNow();
  const refuse = (f) => (url, opts) => (String(url).endsWith('/rpc/dashboard_upsert_diagnostics') ? new Response('{"message":"canceling statement due to statement timeout"}', { status: 400 }) : f(url, opts));
  const first = await posthogSync({ now, wrap: refuse });
  expect(first.runs[0].status).toBe('ok');
  expect(first.runs[0].message).toMatch(/Diagnostics history not saved: HTTP 400/);
  expect((await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.diagnostics' })).history).toBe('unsaved');
  // Fifteen minutes on: the readout runs again and its rows land.
  const again = await posthogSync({ now: now + 15 * 60000 });
  expect(again.runs[0].message).not.toMatch(/not saved/);
  expect((await pg.query(`select count(*)::int as n from game_diagnostics where game_slug = 'pearl-tide'`)).rows[0].n).toBe(4);
  const fact = await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: 'posthog.diagnostics' });
  expect(fact.as_of).toBe(new Date(now + 15 * 60000).toISOString());
  expect(fact.history).toBeUndefined();
});

test('the service role can read and write the diagnostics history and claim alert state on a database with Supabase\'s roles', async () => {
  const db = new PGlite();
  // As on Supabase: the roles exist, the service role bypasses row level security, and no table is granted by default.
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const f of fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort()) await db.exec(fs.readFileSync(`supabase/migrations/${f}`, 'utf8'));
  await db.exec(`insert into games (slug, display_name) values ('g1', 'G')`);
  await db.exec('set role service_role');
  const one = async (sql) => (await db.query(sql)).rows[0].r;
  expect(await one(`select public.dashboard_upsert_diagnostics('[{"game_slug":"g1","section":"load","window_days":14,"day":"2026-12-08","value":{"a":1}}]'::jsonb) as r`)).toBe(1);
  expect((await one(`select public.dashboard_diagnostics('g1', 14, null) as r`)).sections.load.value).toEqual({ a: 1 });
  expect(await one(`select public.dashboard_alerts_claim('g1', 0, '{"rev":1,"firing":{}}'::jsonb) as r`)).toBe(true);
  expect(await one(`select public.dashboard_alerts_claim('g1', 0, '{"rev":1,"firing":{}}'::jsonb) as r`)).toBe(false); // already claimed at rev 0
  expect(await one(`select public.dashboard_alerts_claim('g1', 1, '{"rev":2,"firing":{}}'::jsonb) as r`)).toBe(true);
  expect(await one(`select public.dashboard_push_kinds() as r`)).toContain('alerts');
  await db.exec('reset role');
  // anon and authenticated still can't.
  await db.exec('set role anon');
  await expect(db.query(`select public.dashboard_diagnostics('g1', 14, null)`)).rejects.toThrow(/permission denied/);
  await db.exec('reset role');
});
