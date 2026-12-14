// A stand-in for every outside API, for `--mock` and the tests: it answers the
// requests the sync sources make with made-up numbers in each API's real
// response shape, the same numbers for the same day every run. No network.
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { addDays, dateRange } from '../lib/util.mjs';
import { loadZone } from '../lib/config.mjs';
import { dayIn, dayStart } from '../../server/zone.js';

const ZONE = loadZone(), DAYMS = 86400000, MOCK_DAYS = 140;

// A number from 0 to 1 that depends only on the text given.
const rnd = (s) => crypto.createHash('md5').update(String(s)).digest().readUInt32BE(0) / 2 ** 32;
const int = (s, lo, hi) => Math.floor(lo + rnd(s) * (hi - lo + 1));
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const PRODUCTS = [['pearls.handful', 0.99], ['pearls.pouch', 4.99], ['pack.nixie', 4.99], ['early.hallowstide', 2.99], ['pearls.chest', 9.99]];
const day0 = (d) => Math.floor(Date.parse(d) / 1000);

/** What a platform's day looks like; every mock API draws from this so the sources agree with each other. */
export function mockDay(game, platform, date) {
  const k = platform === 'ios' ? 1 : 0.3, s = `${game}|${platform}|${date}`;
  const newUsers = Math.round(int(s + 'n', 10, 26) * k), dau = Math.round(int(s + 'd', 42, 84) * k) + newUsers;
  const sales = PRODUCTS.map(([id, price], i) => ({ id, price, n: rnd(s + id) < (0.5 - i * 0.09) * k ? int(s + id + 'q', 1, 2) : 0 })).filter((p) => p.n);
  const revenue = sales.reduce((a, p) => a + p.n * p.price, 0);
  return { newUsers, dau, sales, revenue, transactions: sales.reduce((a, p) => a + p.n, 0), sessions: Math.round(dau * 1.8), payers: Math.min(newUsers, sales.length ? 1 : 0) };
}

/**
 * The games as configured, but launched long enough ago that the made-up history is not all from before launch, and
 * with on-sale times the mock's own players satisfy (1.3.9 and 1.3.13, long on sale), so the mock's cohorts and
 * diagnostics don't move with the real release times in config/games.json.
 */
export const MOCK_ON_SALE = { '1.3.9': '2020-01-01T00:00:00Z', '1.3.13': '2020-01-01T00:00:00Z' };
export function mockGames(games, now = Date.now()) {
  const launched = addDays(dayIn(now, ZONE), -MOCK_DAYS);
  return games.map((g) => ({
    ...g,
    platforms: Object.fromEntries(Object.entries(g.platforms || {}).map(([p, v]) => [p, { ...v, launched }])),
    ...(g.posthog ? { posthog: { ...g.posthog, cohorts: { ...g.posthog.cohorts, on_sale: { ios: { ...MOCK_ON_SALE }, android: { ...MOCK_ON_SALE } } } } } : {}),
  }));
}

// `now` is fixed for the instance, so the diagnostics' cast (one player is hours old) is the same rows on every page.
export function mockFetch({ today = dayIn(Date.now(), ZONE), now = Date.now() } = {}) {
  const calls = [];
  const handler = async (url, opts = {}) => {
    const u = new URL(url); calls.push(`${opts.method || 'GET'} ${u.host}${u.pathname}`);
    const body = typeof opts.body === 'string' ? opts.body : '';
    if (u.host === 'api.revenuecat.com') return revenuecat(u, opts);
    if (u.host === 'itunes.apple.com') return itunes(u, today);
    if (u.host.endsWith('posthog.com')) return posthog(u, JSON.parse(body), today, now);
    if (u.host === 'api.appstoreconnect.apple.com' || u.host === 'mock-apple-files.test') return apple(u, today);
    if (u.host === 'api.frankfurter.dev') return json({ base: 'USD', rates: { EUR: 0.9, GBP: 0.8, CAD: 1.4 } });
    if (u.host === 'oauth2.googleapis.com') return json({ access_token: 'mock-token', expires_in: 3600 });
    if (u.host.endsWith('googleapis.com')) return google(u, body ? JSON.parse(body) : null, today);
    return json({ error: 'the mock has no answer for ' + u.host }, 501);
  };
  handler.calls = calls;
  return handler;
}

// ---- RevenueCat ----
function revenuecat(u, opts) {
  const game = (opts.headers?.authorization || '').replace(/^Bearer mock-/, '') || 'game';
  if (u.pathname === '/v2/projects') return json({ items: [{ id: 'projmock', name: game }] });
  const name = u.pathname.split('/').pop(), q = u.searchParams;
  if (name === 'customers') {
    const all = mockCustomers(game), at = +q.get('starting_after') || 0, size = +q.get('limit') || 20;
    return json({ items: all.slice(at, at + size), next_page: at + size < all.length ? `${u.pathname}?limit=${size}&starting_after=${at + size}` : null });
  }
  if (name === 'purchases') return json({ items: mockPurchases(decodeURIComponent(u.pathname.split('/').at(-2))), next_page: null });
  if (name === 'products') return json({ items: PRODUCTS.map(([id]) => ({ id: `prod_${id}`, store_identifier: id, type: 'consumable' })), next_page: null });
  const dates = dateRange(q.get('start_date'), q.get('end_date')), segment = q.get('segment');
  const lastDay = dates[dates.length - 1];
  const cell = (d, measure, seg, value) => ({ cohort: day0(d), incomplete: d === lastDay, measure, ...(seg === null ? {} : { segment: seg }), value: Math.round(value * 100) / 100 });
  const plats = [['ios', 'App Store', 'iOS'], ['android', 'Play Store', 'Android']];
  if (name === 'revenue') {
    const proceeds = /proceeds/.test(q.get('selectors') || '');
    const measures = [{ display_name: proceeds ? 'Proceeds' : 'Revenue' }, { display_name: 'Transactions' }];
    if (!segment) {
      // A sale counted on a reporting-zone day falls on that UTC day or the next.
      const values = [];
      for (const d of dates) { const n = ['ios', 'android'].reduce((a, p) => a + mockDay(game, p, d).transactions + mockDay(game, p, addDays(d, -1)).transactions, 0); values.push(cell(d, 0, null, n * 2.5), cell(d, 1, null, n)); }
      return json({ measures, values });
    }
    if (segment === 'store') {
      const values = [];
      for (const d of dates) plats.forEach(([p], i) => { const m = mockDay(game, p, d); values.push(cell(d, 0, i + 1, m.revenue * (proceeds ? 0.7 : 1)), cell(d, 1, i + 1, m.transactions)); });
      return json({ measures, segments: [{ display_name: 'Total', is_total: true }, ...plats.map(([, s]) => ({ display_name: s, is_total: false }))], values });
    }
    if (segment === 'product_id') {
      const store = JSON.parse(q.get('filters') || '[]')[0]?.values?.[0], p = store === 'play_store' ? 'android' : 'ios', values = [];
      for (const d of dates) for (const s of mockDay(game, p, d).sales) { const i = PRODUCTS.findIndex(([id]) => id === s.id) + 1; values.push(cell(d, 0, i, s.n * s.price), cell(d, 1, i, s.n)); }
      return json({ measures, segments: [{ display_name: 'Total', is_total: true }, ...PRODUCTS.map(([id]) => ({ display_name: id, is_total: false }))], values });
    }
  }
  if (name === 'customers_new' || name === 'customers_active') {
    if (segment !== 'platform') return json({ type: 'parameter_error', message: 'Invalid segment' }, 400);
    const values = [];
    for (const d of dates) plats.forEach(([p], i) => { const m = mockDay(game, p, d); values.push(cell(d, 0, i + 1, name === 'customers_new' ? m.newUsers : m.dau)); });
    return json({ measures: [{ display_name: name === 'customers_new' ? 'New Customers' : 'Active Customers' }], segments: [{ display_name: 'Total', is_total: true }, ...plats.map(([, , s]) => ({ display_name: s, is_total: false }))], values });
  }
  if (name === 'conversion_to_paying') {
    if (segment === 'platform') return json({ type: 'parameter_error', message: 'Invalid segment: platform' }, 400);
    const values = [];
    for (const d of dates) plats.forEach(([p], i) => { const m = mockDay(game, p, d); values.push(cell(d, 0, i + 1, m.newUsers), cell(d, 1, i + 1, m.payers), cell(d, 2, i + 1, m.newUsers ? m.payers / m.newUsers : 0)); });
    return json({ measures: [{ display_name: 'New Customers' }, { display_name: 'Paying Customers (7 days)' }, { display_name: 'Conversion Rate (7 days)' }], segments: [{ display_name: 'Total', is_total: true }, ...plats.map(([, , s]) => ({ display_name: s, is_total: false }))], values });
  }
  return json({ type: 'resource_missing' }, 404);
}

