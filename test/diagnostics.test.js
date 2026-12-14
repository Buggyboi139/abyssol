// The diagnostics panels' view model, their Markdown, and the API end to end: first against a database without the
// diagnostics migration (every panel an empty state, no regressions, nothing fails), then with the migration applied
// and a snapshot in it.
import fs from 'node:fs';
import { test, expect, beforeAll } from 'bun:test';
import { makeDb, dbFetch, LOCAL_KEY } from '../scripts/localdb.mjs';
import { hashPassword } from '../server/auth.js';
import { buildGame, buildOverview, rangeDates } from '../server/metrics.js';
import { buildDiagnostics, vcmp } from '../server/diagnostics.js';
import { table, alertsMd, digestMd, diagnosticsMd, windowWords } from '../src/markdown.js';
import { pages } from './pages.mjs';
import { TO, PREV_TO, load, graphics, funnel, groups, group, store, full, snapOf } from './diag-fixture.mjs';

const NOW = Date.parse(`${TO}T20:00:00Z`), { from, to } = rangeDates('30d', NOW);
const HOUR = 3600000;
const gameRow = (status = 'live', ios = 'live', android = 'live') => ({ slug: 'pearl-tide', display_name: 'Pearl Tide', status, config: { platforms: { ios: { status: ios, launched: '2026-11-06' }, android: { status: android, launched: '2026-11-26' } } } });
const tot = (sum) => ({ sum, avg: sum / 30, last: 1, n: 30 });
const raw = ({ platform = 'all', game = gameRow() } = {}) => ({
  game, platform, from, to, prev: {}, series: {}, hourly: {}, cohorts: [],
  totals: { 'posthog.dau': tot(300), 'posthog.loads': tot(100), 'posthog.load_secs': tot(900), 'posthog.context_lost': tot(5), 'posthog.gfx_lite': tot(30) },
  sync: [{ source: 'posthog', last_status: 'ok', last_ok: new Date(NOW - HOUR).toISOString(), last_run: new Date(NOW - HOUR).toISOString(), last_message: '' }],
});
const view = (snap, opts) => buildGame(raw(opts), { range: '30d', now: NOW, diagnostics: snap });
const moreLabels = (v) => (v.extras.more || []).map((t) => t.label);

test('without a snapshot every diagnostics panel is an empty state, there are no regressions, and the old tiles stay', () => {
  const v = view(null);
  for (const k of ['load', 'gfx', 'funnel', 'store']) expect(v.extras.diagnostics[k].empty).toEqual({ kind: 'none', badge: 'No snapshot yet', text: '' });
  expect(v.alerts).toEqual([]);
  expect(moreLabels(v)).toEqual(expect.arrayContaining(['Average load time', 'Lost graphics context', 'Lite graphics, player-days']));
  expect(moreLabels(v)).not.toContain('Fell back to lite graphics');
  // A PostHog sync that failed names itself.
  const bad = buildGame({ ...raw(), sync: [{ source: 'posthog', last_status: 'error', last_ok: null, last_run: new Date(NOW).toISOString(), last_message: 'boom' }] }, { range: '30d', now: NOW, diagnostics: null });
  expect(bad.extras.diagnostics.load.empty).toMatchObject({ kind: 'error', badge: 'Sync error', text: 'PostHog' });
});

