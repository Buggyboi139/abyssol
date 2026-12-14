import { test, expect } from 'bun:test';
import { dayIn, dayStart, nextMidnight, REPORT_ZONE } from '../server/zone.js';
import { buildGame, rangeDates } from '../server/metrics.js';
import { loadGames, loadZone, gameRows } from '../sync/lib/config.mjs';
import { run as community } from '../sync/sources/supabase_game.mjs';
import { makeDb, rpc } from '../scripts/localdb.mjs';
import { time, dateOf } from '../src/format.js';
import cron from '../worker/sync-cron.js';

test('calendar, server ranges, source rows and UI change at the same Central midnight', () => {
  expect(REPORT_ZONE).toBe('America/Chicago');
  expect(loadZone()).toBe(REPORT_ZONE);
  expect(gameRows(loadGames()).every(x => x.config.timezone === REPORT_ZONE)).toBe(true);
  for (const iso of ['2026-01-01T06:00:00Z', '2026-03-09T05:00:00Z', '2026-07-03T05:00:00Z',
    '2026-11-02T06:00:00Z', '2026-12-15T06:00:00Z']) {
    const t = Date.parse(iso), d = iso.slice(0, 10);
    expect(dayStart(d)).toBe(t);
    expect(nextMidnight(t - 1)).toBe(t);
    expect(dayIn(t - 1)).not.toBe(d);
    expect(dayIn(t)).toBe(d);
    for (const range of ['7d','30d','90d']) {
      expect(rangeDates(range, t - 1).to).toBe(dayIn(t - 1));
      expect(rangeDates(range, t).to).toBe(d);
    }
    expect(time(t)).toMatch(/^12:00\sAM$/);
    expect(dateOf(t - 1)).not.toBe(dateOf(t));
  }
  for (const [d, len] of [['2026-03-08', 23], ['2026-11-01', 25]]) {
    const start = dayStart(d);
    expect(nextMidnight(start) - start).toBe(len * 3600000);
  }
});

test('both community lookbacks include seven Central dates even across a 23-hour day', async () => {
  for (const game of loadGames().slice(0, 2)) {
    const params = [];
    const result = await community({ game, today: '2026-03-10', now: dayStart('2026-03-10'), env: {},
      platforms: ['ios'], queryGameDb: async (url, queries, g, start) => {
        params.push(start);
        expect(queries.community_active_players_7d).toContain('>= $1::timestamptz');
        return { community_active_players_7d: 1 };
      } });
    expect(result.daily[0].date).toBe('2026-03-10');
    expect(params).toEqual(['2026-03-04T06:00:00.000Z']);
  }
});

test('one midnight quick pull in winter, summer and each DST transition, based on the scheduled instant', async () => {
  const saved = globalThis.fetch, fired = [];
  globalThis.fetch = async (url, opts) => {
    fired.push(JSON.parse(opts.body).inputs.what);
    return new Response(null, { status: 204 });
  };
  try {
    for (const [day, hour] of [['03-08',6], ['03-09',5], ['07-04',5], ['11-01',5], ['11-02',6], ['12-31',6]]) {
      for (const h of [5,6]) {
        const before = fired.length;
        await cron.scheduled({ cron:'0 5,6 * * *', scheduledTime: Date.parse('2026-' + day + 'T0' + h + ':00:00Z') },
          { GITHUB_TOKEN:'demo', GITHUB_REPO:'test/example' });
        expect(fired.slice(before)).toEqual(h === hour ? ['quick'] : []);
      }
    }
  } finally { globalThis.fetch = saved; }
});

