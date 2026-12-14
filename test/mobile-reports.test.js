import { test, expect } from 'bun:test';
import { dashboardRoute } from '../src/routes.js';
import { summarizeEvents } from '../sync/lib/playtime.mjs';
import { tell } from '../sync/lib/stories.mjs';
import { activeWindows } from '../sync/lib/active.mjs';
import { verdict } from '../sync/lib/players.mjs';
import { loadGames } from '../sync/lib/config.mjs';
import { reportPart } from '../src/report.js';
import { run } from '../sync/sources/posthog.mjs';

const since = Date.parse('2026-12-08T08:00:00Z');
const now = Date.parse('2026-12-14T17:00:00Z');
const at = (offset, event, amount, sid = 'private-session') => ({ ts: since + offset * 1000, event, amount, sid });
const period = { now, today: '2026-12-14', zone: 'America/Los_Angeles', platforms: ['ios', 'android'] };

test('old push links, checkout and the portfolio resolve to mobile pages', () => {
  const url = '#/game/chillwater-lake?platform=android&range=30d&focus=';
  expect(dashboardRoute(url + 'diagnostics')).toEqual({ slug: 'chillwater-lake', days: 30, platform: 'android', page: 'diagnostics' });
  for (const key of ['store', 'checkout']) expect(dashboardRoute(url + key).page).toBe('checkout');
  expect(dashboardRoute('#/overview?range=90d')).toMatchObject({ days: 90, page: 'portfolio' });
  expect(dashboardRoute(url + 'constructor').page).toBe('home');
});

test('a single area with no transition uses the time from ready to leave, excluding startup and overlapping screens', () => {
  const log = [at(0, 'Device:Screen:001'), at(12, 'Load:Ready', 12), at(12, 'FTUE:Start:Sea'),
    at(75, 'Screen:Map', 55), at(420, 'Session:Leave:Sea', 415)];
  for (let i = 0; i < 25; i++) log.push(at(18 + i, 'Quest:Offer:one'));
  const result = tell({ id: 'player', first: since, last: since + 420000, ...summarizeEvents(log.reverse(), since) }, since);
  expect(result.events.reduce((n, x) => n + x[1], 0)).toBe(30);
  expect(result.played_secs).toBe(408);
  expect(result.estimated_secs).toBe(408);
  expect(result.facts.areas).toEqual([{ name: 'Sea', secs: 408, estimated_secs: 408 }]);
  expect(JSON.stringify(result)).not.toContain('private-session');
});

test('completed area timers, the final area and separate launches add once, even after a long background gap', () => {
  const rows = [at(5,'Load:Ready'), at(65,'Area:Sea',60), at(95,'Session:Leave:House',90),
    at(7300,'Load:Ready'), at(7310,'Session:Leave:Sea',10)];
  expect(summarizeEvents(rows, since).areas).toEqual([
    { name:'Sea', secs:70, estimated_secs:10 }, { name:'House', secs:30, estimated_secs:30 },
  ]);
});

test('Lake records the completed area just after leave, and the two events never double the time', () => {
  const r = summarizeEvents([at(0, 'Load:Ready'), at(15,'Session:Leave:Shore',15), at(15.01,'Area:Shore',15)], since);
  expect(r.areas).toEqual([{ name:'Shore', secs:15, estimated_secs:0 }]);
});

test('event counts alone imply no time or location, and gaps and changed session IDs are excluded', () => {
  expect(summarizeEvents([at(10, 'Load:Ready'), at(10, 'Quest:Accept')], since).areas).toEqual([]);
  const rows = [at(10,'Load:Ready'), at(50,'Quest:Accept'), at(2100,'Quest:Done'),
    at(2200,'Quest:Done',0,'new-session'), at(2210,'Shop:Open',0,'new-session')];
  expect(summarizeEvents(rows, since).areas).toEqual([{ name:'Unassigned', secs:50, estimated_secs:50 }]);
});