test('a full snapshot gives first and repeat percentiles with their change, devices for the platform, and the loss rate over launches', () => {
  const snap = snapOf(full(TO), { ...full(PREV_TO), load: load(PREV_TO, { first: { n: 120, p90: 12 } }) });
  const d = view(snap).extras.diagnostics;
  expect(d).toMatchObject({ window_days: 14, from: '2026-11-25', to: TO, prev_to: PREV_TO, players: 640, truncated: false });
  expect(d.load.first).toMatchObject({ n: 120, p50: 7, p90: 14, delta: { unit: 'pct', dir: 1, good: false } });
  expect(d.load.repeat.delta).toMatchObject({ dir: 0 });
  expect(d.load.startup_deaths).toMatchObject({ n: 6, rate: 6 / 1020 });
  expect(d.load.slowest.map((r) => r.device)).toEqual(['SM-A125U', '393x852_3', '810x1080_2']);
  expect(d.load.both_platforms).toBe(false);
  const ios = view(snap, { platform: 'ios' }).extras.diagnostics;
  expect(ios.load.first.n).toBe(72);
  expect(ios.load.slowest.map((r) => r.device)).toEqual(['393x852_3', '810x1080_2']);
  expect(ios.load.both_platforms).toBe(true);
  expect(d.gfx).toMatchObject({ front: 6, launches: 1020, loss_rate: 6 / 1020, lost: { play: { n: 4 }, background: { n: 9 }, loading: { n: 2 } } });
  expect(d.gfx.flagships_low).toEqual([{ device: '430x932_3', platform: 'ios', players: 12, at_level_1: 9, lite_2: 5, auto: 4 }]);
  expect(view(snap, { platform: 'android' }).extras.diagnostics.gfx.flagships_low).toEqual([]);
  // With the snapshot's load and graphics in, their rough tiles go.
  expect(moreLabels(view(snap))).not.toEqual(expect.arrayContaining(['Average load time']));
  expect(moreLabels(view(snap))).not.toContain('Lite graphics, player-days');
  expect(moreLabels(view(snap))).not.toContain('Lost graphics context');
});

test('the first-minutes funnel is a cohort: a share never passes 100%, and each platform shows its own forms', () => {
  const bad = group('ios', 'iphone', '*', 50, [1, 0.5, 0.3, 0.1]);
  bad.steps[1].in_first = 80;                                                   // more than the cohort: bad data
  const snap = snapOf({ funnel: funnel(TO, [...groups().filter((g) => g.form !== 'iphone'), bad]) });
  const all = view(snap).extras.diagnostics.funnel;
  expect(all.classes.map((c) => c.id)).toEqual(['all', 'iphone', 'ipad', 'android']);
  for (const c of all.classes) for (const s of c.steps) expect(s.share).toBeLessThanOrEqual(1);
  expect(all.classes[1].steps[1].share).toBe(1);
  expect(all.labels).toEqual(['Loaded', 'Swam', 'Dressed', 'Runway']);
  const ios = view(snap, { platform: 'ios' }).extras.diagnostics.funnel;
  expect(ios.classes.map((c) => c.id)).toEqual(['ios', 'iphone', 'ipad']);
  expect(ios.classes.map((c) => c.label)).toEqual(['All iOS', 'iPhone', 'iPad']);
  // Android is one form: its view has its own row and nothing to split it by.
  expect(view(snap, { platform: 'android' }).extras.diagnostics.funnel.classes.map((c) => [c.id, c.label])).toEqual([['android', 'All Android']]);
  expect(all.stuck.areas).toEqual([{ area: 'Sea', n: 3 }, { area: 'Reef', n: 2 }]);
});

test('Lite splits each player once into by model and after a loss; store errors with no reason read as unknown', () => {
  const d = view(snapOf(full(TO))).extras.diagnostics;
  expect(d.gfx.lite).toEqual([
    { level: '1', players: 21, by_model: 13, after_loss: 8, launches_after: 40, launches_lite: 22, sticky: 0.55 },
    { level: '2', players: 4, by_model: 0, after_loss: 4, launches_after: 6, launches_lite: 6, sticky: 1 },
  ]);
  for (const l of d.gfx.lite) expect(l.by_model + l.after_loss).toBe(l.players);
  expect(d.store).toMatchObject({ attempts: 200, errors: 4, error_rate: 0.02, unknown_reasons: true, delta_error: null });
  expect(d.store.reasons).toEqual([{ kind: 'error', code: 'unknown', n: 4, players: 3 }, { kind: 'not_ready', code: 'loading', n: 3, players: 2 }]);
  const named = view(snapOf({ store: store(TO, { errors: [{ sku: 'x', reason: 'network', platform: 'ios', n: 2, players: 2 }] }) })).extras.diagnostics.store;
  expect(named.unknown_reasons).toBe(false);
  expect(named.shortage).toMatchObject({ n: 12, then_tapped: 5, from: [{ key: 'wardrobe', n: 7 }, { key: 'runway', n: 2 }] });
});