// Everyone RevenueCat has seen: mockDay's new players as customers, some of whom came back, and two testers.
const customerCache = new Map();
function mockCustomers(game, now = Date.now()) {
  const stamp = `${game}|${Math.floor(now / 60000)}`;
  if (customerCache.has(stamp)) return customerCache.get(stamp);
  const today = dayIn(now, ZONE), out = [];
  for (const [p, name] of [['ios', 'iOS'], ['android', 'android']]) for (const d of dateRange(addDays(today, -MOCK_DAYS), today)) {
    const t0 = dayStart(d, ZONE), n = mockDay(game, p, d).newUsers;
    for (let i = 0; i < n; i++) {
      const id = `c|${game}|${p}|${d}|${i}`, first = t0 + Math.floor(rnd(id) * (DAYMS - 120000));
      if (first > now) continue;
      const back = rnd(id + 'b') < 0.34 ? int(id + 'k', 1, 12) : 0;
      out.push({ object: 'customer', id, first_seen_at: first, last_seen_at: Math.min(now, first + back * DAYMS + Math.floor(rnd(id + 'l') * 3600000)), last_seen_platform: name, last_seen_app_version: rnd(id + 'v') < 0.8 ? '1.3.7' : '1.3.6', last_seen_country: rnd(id + 'c') < 0.7 ? 'US' : rnd(id + 'c') < 0.85 ? 'CA' : 'GB' });
    }
  }
  // Two the sync must leave out: one on a build newer than the one on sale, one with a sandbox purchase.
  out.push({ object: 'customer', id: `c|${game}|ios|tester|build`, first_seen_at: now - 3 * 3600000, last_seen_at: now - 3600000, last_seen_platform: 'iOS', last_seen_app_version: '9.9.9', last_seen_country: 'US' });
  out.push({ object: 'customer', id: `c|${game}|ios|tester|sandbox`, first_seen_at: now - 5 * 3600000, last_seen_at: now - 2 * 3600000, last_seen_platform: 'iOS', last_seen_app_version: '1.3.7', last_seen_country: 'US' });
  out.sort((a, b) => b.first_seen_at - a.first_seen_at);
  customerCache.clear(); customerCache.set(stamp, out);
  return out;
}
// A day's sales belong to that day's new customers, bought a minute and a half after they arrived.
function mockPurchases(id, now = Date.now()) {
  const [, game, p, d, i] = id.split('|');
  const buy = (n, product, price, at, environment = 'production') => ({ object: 'purchase', id: `pur|${id}|${n}`, environment, store: p === 'ios' ? 'app_store' : 'play_store', product_id: `prod_${product}`, purchased_at: Math.min(now, at), quantity: 1, status: 'owned', revenue_in_usd: { currency: 'USD', gross: price, commission: price * 0.3, tax: 0, proceeds: price * 0.7 } });
  if (d === 'tester') return i === 'sandbox' ? [buy(0, 'pearls.handful', 0.99, now - 2 * 3600000, 'sandbox')] : [];
  const m = mockDay(game, p, d), first = dayStart(d, ZONE) + Math.floor(rnd(id) * (DAYMS - 120000)), out = [];
  let k = 0;
  for (const s of m.sales) for (let n = 0; n < s.n; n++, k++) if (m.newUsers && k % m.newUsers === +i) out.push(buy(k, s.id, s.price, first + 90000));
  return out;
}

// ---- The App Store as a shopper sees it ----
function itunes(u, today) {
  const q = u.searchParams, id = q.get('id');
  if (u.pathname === '/lookup') {
    const cc = q.get('country') || 'us', n = { us: 11, ca: 3, gb: 2 }[cc] || 0;
    return json({ resultCount: 1, results: [{ trackId: +id, version: '1.3.7', averageUserRating: n ? 4 + rnd(id + cc) * 0.9 : 0, userRatingCount: n, currentVersionReleaseDate: `${addDays(today, -2)}T17:00:00Z`, releaseDate: `${addDays(today, -MOCK_DAYS)}T08:00:00Z` }] });
  }
  if (u.pathname === '/search') {
    const term = q.get('term') || '', at = int(term + today, 0, 11), results = Array.from({ length: 30 }, (_, i) => ({ trackId: 1000 + i }));
    results[at] = { trackId: 6820164397 }; results[(at + 7) % 30] = { trackId: 6838396514 };
    return json({ resultCount: results.length, results });
  }
  return json({}, 404);
}

