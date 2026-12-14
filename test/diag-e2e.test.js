// The diagnostics seam end to end, with nothing stubbed between the two halves: the PostHog sync (mock PostHog, a
// fixed cast copied ten times so every alert rule has its sample) writes game_diagnostics through the real
// migrations in a local Postgres; dashboard_diagnostics answers; the API builds the panels and the regressions;
// the Markdown digest says them; and the sync's own push round tells a device once. Two runs: one a window back,
// one today with every launch twice as slow.
import { test, expect, beforeAll } from 'bun:test';
import nodeCrypto from 'node:crypto';
import { makeDb, dbFetch, rpc, LOCAL_KEY } from '../scripts/localdb.mjs';
import { sync } from '../sync/run.mjs';
import { loadGames, gameRows } from '../sync/lib/config.mjs';
import { fixtureGames } from './games.mjs';
import { mockFetch, mockEnv, mockGames, diagCast, DIAG_COLS, diagPage, refuseOffset } from '../sync/mock/fetch.mjs';
import { SECTIONS } from '../sync/sources/posthog_diag.mjs';
import { dayIn, dayStart } from '../server/zone.js';
import { addDays } from '../server/metrics.js';
import { hashPassword } from '../server/auth.js';
import { makeVapidKeys, b64u } from '../server/webpush.js';
import { ALERT_STATE } from '../server/notify.js';
import { digestMd, diagnosticsMd } from '../src/markdown.js';
import { pages } from './pages.mjs';
import { load, graphics, funnel, store, groups } from './diag-fixture.mjs';

const DB = 'http://db.test', ZONE = 'America/Los_Angeles', H = 3600000, COPIES = 10, SLOW = 2;
const TODAY = dayIn(Date.now(), ZONE), BACK = addDays(TODAY, -14);
const NOW = dayStart(TODAY, ZONE) + 12 * H, THEN = dayStart(BACK, ZONE) + 12 * H;
let pg, call, cookie, env, games;
const pushes = [];

/** Mock PostHog, but the diagnostics' three queries answer the cast for `now`, copied, with launches `slow` times longer. */
function posthogAt(now, slow = 1) {
  const today = dayIn(now, ZONE), base = mockFetch({ today });
  const answer = (columns, results) => new Response(JSON.stringify({ columns, results }), { status: 200, headers: { 'content-type': 'application/json' } });
  return async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('https://push.test/')) { pushes.push({ url: u, urgency: opts.headers?.urgency, topic: opts.headers?.topic }); return new Response('', { status: 201 }); }
    const q = u.includes('posthog.com') ? JSON.parse(opts.body).query.query : '';
    const tag = /^\/\* diag:(\w+) \*\//.exec(q)?.[1];
    if (!tag) return base(url, opts);
    const refused = refuseOffset(q);
    if (refused) return refused;
    const cast = diagCast(today, now), E = (k) => DIAG_COLS.events.indexOf(k);
    const many = (rows, f = (x) => x) => Array.from({ length: COPIES }, (_, k) => rows.map((r) => f([`${r[0]}#${k}`, ...r.slice(1)], k))).flat();
    if (tag === 'players') return answer(DIAG_COLS.players, many(cast.players));
    if (tag === 'lost') return answer(DIAG_COLS.lost, many(cast.lost));
    // Each copy its own uuids, so the keyset pages tell them apart.
    return answer(DIAG_COLS.events, diagPage(many(cast.events, (x, k) => {
      if (x[E('event')] === 'Load:Ready' && x[E('value')] != null) x[E('value')] *= slow;
      x[E('uid')] = x[E('uid')].replace('-8000-', `-8${String(k).padStart(3, '0')}-`);
      return x;
    }), q));
  };
}

const run = (now, slow) => sync({ what: 'posthog', only: 'pearl-tide', games, days: 3, now, env, fetchImpl: dbFetch(pg, DB, posthogAt(now, slow)), pause: 0 });