test('a missing section, an unknown shape or junk values draw empty states and never throw', () => {
  const d = view(snapOf({ store: store(TO) })).extras.diagnostics;
  expect(d.load.empty.badge).toBe('No snapshot yet');
  expect(d.store.empty).toBeUndefined();
  for (const junk of [{}, [], 'x', { sections: [] }, { sections: { load: { value: [] }, funnel: { value: { groups: 'no' } }, store: { value: { funnel: 5 } } } }]) {
    const x = view(junk);
    expect(x.alerts).toEqual([]);
    expect(Object.keys(x.extras.diagnostics)).toEqual(expect.arrayContaining(['load', 'gfx', 'funnel', 'store']));
  }
  // A section with nothing for the platform says so.
  expect(buildDiagnostics(snapOf({ load: { loads: [{ platform: 'ios', version: '*', kind: 'first', n: 5, p90: 9 }] } }), { platform: 'android' }).load.empty.badge).toBe('No Android launches in the window');
  expect(vcmp('1.3.10', '1.3.9')).toBeGreaterThan(0);
});

test('a game that is not live has no diagnostics unless a forced sync wrote a snapshot, and never any regressions', () => {
  const review = { game: gameRow('in_review', 'in_review', 'in_review') };
  expect(view(null, review).extras.diagnostics).toBeNull();
  const forced = view(snapOf({ ...full(TO), load: load(TO, { first: { n: 120, p90: 40 } }) }, full(PREV_TO)), review);
  expect(forced.extras.diagnostics.load.first.p90).toBe(40);
  expect(forced.alerts).toEqual([]);
});

test('the overview carries each game\'s regressions', () => {
  const slow = snapOf({ ...full(TO), load: load(TO, { first: { n: 120, p90: 21 } }) }, full(PREV_TO));
  const other = { ...raw(), game: { ...gameRow(), slug: 'other', display_name: 'Other' } };
  const o = buildOverview({ from, to, games: [raw(), other] }, { range: '30d', now: NOW, diagnostics: { 'pearl-tide': slow } });
  expect(o.games.map((g) => [g.game.slug, g.alerts.map((a) => a.id)])).toEqual([['pearl-tide', ['android|load_first_p90', 'ios|load_first_p90']], ['other', []]]);
  expect(o.games[0].alerts[0].severity).toBe('critical');
});