// ---- PostHog ----
const FTUE = ['01_Loaded', '01b_Swam', '02_Wardrobe', '03_Gift', '04_Tapped', '05_Bought', '06_Dressed', '07_Out', '08_Pearl', '09_Swim', '10_Quest', '11_QuestDone', '12_Home', '13_Decorate', '14_Camera', '15_Runway'];
const KEEP = [1, 0.93, 0.74, 0.86, 0.69, 0.41, 0.66, 0.9, 0.71, 0.55, 0.43, 0.36, 0.33, 0.21, 0.17, 0.09];
const GFX = [0.05, 0.3, 0.2, 0.25, 0.15, 0.05]; // the share of players on each graphics level
function posthog(u, body, today, now = Date.now()) {
  const game = u.pathname.split('/')[3], q = body.query.query;
  const found = [...q.matchAll(/'(\d{4}-\d\d-\d\d)/g)].map((m) => m[1]);
  const plats = ['ios', 'android'], out = (columns, results) => json({ columns, results });
  const stamp = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ');
  // As PostHog's validator for a personal API key: any OFFSET is refused, OFFSET 0 included.
  const refused = refuseOffset(q);
  if (refused) return refused;
  // The diagnostics' queries carry a tag, so they are answered before any match on the query's text.
  const tag = /^\/\* diag:(\w+) \*\//.exec(q)?.[1];
  if (tag) {
    const cast = diagCast(today, now);
    if (tag === 'players') return out(DIAG_COLS.players, cast.players);
    if (tag === 'events') return out(DIAG_COLS.events, diagPage(cast.events, q));
    if (tag === 'lost') return out(DIAG_COLS.lost, cast.lost);
    return json({ type: 'validation_error', detail: `the mock has no answer for diag:${tag}` }, 400);
  }
  if (q.includes('active24')) {
    return out(['platform', 'active24', 'new24', 'back24', 'bought24', 'active', 'fresh', 'back', 'everyone'], plats.map((p) => { const m = mockDay(game, p, today), n = Math.round(m.newUsers * 0.6), a = Math.round(m.dau * 0.7); return [p, m.dau, m.newUsers, m.dau - m.newUsers, m.transactions, a, n, a - n, m.dau * 30]; }));
  }
  if (q.includes('as med_')) {
    // Session length for each range: iOS players stay longer than Android's.
    const ks = [...q.matchAll(/as n_(\w+)/g)].map((m) => m[1]), at = { ios: [40, 600, 300], android: [10, 420, 240], all: [50, 564, 280] };
    return out(['p', ...ks.flatMap((k) => [`n_${k}`, `avg_${k}`, `med_${k}`])], ['ios', 'android', 'all'].map((p) => [p, ...ks.flatMap((k) => { const [n, a, m] = at[p], x = { '7d': 1, '30d': 4, '90d': 12 }[k] || 1; return [n * x, a, m]; })]));
  }
  if (q.includes('sum(secs) as secs')) {
    // Play time a day: about seven minutes a session.
    return out(['day', 'platform', 'secs'], dateRange(found[2], addDays(found[1], -1)).flatMap((d) => plats.map((p) => [d, p, Math.round(mockDay(game, p, d).sessions * 420)])));
  }
  if (q.includes('as gfx_level')) {
    // Each player once: the window's new players, at the level they settled on.
    const rows = [];
    for (const p of plats) GFX.forEach((share, i) => { const n = dateRange(found[0], today).reduce((a, d) => a + Math.round(mockDay(game, p, d).newUsers * share), 0); if (n) rows.push([p, `Gfx:Level:${i + 1}`, n]); });
    return out(['platform', 'gfx_level', 'players'], rows);
  }
  if (q.includes('argMax(') && !q.includes(' as d0,')) {
    return out(['distinct_id', 'first', 'last', 'platform', 'version', 'country'], Array.from({ length: 9 }, (_, i) => { const p = i % 4 === 3 ? 'android' : 'ios', last = Date.now() - i * 47 * 60000; return [`u-${game}-${i}`, stamp(i % 3 ? last - 9 * DAYMS : last - 26 * 60000), stamp(last), p, '1.3.7', i % 2 ? 'US' : 'CA']; }));
  }
  if (q.startsWith('/* stories */')) {
    const rows = [];
    for (let i = 0; i < 9; i++) {
      const id = `u-${game}-${i}`;
      let t = now - (i * 47 + 35) * 60000;
      const add = (event, n = 1, total = 0, chapters = []) => {
        for (let j = 0; j < n; j++) {
          t += event.startsWith('Area:') ? total / n * 1000 : 1000;
          rows.push([id, event, stamp(t), 'session-' + i, total / n, chapters[j] || '']);
        }
      };
      add('Load:Ready', 1, 4 + i * 2.5); if (i % 3) add(4 + i >= 5 ? 'Session:Open:5plus' : `Session:Open:${4 + i}`, 1, 4 + i >= 5 ? 4 + i : 0); else add('Session:Open:1'); add('Device:Screen:390x844_3'); if (i === 0) add('FTUE:Start:Sea');
      else { add('Area:House', 2, 300 + i * 40); add('Area:Sea', 3, 500 + i * 90); }
      if (i % 3 === 0) for (const s of FTUE.slice(0, 6 + i)) add(`FTUE:${s}`);
      if (i % 2) { add('Quest:Offer:net', 2); add('Quest:Accept:net', 1); add('Quest:Done:net', 1); }
      if (i === 1) { add('Shop:Open:hud'); add('Store:Tap:pearls.handful'); add('Store:Cancel:pearls.handful'); }
      if (i === 2) { add('Runway:Open'); add('Runway:Rate', 6); add('Runway:Submit'); }
      if (i === 4) { add('Load:ContextLost'); add('Gfx:Lite:1'); add('Session:UncleanExit:Playing'); }
      if (i === 5) add('Store:Bought:pearls.pouch');
      if (i === 7) { add('Chapter:Start', 2, 0, ['1', '2']); add('Chapter:Complete', 1, 0, ['1']); add('Store:Open', 1, 40); add('Store:Buy:coins.small'); }
    }
    return out(['distinct_id', 'event', 'ts', 'sid', 'amount', 'chapter'], rows);
  }
  if (q.includes('toStartOfHour(first)')) {
    const rows = [], t0 = Math.floor(Date.now() / 3600000) * 3600000;
    for (let h = 47; h >= 0; h--) for (const p of plats) { const t = new Date(t0 - h * 3600000).toISOString(); const n = Math.round(int(game + p + t + 'n', 0, 3) * (p === 'ios' ? 1 : 0.3)); if (n) rows.push([stamp(t), p, n]); }
    return out(['hour', 'platform', 'n'], rows);
  }
  if (q.includes('toStartOfHour')) {
    const rows = [], t0 = Math.floor(Date.now() / 3600000) * 3600000;
    for (let h = 47; h >= 0; h--) for (const p of plats) { const t = new Date(t0 - h * 3600000).toISOString(); const n = Math.round(int(game + p + t, 2, 14) * (p === 'ios' ? 1 : 0.3)); if (n) rows.push([t.slice(0, 19).replace('T', ' '), p, n, n * 23]); }
    return out(['hour', 'platform', 'users', 'n'], rows);
  }
  if (q.includes(' as d0,') || q.startsWith('/* active check */')) {
    // Exact-day cohorts: a player a row, with the days they were seen. Returns land on scattered days, never every day;
    // one player started before PostHog (no first-launch event) and one is an emulator.
    const rows = [], day = (d) => `${d}`;
    for (let back = 34; back >= 0; back--) {
      const d0 = addDays(today, -back);
      for (const p of plats) for (let i = 0; i < Math.min(6, mockDay(game, p, d0).newUsers); i++) {
        const seed = `${game}|${p}|${d0}|${i}`, seen = [day(d0)];
        for (let n = 1; n <= Math.min(back, 30); n++) if (rnd(seed + n) < 0.35 / Math.sqrt(n)) seen.push(day(addDays(d0, n)));
        rows.push([`c-${seed}`, 1, stamp(`${d0}T18:00:00Z`), d0, '1.3.9', p, p === 'ios' ? 'iOS' : 'Android', p === 'android' && i === 5 ? 'Mozilla/5.0 (Linux; Android 14; sdk_gphone64_arm64)' : 'Mozilla/5.0', 'Springfield', seen]);
      }
    }
    rows.push([`old-${game}`, 0, null, null, null, 'ios', 'iOS', '', '', [today]]);
    if (q.startsWith('/* active check */')) {
      return out(['p', 'n_7d', 'n_30d', 'n_90d'], ['all', ...plats].map(p => [p,
        ...[7, 30, 90].map(n => rows.filter(r => (p === 'all' || r[5] === p) && r[9].at(-1) >= addDays(today, 1 - n)
          && !r[7].includes('sdk_gphone') && !q.includes("'" + r[0] + "'")).length)]));
    }
    return out(['id', 'f', 't0', 'd0', 'v', 'plat', 'os', 'ua', 'city', 'days', 'last_ios', 'last_android'],
      rows.map(row => {
        const last = stamp(Math.min(now - 1000, Date.parse(row[9].at(-1) + 'T18:00:00Z')));
        return [...row, row[5] === 'ios' ? last : null, row[5] === 'android' ? last : null];
      }));
  }
  if (q.includes('groupUniqArray')) {
    const rows = [];
    for (const d of dateRange(found[0], found[1])) for (const p of plats) {
      const c = mockDay(game, p, d).newUsers, age = (Date.parse(today) - Date.parse(d)) / 86400000;
      const back = (n, share) => (age >= n ? Math.round(c * share * (0.8 + 0.4 * rnd(game + p + d + n))) : 0);
      rows.push([d, p, c, back(1, 0.34), back(3, 0.22), back(7, 0.14), back(14, 0.09), back(30, 0.05)]);
    }
    return out(['first_day', 'platform', 'cohort', 'd1', 'd3', 'd7', 'd14', 'd30'], rows);
  }
  if (q.includes('arrayJoin(range(7))')) {
    const rows = [];
    for (const d of dateRange(found[2], found[3])) for (const p of plats) rows.push([d, p, Math.round(mockDay(game, p, d).dau * 3.1)]);
    return out(['wday', 'platform', 'users'], rows);
  }
  const dates = found.length >= 2 ? dateRange(found[0], addDays(found[1], -1)) : [];
  if (q.includes("'FTUE:%'")) {
    const rows = [];
    for (const d of dates) for (const p of plats) {
      const m = mockDay(game, p, d);
      FTUE.forEach((s, i) => { const n = Math.round(m.newUsers * KEEP[i]); if (n) rows.push([d, p, `FTUE:${s}`, n, n]); });
      rows.push([d, p, 'FTUE:Start:Sea', m.newUsers, m.newUsers]);
      const taps = Math.round(m.dau * 0.12);
      for (const [e, n] of [['Store:State:open', Math.round(m.dau * 0.3)], ['Shop:Open:hud:browse:open', Math.round(m.dau * 0.2)], ['Shop:Open:wardrobe:short:open', Math.round(m.dau * 0.05)], ['Store:Tap:pearls.handful', taps], ['Store:Sheet:pearls.handful', Math.round(taps * 0.8)], ['Store:Cancel:pearls.handful', Math.round(taps * 0.6)], ['Store:Bought:pearls.handful', m.transactions]]) if (n) rows.push([d, p, e, n, n]);
      const bad = int(game + p + d + 'u', 0, 3);
      if (bad) rows.push([d, p, 'Session:UncleanExit:Playing', bad, bad]);
      if (rnd(game + p + d + 'l') < 0.3) rows.push([d, p, 'Session:UncleanExit:Loading', 1, 1]);
      if (rnd(game + p + d + 'e') < 0.4) rows.push([d, p, 'App:Error', int(game + p + d + 'en', 1, 4), 1]);
      // Everyone playing that day sends it, so a day's rows add up to player-days.
      GFX.forEach((share, i) => { const n = Math.round(m.dau * share); if (n) rows.push([d, p, `Gfx:Level:${i + 1}`, n, n]); });
      // The diagnostics' daily counters, each on a seed of its own so the rows above keep their values.
      const some = (k, lo, hi) => int(game + p + d + k, lo, hi);
      for (const [e, n, users] of [['Load:Stopped', some('stop', 0, 1)], ['Help:Stuck:Sea', some('stuck', 0, 2)], ['Pearls:Short', some('short', 0, 4)], ['Store:Error:pearls.pouch', some('err', 0, 1)], ['Store:NotReady:pearls.pouch:loading', some('nr', 0, 1)], ['Gfx:Lite:1', some('lite1', 0, 2)], ['Gfx:Lite:2', some('lite2', 0, 1)]]) if (n) rows.push([d, p, e, n, users ?? n]);
    }
    return out(['day', 'platform', 'event', 'n', 'users'], rows);
  }
  if (q.includes('as load_secs')) {
    const rows = [];
    for (const d of dates) for (const p of plats) { const m = mockDay(game, p, d), loads = Math.round(m.sessions * 0.9); rows.push([d, p, m.dau, m.sessions, loads, 0, loads * (5 + rnd(d + p) * 4), int(d + p + 'x', 0, 2), int(d + p + 'g', 0, 1)]); }
    return out(['day', 'platform', 'users', 'sessions', 'loads', 'opens', 'load_secs', 'lost', 'lite'], rows);
  }
  // A query the mock doesn't know fails its step with a message, instead of filling rows with the wrong shape.
  return json({ type: 'validation_error', detail: 'the mock has no answer for this query' }, 400);
}

/** PostHog's answer to a query with OFFSET from a personal API key (posthog/hogql/user_query_validator.py), or null. */
export function refuseOffset(q) {
  return /\boffset\b/i.test(String(q).replace(/'(?:[^'\\]|\\.)*'/g, "''"))
    ? json({ type: 'validation_error', code: 'invalid_input', detail: 'OFFSET is not allowed for queries made with a personal API key. Paginate with a cursor instead.' }, 400)
    : null;
}

/**
 * One page of the events, as ClickHouse would answer the keyset query: newest first by (timestamp, uuid), after the
 * cursor in the query if it has one, at most its LIMIT. The query must order and page by (timestamp, uuid).
 */
export function diagPage(rows, q) {
  if (!/order by timestamp desc, uuid desc/.test(q)) throw new Error('diag:events must order by timestamp desc, uuid desc');
  const limit = +(/ limit (\d+)\s*$/.exec(q)?.[1] || 0);
  const c = /\(toUnixTimestamp64Micro\(timestamp\) < (\d+) or \(toUnixTimestamp64Micro\(timestamp\) = (\d+) and uuid < toUUID\('([0-9a-f-]{36})'\)\)\)/.exec(q);
  const ti = DIAG_COLS.events.indexOf('tus'), ui = DIAG_COLS.events.indexOf('uid');
  const sorted = [...rows].sort((a, b) => (BigInt(b[ti]) > BigInt(a[ti]) ? 1 : BigInt(b[ti]) < BigInt(a[ti]) ? -1 : b[ui] > a[ui] ? 1 : b[ui] < a[ui] ? -1 : 0));
  const after = c ? sorted.filter((r) => BigInt(r[ti]) < BigInt(c[1]) || (BigInt(r[ti]) === BigInt(c[2]) && r[ui] < c[3])) : sorted;
  return limit ? after.slice(0, limit) : after;
}

// The diagnostics' players: a small fixed cast, so every number a test expects can be worked out by hand
// (test/sync-diagnostics.test.js). Times hang off noon in the reporting zone a few days back, and one player is recent.
export const DIAG_COLS = {
  players: ['id', 'plat', 'os', 'ua', 'model', 'city', 'country', 'version', 'screen', 'f', 't0', 'v0', 'plat0', 'os0', 'ua0', 'city0', 'currency'],
  events: ['id', 'ts', 'tus', 'uid', 'event', 'value', 'version', 'reason', 'currency'],
  lost: ['id', 'ts', 'prev'],
};
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15', IPAD_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
const A125_UA = 'Mozilla/5.0 (Linux; Android 14; SM-A125U Build/UP1A.231005.007; wv) AppleWebKit/537.36', EMU_UA = 'Mozilla/5.0 (Linux; Android 14; sdk_gphone64_arm64 Build/UE1A.230829.036; wv) AppleWebKit/537.36';
const uuidOf = (i) => `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`;
export function diagCast(today = dayIn(Date.now(), ZONE), now = Date.now()) {
  const S = 1000, H = 3600000, noon = (back) => dayStart(addDays(today, -back), ZONE) + 12 * H;
  const T = noon(3), T2 = noon(5), PRE = noon(20), R = now - 3 * H;
  const stamp = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ');
  const players = [], events = [], lost = [];
  const who = (id, { plat, os, ua, screen, t0, v0, version = v0 || '1.3.13', country = 'US', currency = '' }) =>
    players.push([id, plat, os, ua, '', 'Springfield', country, version, screen ? `Device:Screen:${screen}` : '', t0 == null ? 0 : 1, t0 == null ? '1970-01-01 00:00:00' : stamp(t0), t0 == null ? '' : v0,
      t0 == null ? '' : plat, t0 == null ? '' : os, t0 == null ? '' : ua, t0 == null ? '' : 'Springfield', currency]);
  // Each event its microsecond time and a uuid, as the keyset pages read them; the uuids are in the order made.
  const ev = (id, t, event, value = null, version = '1.3.13', currency = '') => events.push([id, stamp(t), String(t * 1000), uuidOf(events.length), event, value, version, '', currency]);

  // Four iPhones that started in the window: first loads of 8, 10, 12 and 40 s, a repeat load the next day.
  [8, 10, 12, 40].forEach((first, i) => {
    const id = `d-ios-${i + 1}`, t0 = T + i * 60 * S;
    who(id, { plat: 'ios', os: 'ios', ua: IPHONE_UA, screen: '393x852_3', t0, v0: '1.3.13' });
    ev(id, t0, 'Load:Ready', first); ev(id, t0, 'FTUE:01_Loaded', 1); ev(id, t0 + 60 * S, 'FTUE:02_Wardrobe', 60); ev(id, t0 + 90 * S, 'Gfx:Level:4');
    ev(id, t0 + 200 * S, 'FTUE:03_Gift', 200);
    if (i < 2) ev(id, t0 + 400 * S, 'FTUE:04_Tapped', 400); // past the first five minutes
    ev(id, t0 + 24 * H, 'Load:Ready', 4 + i); ev(id, t0 + 24 * H + 90 * S, 'Gfx:Level:4');
  });
  ev('d-ios-1', T + 100 * S, 'Shop:Open:wardrobe:short:open', 12); ev('d-ios-1', T + 100 * S, 'Pearls:Short', 40);
  ev('d-ios-1', T + 110 * S, 'Store:Tap:pearls.pouch'); ev('d-ios-1', T + 112 * S, 'Store:Sheet:pearls.pouch');
  ev('d-ios-1', T + 130 * S, 'Store:Purchase', null, '1.3.13', 'USD'); ev('d-ios-1', T + 130 * S, 'Store:Bought:pearls.pouch', 18);
  ev('d-ios-2', T + 60 * S + 150 * S, 'Store:Tap:pearls.handful'); ev('d-ios-2', T + 60 * S + 151 * S, 'Store:Sheet:pearls.handful');
  ev('d-ios-2', T + 60 * S + 160 * S, 'Store:Error:pearls.handful', 9); ev('d-ios-2', T + 60 * S + 170 * S, 'Store:NotReady:pearls.pouch:loading');
  ev('d-ios-3', T + 120 * S + 250 * S, 'Help:Stuck:Sea');
  ev('d-ios-4', T + 180 * S + 260 * S, 'Wardrobe:LeftUnbought', 2);

  // Two iPads (their web view says Mac OS X): first load 30 s, Lite by model (value 0), level 2.
  for (const j of [0, 1]) {
    const id = `d-ipad-${j + 1}`, t0 = T2 + j * 60 * S;
    who(id, { plat: 'ios', os: 'mac os x', ua: IPAD_UA, screen: '810x1080_2', t0, v0: '1.3.13' });
    ev(id, t0, 'Load:Ready', 30); ev(id, t0, 'Gfx:Lite:1', 0); ev(id, t0, 'FTUE:01_Loaded', 3); ev(id, t0 + 90 * S, 'Gfx:Level:2'); ev(id, t0 + 120 * S, 'FTUE:02_Wardrobe', 120);
  }

  // A flagship iPhone on 1.3.12 that started before the window: level 3, a loss in play, then Lite 2 on every launch
  // after it, settling at level 1.
  who('d-flag-1', { plat: 'ios', os: 'ios', ua: IPHONE_UA, screen: '430x932_3', t0: PRE, v0: '1.3.12' });
  ev('d-flag-1', PRE, 'Load:Ready', 20, '1.3.12'); ev('d-flag-1', PRE, 'FTUE:01_Loaded', 2, '1.3.12');
  const L0 = T - 72 * H;
  ev('d-flag-1', L0, 'Load:Ready', 9, '1.3.12'); ev('d-flag-1', L0 + 30 * S, 'Gfx:Level:3', null, '1.3.12'); ev('d-flag-1', L0 + 60 * S, 'Load:ContextLost', null, '1.3.12');
  lost.push(['d-flag-1', stamp(L0 + 60 * S), 'Gfx:Level:3']);
  [[T - 48 * H, 11], [T - 24 * H, 13], [T, 10]].forEach(([t, v]) => { ev('d-flag-1', t, 'Load:Ready', v, '1.3.12'); ev('d-flag-1', t, 'Gfx:Lite:2', 1, '1.3.12'); ev('d-flag-1', t + 90 * S, 'Gfx:Level:1', null, '1.3.12'); });

  // A player from before PostHog (no first launch): a context loss straight after the page was hidden.
  who('d-bg-1', { plat: 'ios', os: 'ios', ua: IPHONE_UA, screen: '390x844_3', t0: null, version: '1.3.13' });
  ev('d-bg-1', T + 2 * H, 'Load:Ready', 6); ev('d-bg-1', T + 2 * H + 400 * S, 'Load:ContextLost');
  lost.push(['d-bg-1', stamp(T + 2 * H + 400 * S), 'Session:Leave:Sea']);

  // Three Android phones in Mexico: first loads 15, 16, 17 s; repeat loads 20, 25, 90 s; one 900 s outlier after a
  // startup death; a store error, and a shortage that ends in a purchase.
  [[15, 20], [16, 25], [17, 90]].forEach(([first, again], k) => {
    const id = `d-and-${k + 1}`, t0 = T + 2 * H + k * 60 * S;
    who(id, { plat: 'android', os: 'android', ua: A125_UA, screen: '412x915_2.6', t0, v0: '1.3.13', country: 'MX', currency: k === 1 ? 'MXN' : '' });
    ev(id, t0, 'Load:Ready', first); ev(id, t0, 'FTUE:01_Loaded', 4); ev(id, t0 + 100 * S, 'FTUE:02_Wardrobe', 100); ev(id, t0 + 24 * H, 'Load:Ready', again);
  });
  const A3 = T + 2 * H + 120 * S + 25 * H;
  ev('d-and-3', A3 - S, 'Session:UncleanExit:Loading'); ev('d-and-3', A3, 'Load:Ready', 900);
  const A1 = T + 2 * H, A2 = T + 2 * H + 60 * S;
  ev('d-and-1', A1 + 95 * S, 'Store:Tap:pearls.pouch'); ev('d-and-1', A1 + 96 * S, 'Store:Sheet:pearls.pouch'); ev('d-and-1', A1 + 100 * S, 'Store:Error:pearls.pouch', 4);
  ev('d-and-2', A2 + 80 * S, 'Pearls:Short', 40); ev('d-and-2', A2 + 85 * S, 'Store:Tap:pearls.handful'); ev('d-and-2', A2 + 86 * S, 'Store:Sheet:pearls.handful');
  ev('d-and-2', A2 + 90 * S, 'Store:Purchase', null, '1.3.13', 'MXN'); ev('d-and-2', A2 + 90 * S, 'Store:Bought:pearls.handful', 4);

  // Left out: an emulator, and a build newer than any on sale.
  who('d-emu-1', { plat: 'android', os: 'android', ua: EMU_UA, screen: '411x914_2.6', t0: T, v0: '1.3.13' });
  ev('d-emu-1', T, 'Load:Ready', 5); ev('d-emu-1', T, 'FTUE:01_Loaded', 1);
  who('d-new-1', { plat: 'ios', os: 'ios', ua: IPHONE_UA, screen: '393x852_3', t0: T, v0: '9.9.9' });
  ev('d-new-1', T, 'Load:Ready', 3, '9.9.9'); ev('d-new-1', T, 'FTUE:01_Loaded', 1, '9.9.9');

  // One new player in the last day.
  who('d-recent-1', { plat: 'ios', os: 'ios', ua: IPHONE_UA, screen: '393x852_3', t0: R, v0: '1.3.13' });
  ev('d-recent-1', R, 'Load:Ready', 11); ev('d-recent-1', R, 'FTUE:01_Loaded', 2); ev('d-recent-1', R + 50 * S, 'FTUE:02_Wardrobe', 50);

  // As PostHog answers: newest first.
  events.sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : a[3] < b[3] ? 1 : a[3] > b[3] ? -1 : 0));
  return { players, events, lost };
}