test('the first page after midnight leaves stale counters pending and accepts only fresh sources', () => {
  const now = dayStart('2026-12-15');
  const raw = { game:{ slug:'test', status:'live', config:{ platforms:{ios:{status:'live'}} } },
    platform:'ios', ...rangeDates('7d', now), totals:{}, series:{}, facts:{} };
  const view = () => buildGame(raw, { now, range:'7d' });
  const previous = { zone:REPORT_ZONE, as_of:new Date(now - 1).toISOString(), today:'2026-12-14' };
  raw.facts['posthog.players'] = { value: { ...previous, ranges:{ '7d':{ ios:72 } } } };
  raw.facts['posthog.sessions'] = { value: { ...previous, ranges:{ '7d':{ ios:{sessions:42} } } } };
  raw.facts['revenuecat.live'] = { value: { ...previous, ios:{ today:{date:'2026-12-14',active:7}, payers_by_range:{'7d':5} } } };
  expect(view().today).toBeNull();
  expect(view().extras.unique).toBeNull();
  expect(view().extras.sessions).toBeNull();
  expect(view().extras.conversion.payers).toBeNull();
  expect(view().extras.analysis.current.to).toBe('2026-12-14');
  const value = { zone:REPORT_ZONE, as_of:new Date(now).toISOString(), ios:{ players:20,
    today:{date:raw.to, new:0, active:0, returning:0}, last24h:{active:12} } };
  raw.facts['posthog.live'] = { value };
  expect(view().today).toMatchObject({ day_started:'2026-12-15T06:00:00.000Z', now:{active:0}, last24h:{active:12} });
  value.zone = 'America/Los_Angeles';
  expect(view().today).toBeNull();
});

test('Supabase defaults and webhook buckets use Central time before the first sync', async () => {
  const pg = await makeDb();
  try {
    const { rows } = await pg.query(`select config->>'timezone' as zone,
      pg_get_function_arguments('public.dashboard_push_changes(text)'::regprocedure) as args from games`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.zone).toBe(REPORT_ZONE);
      expect(r.args).toContain(REPORT_ZONE);
    }
    for (const d of ['2026-07-10','2026-12-15']) {
      const t = dayStart(d);
      for (const at of [t-1,t]) await rpc(pg,'dashboard_record_sale',{ p_event_id:'test-' + at, p_game:'pearl-tide',
        p_platform:'ios', p_at:new Date(at).toISOString(), p_metrics:{webhook_sales:1} });
    }
    const q = await pg.query("select date::text d from metrics_daily where platform='ios' and metric_key='webhook_sales' order by date");
    expect(q.rows.map(r=>r.d)).toEqual(['2026-07-09','2026-07-10','2026-12-14','2026-12-15']);
  } finally { await pg.close(); }
});

test('a backfill shifts sparse PostHog events once and keeps the stores separate', async () => {
  const { run } = await import('../sync/sources/posthog.mjs');
  const queries = [];
  const result = await run({
    game: loadGames()[0], env: { PEARL_TIDE_POSTHOG_PROJECT_ID:'demo', POSTHOG_PERSONAL_API_KEY:'demo' },
    days: 2, platforms:['ios','android'], today:'2026-12-15', now:dayStart('2026-12-15') + 1000,
    fetchImpl: async (_, options) => {
      const sql = JSON.parse(options.body).query.query;
      queries.push(sql);
      if (sql.includes('as platform, event, count() as n, uniq(distinct_id) as users')) {
        return Response.json({ columns:['day','platform','event','n','users'],
          results:[['2026-12-15','android','Store:Error:Demo',1,1]] });
      }
      return Response.json({ columns:[], results:[] });
    },
  });
  expect(queries.some(q => q.includes("toTimeZone(timestamp, 'America/Chicago')"))).toBe(true);
  expect(queries.some(q => q.includes("2026-12-15 06:00:00"))).toBe(true);
  const values = result.daily.filter(r => r.metric_key === 'store_error:Demo');
  expect(values.filter(r => r.platform === 'android').sort((a,b) => a.date.localeCompare(b.date)).map(r=>r.metric_value)).toEqual([0,0,1]);
  expect(values.some(r => r.platform === 'ios')).toBe(false);
});