test('the digest is Markdown from the body alone: regressions, then each section with its figures right-aligned', () => {
  expect(table(['Metric', 'Change'], [['a', '▲ 12%'], ['b', '+0.4 pp'], ['c', '▼ 3']])).toContain('| --- | ---: |');
  expect(table(['Metric', 'Change'], [['a', 'up a lot']])).toContain('| --- | --- |');
  const slow = snapOf({ ...full(TO), load: load(TO, { first: { n: 120, p90: 21 } }) }, full(PREV_TO));
  const v = view(slow);
  const md = digestMd(v, { title: 'Pearl Tide', lines: ['**Range:** Last 30 days'] });
  expect(md.startsWith('# Pearl Tide — diagnostics digest\n\n**Range:** Last 30 days\n\n## Regressions\n\n- **Critical** · Android · Android first-launch load p90 21.0 s, was 14.0 s')).toBe(true);
  expect(md).toContain('- **Critical** · iOS · iOS first-launch load p90 21.0 s, was 14.0 s');
  for (const h of ['## Diagnostics', '### Load time', '### Graphics health', '### First 5 minutes', '### Store friction']) expect(md).toContain(h);
  expect(md).toContain('_Last 14 days, Nov 25 to Dec 8, against the 14 days to Nov 24._');
  expect(md).toContain('| First | 11 s | 16 s | 21 s | +50% | 120 | 120 |');
  expect(md).toContain('**Errors:** 2.00% of price taps (4 in 200), no change against the window before');
  expect(md).toContain('_The games send no reason with a store error yet, so every error reads as unknown._');
  expect(md.endsWith('\n')).toBe(true);
  // "No regressions" only when they were checked: none without a snapshot, none when it couldn't be read.
  expect(digestMd(view(null), { title: 'Pearl Tide' })).toContain('## Regressions\n\n_Regressions not checked yet: no diagnostics snapshot._');
  const failed = view({ unavailable: true });
  expect(failed.alerts_status).toBe('unavailable');
  expect(failed.extras.diagnostics.load.empty.badge).toBe('Could not read the snapshot');
  expect(digestMd(failed, { title: 'Pearl Tide' })).toContain('## Regressions\n\n_Regressions not checked: the diagnostics snapshot could not be read._');
  expect(digestMd(view(snapOf(full(TO), full(PREV_TO))), { title: 'Pearl Tide' })).toContain('## Regressions\n\n_No regressions._');
  expect(diagnosticsMd(view(null).extras.diagnostics)).toContain('### Load time\n\n_No snapshot yet_');
  expect(windowWords(view(snapOf(full(TO))).extras.diagnostics)).toBe('Last 14 days, Nov 25 to Dec 8, nothing earlier to compare yet');
  expect(alertsMd([])).toBe('_No regressions._');
  const o = buildOverview({ from, to, games: [raw()] }, { range: '30d', now: NOW, diagnostics: { 'pearl-tide': slow } });
  const omd = digestMd(o, { title: 'Abyssol overview' });
  expect(omd).toContain('# Abyssol overview — regressions digest');
  expect(omd).toContain('## Pearl Tide\n\n- **Critical**');
});

// ---- The API, against the local database ----

const DB = 'http://db.test';
let pg, call, cookie;
// The diagnostics migration, the real file: the tests take it out to stand for a database it hasn't reached yet,
// then put it back.
const MIGRATION = fs.readFileSync(new URL('../supabase/migrations/20261209000100_diagnostics.sql', import.meta.url), 'utf8');

beforeAll(async () => {
  pg = await makeDb();
  globalThis.fetch = dbFetch(pg, DB, globalThis.fetch);
  const env = { SUPABASE_URL: DB, SUPABASE_SERVICE_ROLE_KEY: LOCAL_KEY, SESSION_SECRET: 'x'.repeat(40), DASHBOARD_USERNAME: 'Owner', DASHBOARD_PASSWORD: await hashPassword('correct horse battery staple', 1000) };
  call = pages(env);
  const r = await call('/api/login', { method: 'POST', body: { username: 'owner', password: 'correct horse battery staple' } });
  cookie = r.headers.get('set-cookie').split(';')[0];
});

test('before the diagnostics migration the game and the overview still answer, with empty panels and no regressions', async () => {
  await pg.exec('drop function public.dashboard_diagnostics(text, int, date); drop function public.dashboard_upsert_diagnostics(jsonb); drop table public.game_diagnostics;');
  const v = await (await call('/api/game/pearl-tide?range=7d', { headers: { cookie } })).json();
  expect(v.alerts).toEqual([]);
  for (const k of ['load', 'gfx', 'funnel', 'store']) expect(v.extras.diagnostics[k].empty).toBeTruthy();
  const c = await (await call('/api/game/chillwater-lake?range=7d&platform=ios', { headers: { cookie } })).json();
  expect(c.extras.diagnostics).toBeNull();
  expect(c.alerts).toEqual([]);
  const o = await (await call('/api/overview?range=7d', { headers: { cookie } })).json();
  expect(o.games.map((g) => g.alerts)).toEqual([[], [], [], []]);
});