// ---- App Store Connect ----
const gz = (text) => new Response(zlib.gzipSync(Buffer.from(text)), { status: 200, headers: { 'content-type': 'application/a-gzip' } });
const APPLE_REPORTS = ['App Store Discovery and Engagement Standard', 'App Store Discovery and Engagement Detailed', 'App Downloads Standard', 'App Sessions Standard', 'App Crashes', 'App Store Purchases Standard'];
function apple(u, today) {
  const p = u.pathname, q = u.searchParams;
  let m;
  if ((m = /^\/v1\/apps\/(\d+)$/.exec(p))) return json({ data: { id: m[1], attributes: { sku: 'SKU' + m[1] } } });
  if ((m = /^\/v1\/apps\/(\d+)\/appStoreVersions$/.exec(p))) return json({ data: [
    { attributes: { versionString: '1.3.8', appStoreState: 'WAITING_FOR_REVIEW', releaseType: 'MANUAL', createdDate: `${today}T12:00:00-08:00`, platform: 'IOS' } },
    { attributes: { versionString: '1.3.7', appStoreState: 'READY_FOR_SALE', releaseType: 'AFTER_APPROVAL', createdDate: `${addDays(today, -3)}T12:00:00-08:00`, platform: 'IOS' } }] });
  if ((m = /^\/v1\/apps\/(\d+)\/customerReviews$/.exec(p))) return json({ meta: { paging: { total: 2, limit: 20 } }, data: [
    { attributes: { rating: 5, title: 'Lovely', body: 'A calm game with a lot to do.', reviewerNickname: 'made-up', createdDate: `${addDays(today, -4)}T09:00:00-08:00`, territory: 'USA' } },
    { attributes: { rating: 3, title: 'Slow to load', body: 'Nice once it starts.', reviewerNickname: 'made-up-2', createdDate: `${addDays(today, -9)}T09:00:00-08:00`, territory: 'CAN' } }] });
  if (p === '/v1/salesReports') {
    const d = q.get('filter[reportDate]');
    if (d >= addDays(today, -1)) return json({ errors: [{ status: '404', code: 'NOT_FOUND', detail: 'Report is not available yet. Daily reports for the Americas are available by 5 am Pacific Time.' }] }, 404);
    const head = ['Provider', 'Provider Country', 'SKU', 'Developer', 'Title', 'Version', 'Product Type Identifier', 'Units', 'Developer Proceeds', 'Begin Date', 'End Date', 'Customer Currency', 'Country Code', 'Currency of Proceeds', 'Apple Identifier', 'Customer Price', 'Promo Code', 'Parent Identifier'];
    const lines = [head.join('\t')];
    for (const app of ['6820164397', '6838396514']) {
      const x = mockDay('pearl-tide', 'ios', d);
      const row = (type, units, proceeds, cur, id, parent) => lines.push(['APPLE', 'US', 'x', 'dev', 't', '1.0', type, units, proceeds, d, d, cur, 'US', cur, id, '0', '', parent].join('\t'));
      row('1F', x.newUsers, 0, 'USD', app, ''); row('3F', Math.round(x.newUsers * 0.2), 0, 'USD', app, ''); row('7F', Math.round(x.dau * 0.1), 0, 'USD', app, '');
      x.sales.forEach((s, i) => row('IA1', s.n, (s.price * 0.7).toFixed(2), i % 2 ? 'EUR' : 'USD', '99' + i, 'SKU' + app));
    }
    return gz(lines.join('\n'));
  }
  if ((m = /^\/v1\/apps\/(\d+)\/analyticsReportRequests$/.exec(p))) return json({ data: [{ id: 'req-' + m[1], attributes: { accessType: 'ONGOING', stoppedDueToInactivity: false } }] });
  if ((m = /^\/v1\/analyticsReportRequests\/req-(\d+)\/reports$/.exec(p))) return json({ data: APPLE_REPORTS.map((name, i) => ({ id: `rep-${m[1]}-${i}`, attributes: { name } })) });
  if ((m = /^\/v1\/analyticsReports\/(rep-\d+-\d+)\/instances$/.exec(p))) return json({ data: dateRange(addDays(today, -40), addDays(today, -1)).map((d) => ({ id: `${m[1]}_${d}`, attributes: { granularity: 'DAILY', processingDate: d } })) });
  if ((m = /^\/v1\/analyticsReportInstances\/(.+)\/segments$/.exec(p))) return json({ data: [{ id: 's1', attributes: { url: `https://mock-apple-files.test/${m[1]}?sig=secret` } }] });
  if (u.host === 'mock-apple-files.test') {
    // Like Apple's: a file is stamped with its processing day and restates the two days before it.
    const [, app, idx, pd] = /rep-(\d+)-(\d+)_(.+)$/.exec(p);
    const HEAD = {
      0: `Date\tApp Name\tApp Apple Identifier\tEvent\tPage Type\tSource Type\tCounts\tUnique Counts`,
      2: `Date\tApp Name\tApp Apple Identifier\tDownload Type\tApp Version\tDevice\tPage Type\tSource Type\tCounts`,
      3: `Date\tApp Name\tApp Apple Identifier\tApp Version\tDevice\tSessions\tTotal Session Duration\tUnique Devices`,
      4: `Date\tApp Name\tApp Apple Identifier\tApp Version\tDevice\tCrashes\tUnique Devices`,
      5: `Date\tApp Name\tApp Apple Identifier\tPurchase Type\tContent Name\tPurchases\tProceeds in USD\tSales in USD\tPaying Users`,
    };
    const day = (d) => { const x = mockDay('pearl-tide', 'ios', d), base = `${d}\tGame\t${app}`; return {
      0: `${base}\tImpression\tStore sheet\tApp Store search\t${x.newUsers * 31}\t${x.newUsers * 24}\n${base}\tImpression\tProduct page\tApp Store browse\t${x.newUsers * 9}\t${x.newUsers * 7}\n${base}\tPage view\tProduct page\tApp Store search\t${x.newUsers * 4}\t${x.newUsers * 3}\n${base}\tTap\tProduct page\tApp Store search\t5\t4\n${base}\tPage view\tMedia view\tUnavailable\t${x.newUsers * 17}\t${x.newUsers * 2}\n${base}\tPage view\tDeveloper page\tApp Store browse\t2\t1`,
      2: `${base}\tFirst-time download\t1.3.7\tiPhone\tProduct page\tApp Store search\t${x.newUsers - Math.floor(x.newUsers * 0.4) - 1}\n${base}\tFirst-time download\t1.3.7\tiPhone\tProduct page\tApp referrer\t1\n${base}\tFirst-time download\t1.3.7\tiPhone\tNo page\tApp Store search\t${Math.floor(x.newUsers * 0.4)}\n${base}\tRedownload\t1.3.7\tiPhone\tNo page\tApp Store search\t${Math.round(x.newUsers * 0.2)}\n${base}\tAuto-update\t1.3.7\tiPhone\tNo page\tApp Store search\t9`,
      3: `${base}\t1.3.7\tiPhone\t${Math.round(x.sessions * 0.4)}\t${x.sessions * 240}\t${Math.round(x.dau * 0.4)}`,
      4: `${base}\t1.3.7\tiPhone\t${int(d + 'c', 0, 2)}\t1`,
      5: `${base}\tIn-App Purchase\tPearls\t${x.transactions}\t${(x.revenue * 0.7).toFixed(2)}\t${x.revenue.toFixed(2)}\t${x.payers}`,
    }[idx]; };
    if (!HEAD[idx]) return gz('Date\n');
    return gz([HEAD[idx], day(addDays(pd, -2)), day(addDays(pd, -1))].join('\n'));
  }
  return json({ errors: [{ status: '404' }] }, 404);
}