test('active windows use inclusive Pacific days, count returning users with no start and de-duplicate stores', () => {
  const rows = [
    { reason:'player', started:true, last_android:since, last_ios:now },
    { reason:'player', started:false, last_android:since + 100 },
    { reason:'player', started:true, last_android:since - 1 },
    { reason:'unlisted', version:'9.9.9', platform:'android', last_android:now },
    { reason:'listed', last_ios:now }, { reason:'emulator', last_android:now },
  ];
  const o = activeWindows(rows, period);
  expect(o.ranges['7d']).toEqual({ all:2, android:2, ios:1 });
  expect(o.ranges['28d']).toEqual({ all:3, android:3, ios:1 });
  expect(o.coverage['7d'].android).toMatchObject({ observed:4, excluded:2, pending:1, versions:['android 9.9.9'], without_start:1 });
});

test('the Android 1.3.13 cutoff separates pre-release devices from real players', () => {
  const onSale = loadGames()[0].posthog.cohorts.on_sale;
  const check = stamp => verdict({ id:'p', platform:'android', t0:Date.parse(stamp), version:'1.3.13' }, { onSale });
  expect(check('2026-12-06T01:59:59Z')).toBe('review');
  expect(check('2026-12-06T02:00:00Z')).toBe('player');
  expect(check('2026-12-06T02:20:00Z')).toBe('player');
});

test('no day zero keeps a returning player in activity only, known testers stay excluded, cross-check mismatches surface', async () => {
  const group = ['returning', 'owner', 'emulated', 'review'];
  const perform = n => run({
    ...period, days:7, game: loadGames()[0],
    env: { PEARL_TIDE_POSTHOG_PROJECT_ID:'demo', POSTHOG_PERSONAL_API_KEY:'demo', PEARL_TIDE_POSTHOG_EXCLUDE:'owner' },
    fetchImpl: async (_, opts) => {
      const q = JSON.parse(opts.body).query.query;
      if (q.includes(' as d0,')) return Response.json({
        columns:['id','f','recent_plat','recent_v','recent_ua','last_android','seen_version','seen_from'],
        results:group.map(id => [id, 0, 'android', '1.3.13', id==='emulated'?'sdk_gphone':'device', now - 100,
          id==='review' ? '1.3.13' : '1.3.12', '2026-12-04T22:00:00Z']),
      });
      if (q.startsWith('/* active check */')) {
        expect(q).toContain("not in ('owner', 'emulated', 'review')");
        return Response.json({ columns:['p','n_7d','n_30d','n_90d'], results:[['android',n,1,1],['all',1,1,1]] });
      }
      return Response.json({ columns:[], results:[] });
    },
  });
  const ok = await perform(1);
  expect(ok.status).toBe('ok');
  const coverage = ok.facts.find(x => x.key === 'posthog.players').value.coverage;
  for (const range of ['7d', '30d', '90d']) {
    expect(coverage[range].android).toMatchObject({ verified:true, without_start:1, reasons:{ review:1, listed:1, emulator:1 } });
    expect(coverage[range].all.verified).toBe(true);
  }
  expect(ok.facts.find(x => x.key === 'posthog.cohorts').value.players).toEqual([]);
  expect((await perform(2)).status).toBe('error');
});

test('each report export includes its snapshot dates and scope without unrelated player details', () => {
  const view = { game:{ name:'Demo' }, platform:'ios', days:7, clock:{zone:'Pacific'}, extras:{
    analysis:{current:{},previous:{}}, diagnostics:{window_days:14, store:{sku:'coins'}, gfx:{flagship:true},
      load:{launches:5}, funnel:{stuck:3}}, stories:{players:[{tag:'private'}]},
  }};
  for (const [page, value] of Object.entries({checkout:'coins',graphics:'flagship',loads:'launches',breakdown:'stuck',diagnostics:'coins'})) {
    const md = reportPart(view, page, true).body;
    expect(md).toContain('window_days');
    expect(md).toContain(value);
    expect(md).not.toContain('private');
    if (page === 'checkout') expect(md).not.toContain('flagship');
  }
});