test('with the snapshots in the database the page reads them and the regressions they show', async () => {
  await pg.exec(MIGRATION);
  const today = new Date().toISOString().slice(0, 10), before = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
  const rows = [
    ...Object.entries({ ...full(today), load: load(today, { first: { n: 120, p90: 21 } }) }).map(([section, value]) => [section, today, value]),
    ...Object.entries(full(before)).map(([section, value]) => [section, before, value]),
  ];
  for (const [section, day, value] of rows) await pg.query('insert into game_diagnostics (game_slug, section, window_days, day, value) values ($1, $2, 14, $3, $4)', ['pearl-tide', section, day, JSON.stringify(value)]);
  const v = await (await call('/api/game/pearl-tide?range=7d&platform=ios', { headers: { cookie } })).json();
  expect(v.extras.diagnostics).toMatchObject({ to: today, prev_to: before, load: { first: { n: 72, p90: 21 } } });
  expect(v.extras.diagnostics.funnel.classes.map((c) => c.id)).toEqual(['ios', 'iphone', 'ipad']);
  // The seeded config has Android in review: only the live platform is watched.
  expect(v.alerts.map((a) => a.id)).toEqual(['ios|load_first_p90']);
  const o = await (await call('/api/overview?range=7d', { headers: { cookie } })).json();
  expect(o.games.map((g) => g.alerts.length)).toEqual([1, 0, 0, 0]);
});

test('a platform still in review shows nothing borrowed from the live one, and a not-ready reason stays on its own platform', () => {
  const L = load(TO), iosOnly = {
    load: { ...L, loads: L.loads.filter((r) => r.platform !== 'android'), slowest: L.slowest.filter((r) => r.platform !== 'android'), launches: { all: L.launches.all, ios: L.launches.ios } },
    graphics: { ...graphics(TO), levels: graphics(TO).levels.filter((r) => r.platform !== 'android') },
    funnel: funnel(TO, groups().filter((g) => g.platform !== 'android')),
    store: store(TO, { errors: [{ sku: 'pearls.pouch', reason: null, platform: 'ios', version: '1.3.13', n: 1, players: 1, sheet_secs_p50: 4 }], not_ready: [{ sku: 'pearls.pouch', why: 'loading', platform: 'ios', n: 1, players: 1 }] }),
  };
  const game = gameRow('live', 'live', 'in_review');
  expect(view(snapOf(iosOnly), { platform: 'android', game }).extras.diagnostics).toBeNull();
  expect(view(snapOf(iosOnly), { platform: 'ios', game }).extras.diagnostics.store.attempts).toBe(200);
  // An Android-only Store:NotReady reason never shows in the iOS failure list.
  const mixed = store(TO, { not_ready: [{ sku: 'coins', why: 'billing_unavailable', platform: 'android', n: 4, players: 2 }, { sku: 'pearls.pouch', why: 'loading', platform: 'ios', n: 1, players: 1 }] });
  const ios = view(snapOf({ store: mixed }), { platform: 'ios' }).extras.diagnostics.store;
  expect(ios.not_ready.map((r) => r.why)).toEqual(['loading']);
  expect(ios.reasons.map((r) => r.code)).not.toContain('billing_unavailable');
  expect(view(snapOf({ store: mixed }), { platform: 'all' }).extras.diagnostics.store.reasons.map((r) => r.code)).toContain('billing_unavailable');
});

test('every launch is the rates\' denominator, and a window with failures and no timed launch still shows its failures', () => {
  // 1,020 timed launches and 30 more with no time (an outlier, or none sent): the rate is over 1,050.
  const d = view(snapOf({ load: load(TO, { extra: 30, deaths: { n: 21, players: 21 } }) })).extras.diagnostics.load;
  expect(d.startup_deaths).toMatchObject({ launches: 1050, rate: 21 / 1050 });
  // Load:NoRenderer and a death while loading, and no Load:Ready at all.
  const none = { ...load(TO), loads: [], slowest: [], launches: { all: { n: 0, players: 0, by_version: {} } }, stopped: { n: 0, players: 0 }, no_start: { n: 2, players: 2 }, startup_deaths: { n: 1, players: 1, by_version: {} } };
  const v = view(snapOf({ load: none })).extras.diagnostics.load;
  expect(v.empty).toBeUndefined();
  expect(v).toMatchObject({ first: null, repeat: null, no_start: { n: 2, players: 2 }, startup_deaths: { n: 1, rate: null } });
  expect(diagnosticsMd(view(snapOf({ load: none })).extras.diagnostics)).toContain('| Did not start | 2 | 2 |');
});