// ---- Google Play ----
function google(u, body, today) {
  const p = u.pathname; let m;
  if ((m = /\/apps\/([^/]+)\/(crashRateMetricSet|anrRateMetricSet|lmkRateMetricSet|slowRenderingRateMetricSet)$/.exec(p))) { const [year, month, day] = addDays(today, -1).split('-').map(Number); return json({ freshnessInfo: { freshnesses: [{ aggregationPeriod: 'DAILY', latestEndTime: { year, month, day, timeZone: { id: 'America/Los_Angeles' } } }] } }); }
  if ((m = /\/apps\/([^/]+)\/(crashRateMetricSet|anrRateMetricSet|lmkRateMetricSet|slowRenderingRateMetricSet):query$/.exec(p))) {
    const s = body.timelineSpec, at = (t) => `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
    const rows = dateRange(at(s.startTime), addDays(at(s.endTime), -1)).map((d) => { const [year, month, day] = d.split('-').map(Number); return { aggregationPeriod: 'DAILY', startTime: { year, month, day, timeZone: { id: 'America/Los_Angeles' } }, metrics: body.metrics.map((k) => ({ metric: k, decimalValue: { value: k === 'distinctUsers' ? String(mockDay(m[1], 'android', d).dau) : (0.002 + rnd(d + k) * 0.01).toFixed(5) } })) }; });
    return json({ rows });
  }
  if (u.host === 'storage.googleapis.com') {
    const object = decodeURIComponent(p.split('/o/')[1]), f = /stats\/(installs|ratings|store_performance|crashes)\/\1_(.+)_(\d{6})_(overview|country|traffic_source)\.csv/.exec(object);
    if (!f) return json({ error: { code: 404 } }, 404);
    const month = `${f[3].slice(0, 4)}-${f[3].slice(4)}`, days = dateRange(`${month}-01`, today).filter((d) => d.startsWith(month));
    if ((f[1] === 'store_performance') === (f[4] === 'overview')) return json({ error: { code: 404 } }, 404);
    const utf16 = (lines) => new Response(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(lines.join('\n'), 'utf16le')]), { status: 200 });
    // Two countries a day: half the day's new players arrive from each, from three times as many visitors.
    // By traffic source the same day splits two thirds from Play search and a third from Explore.
    if (f[1] === 'store_performance' && f[4] === 'country') return utf16(['Date,Package name,Country / region,Store listing acquisitions,Store listing visitors,Store listing conversion rate',
      ...days.flatMap((d) => { const x = mockDay(f[2], 'android', d), a = Math.ceil(x.newUsers / 2), b = x.newUsers - a; return [`${d},${f[2]},US,${a},${a * 3},0.33`, `${d},${f[2]},GB,${b},${b * 3},0.33`]; })]);
    if (f[1] === 'store_performance') return utf16(['Date,Package name,Traffic source,Search term,UTM source,UTM campaign,Store listing acquisitions,Store listing visitors,Store listing conversion rate',
      ...days.flatMap((d) => { const x = mockDay(f[2], 'android', d), a = Math.round((x.newUsers * 2) / 3), b = x.newUsers - a; return [`${d},${f[2]},Google Play search,mermaid,Other,Other,${a},${a * 3},0.33`, `${d},${f[2]},Google Play explore,Other,Other,Other,${b},${b * 3},0.33`, `${d},${f[2]},Third-party referrals,Other,reddit,launch week,1,4,0.25`]; })]);
    if (f[1] === 'crashes') return utf16(['Date,Package Name,Daily Crashes,Daily ANRs', ...days.map((d) => `${d},${f[2]},${Math.floor(rnd(d + 'c') * 3)},${Math.floor(rnd(d + 'a') * 2)}`)]);
    const lines = f[1] === 'installs'
      ? ['Date,Package Name,Daily Device Installs,Daily Device Uninstalls,Daily Device Upgrades,Total User Installs,Daily User Installs,Daily User Uninstalls,Active Device Installs,Install events,Update events,Uninstall events', ...days.map((d) => { const x = mockDay(f[2], 'android', d); return `${d},${f[2]},${x.newUsers + 1},2,0,0,${x.newUsers},1,"1,${String(100 + x.dau).padStart(3, '0')}",0,0,0`; })]
      : ['Date,Package Name,Daily Average Rating,Total Average Rating', ...days.map((d) => `${d},${f[2]},${rnd(d) < 0.5 ? 'NA' : '5.00'},4.6`)];
    return new Response(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(lines.join('\n'), 'utf16le')]), { status: 200 });
  }
  if (/\/reviews$/.test(p)) return json({ reviews: [{ comments: [{ userComment: { starRating: 5 } }] }, { comments: [{ userComment: { starRating: 4 } }] }] });
  return json({ error: { code: 404, message: 'not found' } }, 404);
}

/** Environment variables that make every source run against the mock, with keys made on the spot. */
export function mockEnv(games) {
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const env = {
    ASC_KEY_ID: 'MOCKKEY', ASC_ISSUER_ID: 'mock-issuer', ASC_PRIVATE_KEY: ec, ASC_VENDOR_NUMBER: '80000000',
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'mock@mock.iam.gserviceaccount.com', private_key: rsa, token_uri: 'https://oauth2.googleapis.com/token' }),
    GOOGLE_PLAY_BUCKET: 'pubsite_prod_rev_mock', POSTHOG_PERSONAL_API_KEY: 'phx_mock',
  };
  for (const g of games) { env[`${g.env_prefix}_REVENUECAT_API_KEY`] = `mock-${g.slug}`; env[`${g.env_prefix}_POSTHOG_PROJECT_ID`] = g.slug; }
  return env;
}

export const mockGameDb = async (url, queries, game) => Object.fromEntries(Object.keys(queries).map((k, i) => [k, [17, 9, 5][i] ?? int(game.slug + k, 1, 20)]));
