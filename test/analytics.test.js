import { expect, test } from 'bun:test';
import { buildGame, buildOverview, dates } from '../server/metrics.js';
import { installSeries, windows } from '../server/windows.js';
import { retentionWindow } from '../server/cohorts.js';
import { reportPart } from '../src/report.js';
import { run as revenuecat } from '../sync/sources/revenuecat.mjs';
import { run as posthog } from '../sync/sources/posthog.mjs';
import { tell } from '../sync/lib/stories.mjs';

const now = Date.parse('2026-12-14T16:00:00Z'),
  today = '2026-12-14';
const raw = (overrides = {}) => ({
  game: {
    slug: 'pearl-tide',
    display_name: 'Pearl Tide',
    status: 'live',
    config: { platforms: { ios: { status: 'live', launched: '2026-11-06' } } },
  },
  platform: 'ios',
  from: '2026-12-08',
  to: today,
  totals: { 'posthog.dau': { sum: 30, n: 7 } },
  series: {},
  ...overrides,
});
const players = (n, b, v, day) => Array.from({ length: n }, (_, i) => ['ios', day, v, i < b ? [1] : []]);

test('the same pooled fraction on Home, Retention, Compare and Markdown, with a scoped starting version', () => {
  const ph = {
    today,
    players: [
      ...players(90, 9, '1.0', '2026-12-06'),
      ...players(10, 5, '1.1', '2026-12-12'),
      ...players(50, 40, '1.2', '2026-12-13'),
    ],
  };
  const input = raw({ facts: { 'posthog.cohorts': { value: ph } } });
  for (const [version, n, b] of [
    ['', 100, 14],
    ['1.1', 10, 5],
  ]) {
    const v = buildGame(input, { now, range: '7d', version }),
      point = v.extras.retention.points[0];
    expect(point).toMatchObject({ n, back: b, rate: b / n, starts: '2026-12-06', ends: '2026-12-12', comparable: false });
    expect(v.kpis.find((k) => k.id === 'retention').value).toBe(b / n);
    expect(v.extras.benchmarks.rows.find((k) => k.id === 'd1')).toMatchObject({ value: b / n, short: null });
    expect(reportPart(v, 'ret', false).body).toContain('| 1 | 2026-12-06 | 2026-12-12 | ' + b + ' | ' + n + ' |');
  }
});

test('first week includes each mature player once and stops at day seven, including across Central midnight', () => {
  const ph = {
    today,
    players: [
      ['ios', '2026-12-06', '1', [1, 2, 7]],
      ['ios', '2026-12-05', '1', [8]],
      ['ios', '2026-12-07', '1', [1]],
    ],
  };
  const r = retentionWindow(ph, 'all', 7);
  expect(r.firstWeek).toMatchObject({ n: 2, back: 1, histogram: [1, 0, 0, 1, 0, 0, 0, 0] });
  expect(r.through).toBe('2026-12-13');
  expect(r.points[6]).toMatchObject({ n: 2, back: 1 });
  const later = buildGame(raw({ facts: { 'posthog.cohorts': { value: ph } } }), {
    range: '7d',
    now: Date.parse('2026-12-15T06:45:00Z'),
  });
  expect(later.extras.retention.through).toBe(r.through);
});

test('missing dates do not dilute revenue, playtime or downloads per impression, and zeroes are observed', () => {
  const two = (a, b) => [
      ['2026-12-12', a],
      ['2026-12-13', b],
    ],
    one = (v) => two(v, 0).slice(0, 1);
  const w = windows(
    raw({
      series: {
        'posthog.dau': two(100, 100),
        'posthog.play_secs': one(60000),
        'revenuecat.revenue': one(20),
        'apple.an_downloads': two(10, 10),
        'apple.an_redownloads': two(0, 0),
        'apple.impressions_unique': one(100),
        'posthog.new_users': one(0),
      },
    }),
    2,
  );
  expect(w.current.stats.playtime).toMatchObject({ value: 600, days: 1, comparable: false });
  expect(w.current.stats.arpdau.value).toBe(0.2);
  expect(w.current.stats.store_conversion.value).toBe(0.1);
  expect(w.current.rows.map((x) => x.back)).toEqual([100, null]);
});

test('both periods use the same activity source and session time distinguishes daily weighting', () => {
  const period = (a, b, l, r) => ({
    'posthog.dau': [
      [a, 10],
      [b, 90],
    ],
    'revenuecat.active_customers': [
      [a, l],
      [b, r],
    ],
    'posthog.play_secs': [
      [a, 6000],
      [b, 5400],
    ],
  });
  const w = windows(
    raw({
      series: period('2026-12-12', '2026-12-13', 20, 90),
      previous: { series: period('2026-12-10', '2026-12-11', 10, 120) },
    }),
    2,
  );
  expect(w.current.stats.a).toMatchObject({ value: 50, comparable: true });
  expect(w.previous.stats.a.value).toBe(50);
  expect(w.current.stats.playtime).toMatchObject({ value: 114, dailyMean: 330 });
});

test('portfolio activity sums on shared dates, omitting unknown live days and counting no prelaunch players', () => {
  const game = (launch, value) =>
    raw({
      game: {
        slug: launch,
        display_name: launch,
        status: 'live',
        config: { platforms: { ios: { status: 'live', launched: launch } } },
      },
      series: { 'posthog.dau': dates(launch, today).map((d) => [d, value]) },
    });
  const games = [game('2026-12-08', 10), game('2026-12-11', 20)];
  const overview = () => buildOverview({ games, from: '2026-12-08', to: today }, { range: '7d', now }).totals[2];
  expect(overview().value).toBe(20);
  games[1].series['posthog.dau'].shift();
  expect(overview().value).toBe(18);
});