beforeAll(async () => {
  pg = await makeDb();
  globalThis.fetch = dbFetch(pg, DB, globalThis.fetch);
  games = mockGames(fixtureGames());
  await rpc(pg, 'dashboard_sync_games', { p_games: gameRows(fixtureGames(), ZONE) });
  const keys = await makeVapidKeys();
  env = { ...mockEnv(games), SUPABASE_URL: DB, SUPABASE_SERVICE_ROLE_KEY: LOCAL_KEY, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: 'https://dash.test', PUSH_HOSTS: 'push.test' };
  // A phone that asked for regressions only.
  const e = nodeCrypto.createECDH('prime256v1'); e.generateKeys();
  await rpc(pg, 'dashboard_push_subscribe', { p_endpoint: 'https://push.test/phone', p_p256dh: b64u(e.getPublicKey()), p_auth: b64u(nodeCrypto.randomBytes(16)), p_kinds: ['alerts'] });
  call = pages({ SUPABASE_URL: DB, SUPABASE_SERVICE_ROLE_KEY: LOCAL_KEY, SESSION_SECRET: 'x'.repeat(40), DASHBOARD_USERNAME: 'Owner', DASHBOARD_PASSWORD: await hashPassword('correct horse battery staple', 1000) });
  cookie = (await call('/api/login', { method: 'POST', body: { username: 'owner', password: 'correct horse battery staple' } })).headers.get('set-cookie').split(';')[0];

  const before = await run(THEN, 1);
  expect(before.runs[0]).toMatchObject({ source: 'posthog', status: 'ok' });
  // A window back there is nothing to compare with: no regression, nothing told.
  expect(before.pushed.messages.filter((m) => m.kind === 'alerts')).toEqual([]);
});

// Every key a section's value has, as paths; the keys of a map (by version, by level, by area) are data, not contract.
const MAPS = new Set(['load.launches', 'load.launches.*.by_version', 'load.startup_deaths.by_version', 'graphics.context_lost.by_version', 'graphics.lite', 'graphics.levels[].levels', 'funnel.stuck.areas', 'store.shortage.from']);
function keysOf(v, path, out = new Set()) {
  if (Array.isArray(v)) for (const x of v) keysOf(x, `${path}[]`, out);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { const p = MAPS.has(path) ? `${path}.*` : `${path}.${k}`; out.add(p); keysOf(x, p, out); }
  return out;
}
const sorted = (set) => [...set].sort();

test('sync to database: four sections a day under the names the server reads, each with exactly the fixture\'s keys', async () => {
  const today = await run(NOW, SLOW);
  expect(today.runs[0]).toMatchObject({ source: 'posthog', status: 'ok' });
  const rows = await pg.query(`select section, window_days, day::text as day from game_diagnostics where game_slug = 'pearl-tide' order by day, section`);
  expect(rows.rows.map((r) => `${r.day} ${r.section} ${r.window_days}`)).toEqual([...SECTIONS].sort().map((s) => `${BACK} ${s} 14`).concat([...SECTIONS].sort().map((s) => `${TODAY} ${s} 14`)));

  const snap = await rpc(pg, 'dashboard_diagnostics', { p_slug: 'pearl-tide', p_window: 14 });
  expect(Object.keys(snap.sections).sort()).toEqual(['funnel', 'graphics', 'load', 'store']);
  expect(Object.keys(snap.prev).sort()).toEqual(['funnel', 'graphics', 'load', 'store']);
  for (const s of SECTIONS) expect([snap.sections[s].day, snap.prev[s].day]).toEqual([TODAY, BACK]);

  // The fixture the server's tests are written against, with every map and list filled in.
  const fixture = {
    load: load(TODAY, { versions: { '1.3.13': { first: { n: 1, p90: 1 } } }, deaths: { n: 1, players: 1, by_version: { '1.3.13': 1 } } }),
    graphics: graphics(TODAY, { by_version: { '1.3.13': { play: 1, background: 0, loading: 0 } } }),
    funnel: funnel(TODAY, groups()), store: store(TODAY),
  };
  fixture.store.by_platform = {
    ios: { open: 1, tap: 2, sheet: 2, bought: 1, cancel: 0, pending: 0, error: 1, not_ready: 1 },
    android: { open: 0, tap: 2, sheet: 2, bought: 1, cancel: 0, pending: 0, error: 1, not_ready: 0 },
  };
  for (const s of SECTIONS) {
    const value = snap.sections[s].value;
    expect([s, sorted(keysOf(value, s))]).toEqual([s, sorted(keysOf(fixture[s], s))]);
    expect([s, sorted(keysOf(snap.prev[s].value, s))]).toEqual([s, sorted(keysOf(fixture[s], s))]);
  }
});