test('a step that lost every player stays on the chart at 0 beside the window before', () => {
  const prev = funnel(PREV_TO, [group('all', '*', '*', 100, [1, 0.8])]), cur = funnel(TO, [group('all', '*', '*', 100, [1])]);
  const f = view(snapOf({ funnel: cur }, { funnel: prev })).extras.diagnostics.funnel;
  expect(f.keys).toEqual(['01_Loaded', '02_Swam']);
  expect(f.classes[0].steps[1]).toMatchObject({ key: '02_Swam', players: 0, share: 0, delta: { value: -80 } });
});

test('a snapshot date that isn\'t a date falls back to the reporting day, and nothing throws drawing it', () => {
  const bad = snapOf({ load: { ...load(TO), from: 'nope', to: 'bad-date', as_of: 'never' } });
  const d = view(bad).extras.diagnostics;
  expect(d).toMatchObject({ to: TO, from: null, as_of: null });
  expect(() => windowWords(d)).not.toThrow();
  expect(() => digestMd(view(bad), { title: 'Pearl Tide' })).not.toThrow();
});

test('the page judges with what the push keeps firing, so a rule between its thresholds reads the same on both', () => {
  // First-launch p90 16 s against 14 s: under the 1.25× that fires it, over the 1.1× that clears it.
  const snap = snapOf({ load: load(TO, { first: { n: 120, p90: 16 } }) }, { load: load(PREV_TO) });
  expect(view(snap).alerts).toEqual([]);
  const firing = { 'ios|load_first_p90': { id: 'ios|load_first_p90', severity: 'warn' }, 'android|load_first_p90': { id: 'android|load_first_p90', severity: 'warn' } };
  const r = { ...raw(), facts: { 'alerts.state': { value: { v: 2, rev: 3, firing } } } };
  expect(buildGame(r, { range: '30d', now: NOW, diagnostics: snap }).alerts.map((a) => a.id).sort()).toEqual(['android|load_first_p90', 'ios|load_first_p90']);
});

test('the latest complete fact supplies all panels if history is absent, stale or briefly unreachable', () => {
  const snapshot = snapOf(full(TO), full(PREV_TO));
  const game = { ...raw(), facts: { 'posthog.diagnostics': { value: { snapshot } } } };
  for (const diagnostics of [null, { unavailable: true }, { sections: {} }, snapOf(full(PREV_TO))]) {
    const v = buildGame(game, { range: '30d', now: NOW, diagnostics });
    expect(v.alerts_status).toBe('ok');
    expect(v.extras.diagnostics).toMatchObject({ to: TO, prev_to: PREV_TO, players: 640 });
    expect(v.extras.diagnostics.store.errors).toBe(4);
    expect(v.extras.diagnostics.load.first.p90).toBe(14);
  }
  const history = snapOf({ ...full(TO), store: store(TO, { error: 17 }) });
  expect(buildGame(game, { range: '30d', now: NOW, diagnostics: history }).extras.diagnostics.store.errors).toBe(17);
});

test('checkout keeps selected-range product and availability counts separate from the diagnostic window', () => {
  const game = raw({ platform: 'android' });
  Object.assign(game.totals, { 'posthog.store:Tap': tot(9), 'posthog.store:Error': tot(2),
    'posthog.store_error:product': tot(2), 'posthog.store:NotReady': tot(3), 'posthog.store_notready:loading': tot(3) });
  const v = buildGame(game, { range: '30d', now: NOW });
  expect(v.extras.store.errors).toEqual([{ key: 'product', value: 2 }]);
  expect(v.extras.store.not_ready).toEqual([{ key: 'loading', value: 3 }]);
  expect(v.extras.diagnostics.store.empty.badge).toBe('No snapshot yet');
});