test('stores fill their own unposted tail and suppress gaps when platform estimates are missing', () => {
  const series = (p, k, v, rc) => raw({ platform: p, series: { [k]: v, 'revenuecat.new_customers': rc } });
  const stores = [
    series('ios', 'apple.downloads', [[today, 4]], []),
    series('android', 'google.installs', [['2026-12-13', 1]], [[today, 2]]),
  ];
  const read = () => installSeries(raw({ platform: 'all', stores }))(today);
  expect(read()).toMatchObject({ total: 6, official: 4, estimate: 2 });
  stores[1].series['revenuecat.new_customers'] = [];
  expect(read().total).toBeNull();
});

test('one short launch day cannot produce a revenue projection', () => {
  const v = buildGame(
    raw({
      game: { ...raw().game, config: { platforms: { ios: { status: 'live', launched: '2026-12-13' } } } },
      totals: { 'revenuecat.revenue': { sum: 10 } },
      series: { 'revenuecat.revenue': dates('2026-12-08', today).map((d) => [d, d === '2026-12-13' ? 10 : 0]) },
    }),
    { now, range: '7d' },
  );
  expect(v.extras.projected).toBeNull();
});

test('checkpointed histories retain a dormant payer, and a refund removes the purchase and zeros the product', async () => {
  const history = {},
    day = 86400000;
  let refund = false;
  const run = async (offset, batchSize) => {
    const result = await revenuecat({
      now: now + offset * day,
      today: new Date(now + offset * day).toISOString().slice(0, 10),
      pause: 0,
      cache: new Map(),
      batchSize,
      days: 3,
      game: { slug: 'g', env_prefix: 'G', platforms: { ios: { status: 'live' } } },
      platforms: ['ios'],
      env: { G_REVENUECAT_API_KEY: 'k', G_REVENUECAT_PROJECT_ID: 'p' },
      fact: async (k) => history[k],
      fetchImpl: async (url) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/customers'))
          return Response.json({
            items: ['dormant', 'recent'].map((id) => ({
              id,
              first_seen_at: now - 100 * day,
              last_seen_at: id === 'recent' ? now : now - 95 * day,
              last_seen_platform: 'ios',
            })),
          });
        if (path.endsWith('/dormant/purchases'))
          return Response.json({
            items: [
              {
                id: 'sale',
                store: 'app_store',
                environment: 'production',
                product_id: 'coins',
                purchased_at: now - 95 * day,
                status: refund ? 'refunded' : 'owned',
                revenue_in_usd: { gross: 5 },
              },
            ],
          });
        return Response.json({ items: [] });
      },
    });
    for (const f of result.facts) history[f.key] = f.value;
    return result;
  };
  expect((await run(0, 1)).status).toBe('error');
  expect(history['revenuecat.live']).toBeUndefined();
  expect((await run(0, 1)).status).toBe('ok');
  expect(history['revenuecat.live'].all.unique_payers).toBe(1);
  expect(JSON.stringify(history)).not.toContain('dormant');
  refund = true;
  const corrected = await run(2, 10);
  expect(history['revenuecat.live'].all.unique_payers).toBe(0);
  expect(
    corrected.daily.find(
      (r) => r.metric_key === 'revenue_by_product:coins' && r.date === new Date(now - 95 * day).toISOString().slice(0, 10),
    ).metric_value,
  ).toBe(0);
});

test('player records are opt-in at serialization and exclude raw distinct ids', () => {
  const story = tell(
    {
      id: 'sensitive-raw-id',
      first: now - 5000,
      last: now,
      platform: 'ios',
      events: [
        { event: 'Area:Sea', sum: 42, n: 2 },
        { event: 'App:Error', n: 1 },
      ],
    },
    now - 86400000,
  );
  const v = buildGame(raw({ facts: { 'posthog.stories': { value: { players: [story] } } } }), { range: '7d', now });
  expect(reportPart(v, null, false).body).not.toContain('Area:Sea');
  const report = reportPart(v, 'people', true);
  expect(report.events).toBe(3);
  expect(report.body).toContain('Area:Sea');
  expect(report.body).not.toContain('sensitive-raw-id');
});

test('cohorts page by id and the same exclusions constrain activity queries', async () => {
  let pages = 0,
    filtered = false;
  const result = await posthog({
    now,
    today,
    platforms: ['ios'],
    game: { slug: 'g', env_prefix: 'G' },
    days: 3,
    env: { G_POSTHOG_PROJECT_ID: 'p', G_POSTHOG_PERSONAL_API_KEY: 'k', G_POSTHOG_EXCLUDE: 'a0' },
    fetchImpl: async (url, opt) => {
      const q = JSON.parse(opt.body).query.query;
      if (q.includes(' as d0,')) {
        pages++;
        if (pages === 2) expect(q).toContain("where distinct_id > 'a4999'");
        return Response.json({
          columns: ['id', 'f', 'plat', 'd0', 'days', 'v'],
          results: Array.from({ length: pages === 1 ? 5000 : 1 }, (_, i) => [
            'a' + (pages === 1 ? i : 5000),
            1,
            'ios',
            today,
            [today],
            '1',
          ]),
        });
      }
      if (q.includes('as load_secs')) filtered = q.includes("not in ('a0')");
      return Response.json({ columns: [], results: [] });
    },
  });
  expect(pages).toBe(2);
  expect(filtered).toBe(true);
  expect(result.facts.find((f) => f.key === 'posthog.cohorts').value.players).toHaveLength(5000);
});