test('database to API: every panel is drawn from the sync\'s rows, with the window before beside it', async () => {
  const v = await (await call('/api/game/pearl-tide?range=7d', { headers: { cookie } })).json();
  const d = v.extras.diagnostics;
  expect(d).toMatchObject({ window_days: 14, to: TODAY, prev_to: BACK, truncated: false, players: 12 * COPIES });
  for (const k of ['load', 'gfx', 'funnel', 'store']) expect([k, d[k].empty]).toEqual([k, undefined]);
  // First launches 8 to 40 s, twice as slow today: p90 80 s against 40 s.
  expect(d.load.first).toMatchObject({ n: 10 * COPIES, players: 10 * COPIES, p50: 32, p90: 80, delta: { value: 100, dir: 1, good: false } });
  expect(d.load.repeat).toMatchObject({ n: 12 * COPIES, p90: 50 });
  // Every launch is the denominator, the 900 s outlier the percentiles leave out too: 23 a copy.
  expect(d.load.startup_deaths).toMatchObject({ n: COPIES, launches: 23 * COPIES, rate: COPIES / (23 * COPIES) });
  // Each platform's own devices with 10 launches or more, slowest p90 first.
  expect(d.load.slowest.map((r) => [r.device, r.form, r.p90])).toEqual([['SM-A125U', 'android', 180], ['393x852_3', 'iphone', 80], ['810x1080_2', 'ipad', 60], ['430x932_3', 'iphone', 26], ['390x844_3', 'iphone', 12]]);
  expect(d.load.versions.map((x) => x.version)).toEqual(['1.3.13', '1.3.12']);
  expect(d.gfx).toMatchObject({ front: COPIES, launches: 23 * COPIES, lost: { play: { n: COPIES }, background: { n: COPIES }, loading: { n: 0 } } });
  expect(d.gfx.lite).toEqual([
    { level: '1', players: 2 * COPIES, by_model: 2 * COPIES, after_loss: 0, launches_after: 0, launches_lite: 0, sticky: null },
    { level: '2', players: COPIES, by_model: 0, after_loss: COPIES, launches_after: 2 * COPIES, launches_lite: 2 * COPIES, sticky: 1 },
  ]);
  expect(d.gfx.flagships_low).toEqual([{ device: '430x932_3', platform: 'ios', players: COPIES, at_level_1: COPIES, lite_2: COPIES, auto: 0 }]);
  expect(d.gfx.by_version.map((x) => [x.version, x.play, x.background])).toEqual([['1.3.13', 0, COPIES], ['1.3.12', COPIES, 0]]);
  expect(d.funnel.classes.map((c) => [c.id, c.n])).toEqual([['all', 10 * COPIES], ['iphone', 5 * COPIES], ['ipad', 2 * COPIES], ['android', 3 * COPIES]]);
  expect(d.funnel.keys).toEqual(['01_Loaded', '02_Wardrobe', '03_Gift', '04_Tapped']);
  expect(d.funnel.stuck).toMatchObject({ n: COPIES, areas: [{ area: 'Sea', n: COPIES }] });
  expect(d.store).toMatchObject({ attempts: 4 * COPIES, errors: 2 * COPIES, error_rate: 0.5, unknown_reasons: true, delta_error: { value: 0 } });
  expect(d.store.error_rows.map((r) => [r.sku, r.platform, r.sheet_secs_p50])).toEqual([['pearls.handful', 'ios', 9], ['pearls.pouch', 'android', 4]]);
  expect(d.store.shortage).toMatchObject({ n: 2 * COPIES, short_p50: 40, then_bought: 2 * COPIES, from: [{ key: 'wardrobe', n: COPIES }] });

  const ios = (await (await call('/api/game/pearl-tide?range=7d&platform=ios', { headers: { cookie } })).json()).extras.diagnostics;
  expect(ios.load.first).toMatchObject({ n: 7 * COPIES, p90: 80 });
  expect(ios.funnel.classes.map((c) => c.id)).toEqual(['ios', 'iphone', 'ipad']);
  const android = (await (await call('/api/game/pearl-tide?range=7d&platform=android', { headers: { cookie } })).json()).extras.diagnostics;
  expect(android.store).toMatchObject({ attempts: 2 * COPIES, errors: COPIES, not_ready_n: 0, both_platforms: false });
  expect(ios.store).toMatchObject({ attempts: 2 * COPIES, errors: COPIES, not_ready_n: COPIES, both_platforms: false });
  expect(android.load.first).toMatchObject({ n: 3 * COPIES, p90: 34 });
  expect(android.funnel.classes.map((c) => [c.id, c.label])).toEqual([['android', 'All Android']]);
  expect(android.load.slowest.map((r) => r.device)).toEqual(['SM-A125U']);
  // Quit while loading is over both platforms, its launches too, on a platform's page as on the whole game's.
  expect(android.load.startup_deaths).toMatchObject({ n: COPIES, launches: 23 * COPIES, rate: COPIES / (23 * COPIES) });
  expect(android.load.launches).toBe(7 * COPIES); // the 900 s outlier is a launch too
});

test('the regressions: first-launch load on both platforms, and nothing that lacks its sample', async () => {
  const v = await (await call('/api/game/pearl-tide?range=7d', { headers: { cookie } })).json();
  expect(v.alerts.map((a) => [a.id, a.severity])).toEqual([['android|load_first_p90', 'critical'], ['ios|load_first_p90', 'critical']]);
  expect(v.alerts.map((a) => a.title)).toEqual(['Android first-launch load p90 34.0 s, was 17.0 s', 'iOS first-launch load p90 80.0 s, was 40.0 s']);
  const o = await (await call('/api/overview?range=7d', { headers: { cookie } })).json();
  expect(o.games.map((g) => [g.game.slug, g.alerts.length])).toEqual([['pearl-tide', 2], ['chillwater-lake', 0], ['game-3', 0], ['game-4', 0]]);
});

test('API to Markdown: the digest says the regressions and each panel\'s figures', async () => {
  const v = await (await call('/api/game/pearl-tide?range=7d', { headers: { cookie } })).json();
  const md = digestMd(v, { title: 'Pearl Tide' });
  expect(md).toContain('## Regressions\n\n- **Critical** · Android · Android first-launch load p90 34.0 s, was 17.0 s');
  expect(md).toContain('- **Critical** · iOS · iOS first-launch load p90 80.0 s, was 40.0 s');
  for (const h of ['### Load time', '### Graphics health', '### First 5 minutes', '### Store friction']) expect(md).toContain(h);
  expect(md).toContain('| First | 32 s | 60 s | 80 s | +100% | 100 | 100 |');
  expect(md).toContain('**Errors:** 50% of price taps (20 in 40), no change against the window before');
  expect(md).toContain('| pearls.handful | unknown | iOS | 1.3.13 | 10 | 10 | 9.0 s |');
  expect(diagnosticsMd(v.extras.diagnostics)).not.toContain('No snapshot yet');
});

test('the sync\'s push round tells the phone once, urgently, and keeps what is firing', async () => {
  // The run today told the phone; the round's state is in the fact.
  expect(pushes).toEqual([{ url: 'https://push.test/phone', urgency: 'high', topic: 'alerts-pearl-tide' }]);
  const kept = await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: ALERT_STATE });
  expect(Object.keys(kept.firing).sort()).toEqual(['android|load_first_p90', 'ios|load_first_p90']);
  // An hour on, the same numbers: a new readout, and nothing new to tell.
  const later = await run(NOW + H, SLOW);
  expect(later.runs[0].status).toBe('ok');
  expect(later.pushed.messages.filter((m) => m.kind === 'alerts')).toEqual([]);
  expect(pushes).toHaveLength(1);
  // Back to normal speed: both clear, in one message.
  const fixed = await run(NOW + 2 * H, 1);
  const told = fixed.pushed.messages.filter((m) => m.kind === 'alerts');
  expect(told).toMatchObject([{ game_slug: 'pearl-tide', severity: 'cleared', title: 'Pearl Tide: back to normal', url: '/#/game/pearl-tide?focus=diagnostics' }]);
  expect((await rpc(pg, 'dashboard_fact', { p_slug: 'pearl-tide', p_key: ALERT_STATE })).firing).toEqual({});
});
