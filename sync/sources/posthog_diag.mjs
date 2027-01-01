// The diagnostics readout, for sync/sources/posthog.mjs: load times as percentiles (first launch against repeat,
// by device), graphics health (context losses in play, in the background and while loading; Lite by model or
// after a loss, and whether it sticks; devices that settle well below where they started), the first five
// minutes by device class, and where the store fails. None of it adds up from days, so it's worked out here
// from one row per player and one row per event, with the same rules for who is a player as the cohorts.
//
// Writes, once an hour at most:
//   - rows for game_diagnostics (supabase/migrations/20261209000100_diagnostics.sql): the window_days readout,
//     one row a section (load, graphics, funnel, store), kept a day each, so a readout has history. These are
//     what the dashboard reads: dashboard_diagnostics answers the newest row a section and the one a window
//     before, and server/diagnostics.js (the panels) and server/alerts.js (the regressions) read that answer.
//     The shape of each section's value is the contract test/diag-fixture.mjs writes out by hand.
//   - fact posthog.diagnostics (v 1): the readout's clock (as_of, which holds the next run off for EVERY), who
//     was left out, and for each of the dashboard's ranges, each live platform and `all`, this period and the
//     one before (`ranges`), and the last 24 hours against the 7 days before them and the newest version against
//     the one before (`watch`). The snapshot keeps the panels usable without the optional history RPC.
//
// Three queries, each tagged with a comment the mock routes on: diag:players, diag:events (paged) and diag:lost.
// The events page by a cursor on (timestamp, uuid), never OFFSET: PostHog refuses any OFFSET (OFFSET 0 included)
// from a personal API key.
import { addDays, DAY, RANGES } from '../lib/util.mjs';
import { dayStart } from '../../server/zone.js';
import { verdict, platformFrom, classOf, deviceOf, screenOf, modelOf, quantile, secs, vcmp, ms, clean } from '../lib/players.mjs';

export const VERSION = 1;
/** game_diagnostics sections, as dashboard_diagnostics answers them and server/diagnostics.js reads them. */
export const SECTIONS = ['load', 'graphics', 'funnel', 'store'];
/** The PostHog Query API's most rows an answer; the events query pages up to MAX_PAGES of them. */
export const ROW_CAP = 50000, MAX_PAGES = 4;
/** The readout runs once in this long at most (the quick group calls the PostHog source every 15 minutes). */
export const EVERY = 50 * 60000;
const LOAD_MAX = 600; // seconds: a launch that sat in the background reads as minutes (Load:Ready is performance.now())
const NEAR = 5000; // ms: a Load:Ready this close to the first-launch event is the first launch; a Gfx:Lite this close to a launch is that launch's
const SETTLE = 15 * 60000; // a new player counts in the five-minute funnel once their first launch is this old
const DEVICE_MIN = 10, LIST = 10, VERSIONS = 3;
const STORE_STEP = { Buy: 'Tap', Fail: 'Error' };
const EURO = ['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK'];
// A player's currency: the one on their latest purchase, else their country's (the storefronts in config/games.json and a few more).
const CURRENCY = { US: 'USD', CA: 'CAD', GB: 'GBP', AU: 'AUD', MX: 'MXN', SA: 'SAR', NZ: 'NZD', JP: 'JPY', IN: 'INR', BR: 'BRL', AE: 'AED', CH: 'CHF', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', KR: 'KRW', PH: 'PHP', ...Object.fromEntries(EURO.map((c) => [c, 'EUR'])) };

/** config/games.json posthog.diagnostics, with its defaults; throws on a value a query or a pattern can't hold. */
export function settings(game) {
  const D = game.posthog?.diagnostics || {}, C = game.posthog?.cohorts || {};
  const out = {
    window_days: Math.min(90, Math.max(1, parseInt(D.window_days, 10) || 14)),
    first_minutes: Math.max(1, +D.first_minutes || 5),
    first_event: C.first_event || 'FTUE:01_Loaded',
    shortage_event: D.shortage_event || null,
    done_step: D.done_step || null,
    flagships: {},
    // Steps the funnel always lists, reached or not (FTUE step ids, e.g. "02_Swam"), beside every step seen in the scan.
    funnel_steps: (Array.isArray(D.funnel_steps) ? D.funnel_steps : []).map(String).filter((k) => /^\d/.test(k)),
  };
  for (const v of [out.first_event, out.shortage_event]) if (v && /['\\]/.test(v)) throw new Error('config/games.json: posthog.diagnostics or cohorts has characters a query cannot hold');
  for (const [p, list] of Object.entries(D.flagships || {})) {
    out.flagships[p] = (list || []).map((s) => { try { return new RegExp(s); } catch (e) { throw new Error(`config/games.json: posthog.diagnostics.flagships.${p} "${s}" is not a pattern: ${e.message}`); } });
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The events page after a row: its microsecond timestamp and uuid, checked before they go into a query. */
export function cursorOf(row) {
  const tus = String(row?.tus ?? ''), uid = String(row?.uid ?? '');
  if (!/^\d{1,19}$/.test(tus) || !UUID.test(uid)) throw new Error('diag:events: a row came back without its timestamp and uuid, so the next page can\'t be asked for');
  return { tus, uid };
}

/**
 * The three queries. `scan` is the timestamp predicate for the widest span the readout needs. `events(after)` is one
 * page, newest first: with `after` ({tus, uid} of the last row of the page before), the rows after it. `at` (optional)
 * writes a time as a query literal, for a coarse upper bound the index can use.
 */
export function queries({ P, scan, first, shortage, cap = ROW_CAP, at = null }) {
  const names = ['Load:Ready', 'Load:Stopped', 'Load:NoRenderer', 'Load:Error', 'Wardrobe:LeftUnbought', ...(shortage ? [shortage] : [])].map((e) => `'${e}'`).join(', ');
  return {
    players: `/* diag:players */ select distinct_id as id, argMax(${P}, timestamp) as plat, argMax(lower(toString(properties.$os)), timestamp) as os, argMax(toString(properties.$raw_user_agent), timestamp) as ua, argMax(toString(properties.device_model), timestamp) as model, argMaxIf(event, timestamp, event like 'Device:Model:%') as model_ev, argMax(toString(properties.$geoip_city_name), timestamp) as city, argMax(toString(properties.$geoip_country_code), timestamp) as country, argMax(toString(properties.app_version), timestamp) as version, argMaxIf(event, timestamp, event like 'Device:Screen:%') as screen, countIf(event = '${first}') as f, minIf(timestamp, event = '${first}') as t0, argMinIf(toString(properties.app_version), timestamp, event = '${first}') as v0, argMinIf(${P}, timestamp, event = '${first}') as plat0, argMinIf(lower(toString(properties.$os)), timestamp, event = '${first}') as os0, argMinIf(toString(properties.$raw_user_agent), timestamp, event = '${first}') as ua0, argMinIf(toString(properties.$geoip_city_name), timestamp, event = '${first}') as city0, argMaxIf(toString(properties.currency), timestamp, event = 'Store:Purchase') as currency from events where ${scan} group by distinct_id limit ${cap}`,
    events: (after = null) => `/* diag:events */ select distinct_id as id, timestamp as ts, toUnixTimestamp64Micro(timestamp) as tus, toString(uuid) as uid, event, toFloat(properties.value) as value, toString(properties.app_version) as version, toString(properties.reason) as reason, toString(properties.currency) as currency from events where ${scan}${after ? ` and ${keyset(after)}` : ''} and (event in (${names}) or event like 'Load:ContextLost%' or event like 'Session:UncleanExit:%' or event like 'Gfx:Level:%' or event like 'Gfx:Lite:%' or event like 'Gfx:Drop:%' or event like 'FTUE:%' or (event like 'Store:%' and event not like 'Store:State%') or event like 'Shop:Open:%' or event like 'Help:Stuck:%') order by timestamp desc, uuid desc limit ${cap}`,
    // Each context loss and the game event just before it: a loss straight after Session:Leave (sent as the page
    // is hidden; nothing is sent on the way back) happened in the background or on the return.
    lost: `/* diag:lost */ select id, ts, prev from (select distinct_id as id, timestamp as ts, event, lagInFrame(event, 1, '') over (partition by distinct_id order by timestamp rows between unbounded preceding and unbounded following) as prev from events where ${scan} and event not like '$%' and distinct_id in (select distinct_id from events where ${scan} and event like 'Load:ContextLost%')) where event like 'Load:ContextLost%' limit ${cap}`,
  };
  function keyset(after) {
    const { tus, uid } = cursorOf(after), T = `toUnixTimestamp64Micro(timestamp)`;
    const coarse = at ? `timestamp < ${at(Math.floor(Number(tus) / 1e6) * 1000 + 1000)} and ` : '';
    return `${coarse}(${T} < ${tus} or (${T} = ${tus} and uuid < toUUID('${uid}')))`;
  }
}

/**
 * Runs the queries. Returns the raw rows, whether any answer hit the row cap, and whether the context losses could
 * be split by what came before them (`lost_ok`).
 */
export async function pull({ hogql, P, scan, cfg, at = null, cap = ROW_CAP, pages = MAX_PAGES }) {
  const q = queries({ P, scan, first: cfg.first_event, shortage: cfg.shortage_event, cap, at });
  const players = await hogql(q.players);
  const events = [];
  let truncated = players.length >= cap, after = null, full = true;
  for (let page = 0; page < pages && full; page++) {
    const r = await hogql(q.events(after));
    events.push(...r);
    full = r.length >= cap;
    if (full) after = cursorOf(r[r.length - 1]);
  }
  if (full) truncated = true;
  const notes = [];
  let lost = [], lostOk = true;
  try { lost = await hogql(q.lost); if (lost.length >= cap) { truncated = true; lostOk = false; } }
  catch (e) { lostOk = false; notes.push(`Context losses not split by background: ${e.message}`.slice(0, 200)); }
  return { players, events, lost, truncated, notes, lost_ok: lostOk };
}

/**
 * Raw rows to players and their events, with the player rules applied. `rules`: { listed, onSale, cities } as
 * verdict() takes them. Players on a platform that isn't live are dropped without a count.
 */
export function prepare({ players: rawPlayers, events: rawEvents, lost: rawLost = [] }, { rules, live, steps = [] }) {
  const excluded = { listed: 0, emulator: 0, review: 0, unlisted: 0 }, who = new Map(), unlisted = new Set();
  for (const x of rawPlayers) {
    const f = +x.f > 0;
    // The evidence the cohorts judge by (sync/sources/posthog.mjs): what the first-launch event said, where there is
    // one, so the two never disagree about a player; else the latest seen.
    const first = (a, b) => (f && clean(a) ? clean(a) : clean(b));
    const decision = rules.decisions?.get(String(x.id));
    const platform = decision?.platform || platformFrom(first(x.plat0, x.plat), first(x.os0, x.os));
    if (!live.has(platform)) continue;
    const t0 = f ? ms(x.t0) : NaN, v0 = f ? clean(x.v0) : '', version = clean(x.version);
    const screen = screenOf(x.screen), id = String(x.id);
    const why = decision?.why || verdict({ id, platform, version: v0 || version, t0: Number.isFinite(t0) ? t0 : undefined, ua: first(x.ua0, x.ua), model: clean(x.model) || modelOf(x.model_ev), city: first(x.city0, x.city) }, rules);
    if (why !== 'player') {
      excluded[why] = (excluded[why] || 0) + 1;
      if (why === 'unlisted') unlisted.add(`${platform === 'ios' ? 'iOS' : 'Android'} ${decision?.version || v0 || version}`);
      continue;
    }
    const country = clean(x.country).toUpperCase();
    who.set(id, {
      id, platform, cls: classOf(platform, screen, clean(x.os), clean(x.plat), clean(x.plat0), clean(x.os0), clean(x.model)), device: deviceOf({ platform, model: clean(x.model), ua: clean(x.ua), screen }),
      t0: Number.isFinite(t0) ? t0 : null, v0, version, currency: clean(x.currency).toUpperCase() || CURRENCY[country] || country || 'unknown',
    });
  }
  const prevOf = new Map(rawLost.map((x) => [`${x.id}|${ms(x.ts)}`, clean(x.prev)]));
  const events = new Map(), keys = new Set(steps);
  // The rows come newest first: reversed, a player's events are in time order, ties in the order they happened.
  for (let i = rawEvents.length - 1; i >= 0; i--) {
    const x = rawEvents[i], id = String(x.id);
    if (!who.has(id)) continue;
    const e = String(x.event), v = x.value == null || x.value === '' ? null : +x.value;
    if (!events.has(id)) events.set(id, []);
    const row = { t: ms(x.ts), e, parts: e.split(':'), v: Number.isFinite(v) ? v : null, ver: clean(x.version), reason: clean(x.reason), cur: clean(x.currency).toUpperCase() };
    events.get(id).push(row);
    const k = stepKey(row); if (k) keys.add(k);
  }
  for (const [id, list] of events) {
    list.sort((a, b) => a.t - b.t);
    const p = who.get(id);
    let ready = -Infinity, reset = -Infinity;
    for (const x of list) {
      if (x.e === 'Load:Ready') {
        x.first = p.t0 != null && Math.abs(x.t - p.t0) <= NEAR;
        x.lite = list.some((y) => y.parts[0] === 'Gfx' && y.parts[1] === 'Lite' && Math.abs(y.t - x.t) <= NEAR);
        ready = x.t;
      } else if (x.e.startsWith('Load:ContextLost')) {
        const label = x.parts[2], prev = prevOf.get(`${id}|${x.t}`) || '';
        x.kind = label === 'Back' ? 'background' : label === 'Front' ? 'play' : prev.startsWith('Session:Leave:') ? 'background' : ready > reset ? 'play' : 'loading';
        reset = x.t;
      } else if (x.e === 'Load:Stopped' || x.parts[0] === 'Session') reset = x.t;
    }
  }
  // Every funnel step: the configured ones and each one any player reached in the scan, so a step nobody reaches
  // this period is there with 0 instead of missing.
  return { who, events, excluded, unlisted, steps: [...keys].sort(byStep) };
}

const tally = () => ({ events: 0, ids: new Set() });
const add = (c, id, n = 1) => { c.events += n; c.ids.add(id); };
const done = (c) => ({ events: c.events, players: c.ids.size });
const stat = (xs) => (xs.length ? { n: xs.length, avg: secs(xs.reduce((a, b) => a + b, 0) / xs.length), p50: secs(quantile(xs, 0.5)), p90: secs(quantile(xs, 0.9)) } : { n: 0, avg: null, p50: null, p90: null });
/** A loads row's figures: launches, the players they were, and the percentiles. */
const loadStat = (xs, ids) => ({ n: xs.length, players: ids.size, p50: secs(quantile(xs, 0.5)), p75: secs(quantile(xs, 0.75)), p90: secs(quantile(xs, 0.9)) });
const pairOf = (c) => ({ n: c.events, players: c.ids.size });
const level = (x) => parseInt(x.parts[2], 10);
function stepKey(x) { return x.parts[0] === 'FTUE' && /^\d/.test(x.parts[1] || '') ? x.parts[1] : null; }
function byStep(a, b) { return a.localeCompare(b, 'en', { numeric: true }); }
const top = (m, by, n = LIST) => [...m.values()].sort(by).slice(0, n);
/** The classes a platform's view has. */
export const classesOf = (platform, live) => (platform === 'ios' ? ['iphone', 'ipad'] : platform === 'android' ? ['android'] : [...(live.has('ios') ? ['iphone', 'ipad'] : []), ...(live.has('android') ? ['android'] : [])]);

/**
 * One period's numbers: events in [from, to), players on `platform` ('all' for every live one), and with `version`
 * only events sent from that version (the funnel: players who started on it). `detail` adds `parts`, the view's
 * share of the game_diagnostics sections, by version too.
 */
export function measure(S, { from, to, platform = 'all', version = null, now, cfg, live, detail = false }) {
  const inFirst = cfg.first_minutes * 60, classes = classesOf(platform, live);
  const seen = new Set(), loads = { first: [], repeat: [] }, byDevice = new Map(), byVersion = new Map();
  let outliers = 0, launches = 0;
  const stopped = tally(), noRenderer = tally(), startErrors = tally(), startup = tally(), midplay = tally(), drops = tally(), stuck = tally();
  const lost = { ...tally(), play: 0, background: 0, loading: 0 }, launchers = new Set(), areas = {};
  const lite = { players: 0, by_model: 0, after_loss: 0, sticky: 0, sticky_of: 0, levels: {} };
  const tiers = new Map(), flag = new Map();
  const funnel = Object.fromEntries(['all', ...classes].map((c) => [c, { n: 0, steps: new Map() }])), fversions = new Map();
  const store = { attempts: 0, sheets: 0, bought: 0, cancels: 0, pending: 0, opens: 0, opens_short: 0, opens_browse: 0 };
  const errors = tally(), errorCodes = new Map(), notReady = tally(), notReadyCodes = new Map(), currency = new Map(), launchesBy = new Map();
  const short = tally(), left = tally(); let thenTapped = 0, thenBought = 0;
  // With `detail`, the snapshot's own figures beside the above (sectionsOf builds the sections from them).
  const loadIds = { first: new Set(), repeat: new Set() }, noStart = tally(), deathsBy = new Map();
  const lostKind = { play: tally(), background: tally(), loading: tally() }, lostBy = new Map();
  const liteLevels = new Map(), devLevels = new Map(), errRows = new Map(), nrRows = new Map(), shortBy = [], shortFrom = {};
  const bump = (m, k, f) => { if (!m.has(k)) m.set(k, f()); return m.get(k); };

  for (const p of S.who.values()) {
    if (platform !== 'all' && p.platform !== platform) continue;
    const all = S.events.get(p.id) || [];
    const evs = all.filter((x) => x.t >= from && x.t < to && (!version || x.ver === version));
    if (evs.length) seen.add(p.id);
    let lastLaunch = null, firstLite = null, maxLite = 0, firstShort = null, tapAfter = false, boughtAfter = false;
    const lvls = [];
    const cur = () => { if (!currency.has(p.currency)) currency.set(p.currency, { currency: p.currency, taps: 0, sheets: 0, bought: 0, errors: 0, cancels: 0 }); return currency.get(p.currency); };
    for (const x of evs) {
      const [a, b, c] = x.parts;
      if (x.e === 'Load:Ready') {
        launches++; launchers.add(p.id); lastLaunch = x;
        if (detail && x.ver) launchesBy.set(x.ver, (launchesBy.get(x.ver) || 0) + 1);
        if (x.v == null) continue;
        if (x.v < 0 || x.v > LOAD_MAX) { outliers++; continue; }
        const kind = x.first ? 'first' : 'repeat';
        loads[kind].push(x.v); loadIds[kind].add(p.id);
        if (!byDevice.has(p.device)) byDevice.set(p.device, { device: p.device, class: p.cls, platform: p.platform, all: [], first: [], repeat: [], ids: new Set() });
        const d = byDevice.get(p.device); d.all.push(x.v); d[kind].push(x.v); d.ids.add(p.id);
        if (detail && x.ver) { const v = bump(byVersion, x.ver, () => ({ first: [], repeat: [], ids: { first: new Set(), repeat: new Set() } })); v[kind].push(x.v); v.ids[kind].add(p.id); }
      }
      else if (x.e === 'Load:Stopped') add(stopped, p.id);
      else if (x.e === 'Load:NoRenderer') { add(noRenderer, p.id); add(noStart, p.id); }
      else if (x.e === 'Load:Error') { add(startErrors, p.id); add(noStart, p.id); }
      else if (a === 'Load' && b === 'ContextLost') {
        const kind = x.kind || 'play';
        add(lost, p.id); lost[kind]++; add(lostKind[kind], p.id);
        if (x.ver) bump(lostBy, x.ver, () => ({ play: 0, background: 0, loading: 0 }))[kind]++;
      }
      else if (a === 'Session' && b === 'UncleanExit') {
        add(c === 'Loading' ? startup : midplay, p.id);
        if (c === 'Loading' && x.ver) deathsBy.set(x.ver, (deathsBy.get(x.ver) || 0) + 1);
      }
      else if (a === 'Gfx' && b === 'Level' && Number.isFinite(level(x))) lvls.push(level(x));
      else if (a === 'Gfx' && b === 'Lite') { if (!firstLite) firstLite = x; maxLite = Math.max(maxLite, parseInt(c, 10) || 1); }
      else if (a === 'Gfx' && b === 'Drop') add(drops, p.id);
      else if (a === 'Help' && b === 'Stuck') { add(stuck, p.id); if (c) areas[c] = (areas[c] || 0) + 1; }
      else if (a === 'Shop' && b === 'Open') {
        store.opens++;
        if (x.parts[3] === 'short') { store.opens_short++; if (c) shortFrom[c] = (shortFrom[c] || 0) + 1; }
        else if (x.parts[3] === 'browse') store.opens_browse++;
      }
      else if (a === 'Store') {
        const step = STORE_STEP[b] || b;
        if (step === 'Tap') { store.attempts++; cur().taps++; if (firstShort && x.t >= firstShort) tapAfter = true; }
        else if (step === 'Sheet') { store.sheets++; cur().sheets++; }
        else if (step === 'Bought') { store.bought++; cur().bought++; if (firstShort && x.t >= firstShort) boughtAfter = true; }
        else if (step === 'Cancel') { store.cancels++; cur().cancels++; }
        else if (step === 'Pending') store.pending++;
        else if (step === 'Open') store.opens++;
        else if (step === 'Error') {
          add(errors, p.id); cur().errors++;
          const code = x.reason || x.parts[3] || 'unknown';
          if (!errorCodes.has(code)) errorCodes.set(code, { code, ...tally() });
          add(errorCodes.get(code), p.id);
          // Store:Error:<product> (Store:Fail on Chillwater Lake); its value is the seconds the purchase sheet was up.
          const sku = c || '?', reason = x.reason || x.parts[3] || null, row = bump(errRows, `${p.platform}|${sku}|${reason}|${x.ver}`, () => ({ sku, reason, platform: p.platform, version: x.ver || null, ...tally(), secs: [] }));
          add(row, p.id); if (x.v != null) row.secs.push(x.v);
        } else if (step === 'NotReady') {
          add(notReady, p.id);
          const code = x.parts[3] || 'unknown';
          add(bump(notReadyCodes, code, () => ({ code, ...tally() })), p.id);
          add(bump(nrRows, `${p.platform}|${c || '?'}|${code}`, () => ({ sku: c || '?', why: code, platform: p.platform, ...tally() })), p.id);
        }
      }
      else if (cfg.shortage_event && x.e === cfg.shortage_event) { add(short, p.id); if (x.v != null) shortBy.push(x.v); if (firstShort == null) firstShort = x.t; }
      else if (x.e === 'Wardrobe:LeftUnbought') add(left, p.id);
    }
    if (tapAfter) thenTapped++;
    if (boughtAfter) thenBought++;
    if (firstLite) {
      lite.players++; lite.levels[maxLite] = (lite.levels[maxLite] || 0) + 1;
      if (firstLite.v === 0) lite.by_model++;
      else { lite.after_loss++; lite.sticky_of++; if (lastLaunch?.lite) lite.sticky++; }
      // By Lite level: the launches after the one that went Lite, and how many of them were Lite too. Lite by model
      // is Lite on every launch by design, so only a player who went Lite after a loss counts toward it sticking.
      const L = bump(liteLevels, String(maxLite), () => ({ players: 0, by_model: 0, launches_after: 0, launches_lite: 0 }));
      L.players++;
      if (firstLite.v === 0) L.by_model++;
      else for (const y of evs) if (y.e === 'Load:Ready' && y.t > firstLite.t + NEAR) { L.launches_after++; if (y.lite) L.launches_lite++; }
    }
    const flagship = (cfg.flagships[p.platform] || []).some((re) => re.test(p.device));
    if (lvls.length) {
      const start = lvls[0], settled = lvls[lvls.length - 1];
      const D = bump(devLevels, `${p.platform}|${p.device}`, () => ({ device: p.device, form: p.cls, platform: p.platform, players: 0, levels: {}, lite: 0, flagship }));
      D.players++; D.levels[settled] = (D.levels[settled] || 0) + 1; if (firstLite) D.lite++;
      if (start - settled >= 2) {
        const k = `${p.device}|${start}|${settled}`;
        if (!tiers.has(k)) tiers.set(k, { device: p.device, class: p.cls, start, settled, players: 0 });
        tiers.get(k).players++;
      }
      if (flagship) {
        if (!flag.has(p.device)) flag.set(p.device, { device: p.device, platform: p.platform, players: 0, at_level_1: 0, lite_2: 0 });
        const f = flag.get(p.device); f.players++;
        if (settled === 1) { f.at_level_1++; if (maxLite >= 2) f.lite_2++; }
      }
    }
    // The first five minutes: players whose first launch is in the period (on `version`, when asked), long enough ago.
    if (p.t0 != null && p.t0 >= from && p.t0 < to && p.t0 + SETTLE <= now && (!version || p.v0 === version)) {
      const reached = new Map();
      for (const x of all) { const k = stepKey(x); if (k) { const r = reached.get(k) || { ever: false, first: false }; r.ever = true; if (x.v != null && x.v <= inFirst) r.first = true; reached.set(k, r); } }
      const groups = [funnel.all, funnel[p.cls]].filter(Boolean);
      if (detail && p.v0) { if (!fversions.has(p.v0)) fversions.set(p.v0, { n: 0, steps: new Map() }); groups.push(fversions.get(p.v0)); }
      for (const g of groups) {
        g.n++;
        for (const [k, r] of reached) { const s = g.steps.get(k) || { key: k, players: 0, ever: 0 }; if (r.first) s.players++; s.ever++; g.steps.set(k, s); }
      }
    }
  }

  // Every step the scan knows, 0 where this group reached none of it: a step that loses everyone stays in the list.
  const steps = (g) => ({ n: g.n, steps: [...new Set([...(S.steps || []), ...g.steps.keys()])].sort(byStep).map((k) => g.steps.get(k) || { key: k, players: 0, ever: 0 }) });
  const out = {
    players: seen.size,
    load: {
      first: stat(loads.first), repeat: stat(loads.repeat), outliers,
      stopped: stopped.events, no_renderer: noRenderer.events, start_errors: startErrors.events,
      startup_deaths: done(startup),
      devices: [...byDevice.values()].filter((d) => d.all.length >= DEVICE_MIN)
        .map((d) => ({ device: d.device, class: d.class, n: d.all.length, p50: secs(quantile(d.all, 0.5)), p90: secs(quantile(d.all, 0.9)), first_p90: secs(quantile(d.first, 0.9)), repeat_p90: secs(quantile(d.repeat, 0.9)) }))
        .sort((a, b) => b.p90 - a.p90 || b.n - a.n).slice(0, LIST),
    },
    gfx: {
      launches, players: launchers.size,
      context_lost: { ...done(lost), play: lost.play, background: lost.background, loading: lost.loading },
      midplay_deaths: done(midplay), drops: done(drops), lite,
      tiers: top(tiers, (a, b) => b.players - a.players || b.start - b.settled - (a.start - a.settled)),
      flagships_low: top(flag, (a, b) => b.at_level_1 - a.at_level_1 || b.players - a.players).filter((f) => f.at_level_1 > 0),
    },
    funnel5: {
      window_secs: inFirst,
      classes: Object.fromEntries(Object.entries(funnel).map(([c, g]) => [c, steps(g)])),
      stuck: { ...done(stuck), areas: Object.fromEntries(Object.entries(areas).sort((a, b) => b[1] - a[1]).slice(0, LIST)) },
    },
    store: {
      ...store,
      errors: { ...done(errors), reasons: top(errorCodes, (a, b) => b.events - a.events).map((r) => ({ code: r.code, ...done(r) })) },
      not_ready: { events: notReady.events, players: notReady.ids.size, reasons: top(notReadyCodes, (a, b) => b.events - a.events).map((r) => ({ code: r.code, events: r.events })) },
      currency: top(new Map([...currency].filter(([, r]) => r.taps || r.bought)), (a, b) => b.taps - a.taps || b.bought - a.bought),
      shortage: cfg.shortage_event ? { event: cfg.shortage_event, ...done(short), then_tapped: thenTapped, then_bought: thenBought, left_unbought: done(left) } : null,
    },
  };
  if (detail) out.parts = parts();
  return out;

  // This view's share of the snapshot's sections, in the contract's own names (sectionsOf puts the views together).
  function parts() {
    const view = platform, vs = [...byVersion.keys()].sort((a, b) => vcmp(b, a)).slice(0, VERSIONS), kinds = ['first', 'repeat'];
    const launchVs = [...new Set([...vs, ...[...launchesBy.keys()].sort((a, b) => vcmp(b, a)).slice(0, VERSIONS)])];
    // Every failure code with its own distinct players (one player failing on two products is one player), not a
    // top-ten list of rows: the store alert asks whether a code is new, which a display list can't answer.
    const codes = (kind, m) => [...m.values()].map((r) => ({ kind, code: r.code, n: r.events, players: r.ids.size }));
    const group = (form, ver, g) => ({ platform: view, form, version: ver, players: g.n, steps: steps(g).steps.map((s) => ({ key: s.key, in_first: s.players, ever: s.ever })) });
    return {
      loads: [
        ...kinds.filter((k) => loads[k].length).map((k) => ({ platform: view, version: '*', kind: k, ...loadStat(loads[k], loadIds[k]) })),
        ...vs.flatMap((v) => { const b = byVersion.get(v); return kinds.filter((k) => b[k].length).map((k) => ({ platform: view, version: v, kind: k, ...loadStat(b[k], b.ids[k]) })); }),
      ],
      slowest: [...byDevice.values()].filter((d) => d.all.length >= DEVICE_MIN)
        .map((d) => ({ device: d.device, form: d.class, platform: d.platform, n: d.all.length, players: d.ids.size, p50: secs(quantile(d.all, 0.5)), p90: secs(quantile(d.all, 0.9)) }))
        .sort((a, b) => b.p90 - a.p90 || b.n - a.n).slice(0, LIST),
      // Every launch (Load:Ready), the ones the percentiles leave out (no time, or an outlier) too: the rates' denominator.
      launches: { n: launches, players: launchers.size, by_version: Object.fromEntries(launchVs.map((v) => [v, launchesBy.get(v) || 0])) },
      outliers, stopped: pairOf(stopped), no_start: pairOf(noStart),
      // By version: each of the newest versions launched, 0 where nothing happened, so a version compares with a count.
      startup_deaths: { ...pairOf(startup), by_version: Object.fromEntries(vs.map((v) => [v, deathsBy.get(v) || 0])) },
      context_lost: {
        play: pairOf(lostKind.play), background: pairOf(lostKind.background), loading: pairOf(lostKind.loading),
        by_version: Object.fromEntries(vs.map((v) => [v, lostBy.get(v) || { play: 0, background: 0, loading: 0 }])),
      },
      midplay_deaths: pairOf(midplay),
      lite: Object.fromEntries([...liteLevels].sort(([a], [b]) => vcmp(a, b)).map(([lv, L]) => [lv, { ...L, sticky: L.launches_after ? Math.round((L.launches_lite / L.launches_after) * 1000) / 1000 : null }])),
      levels: top(devLevels, (a, b) => b.players - a.players || a.device.localeCompare(b.device)),
      flagships_low: out.gfx.flagships_low,
      // The cohort: the view's own ('*'), and on a platform its forms and its newest versions.
      groups: [
        ...(funnel.all.n ? [group('*', '*', funnel.all)] : []),
        ...(view === 'all' ? [] : classes.filter((c) => funnel[c].n).map((c) => group(c, '*', funnel[c]))),
        ...(view === 'all' ? [] : [...fversions.keys()].sort((a, b) => vcmp(b, a)).slice(0, VERSIONS).filter((v) => fversions.get(v).n).map((v) => group('*', v, fversions.get(v)))),
      ],
      stuck: { n: stuck.events, players: stuck.ids.size, areas: out.funnel5.stuck.areas },
      funnel: { open: store.opens, tap: store.attempts, sheet: store.sheets, bought: store.bought, cancel: store.cancels, pending: store.pending, error: errors.events, not_ready: notReady.events },
      errors: [...errRows.values()].map((r) => ({ sku: r.sku, reason: r.reason, platform: r.platform, version: r.version, n: r.events, players: r.ids.size, sheet_secs_p50: secs(quantile(r.secs, 0.5)) }))
        .sort((a, b) => b.n - a.n || a.sku.localeCompare(b.sku)).slice(0, LIST),
      not_ready: top(nrRows, (a, b) => b.events - a.events || a.sku.localeCompare(b.sku)).map((r) => ({ sku: r.sku, why: r.why, platform: r.platform, n: r.events, players: r.ids.size })),
      reasons: [...codes('error', errorCodes), ...codes('not_ready', notReadyCodes)].sort((a, b) => b.n - a.n || a.code.localeCompare(b.code)).slice(0, 100).map((r) => ({ platform: view, ...r })),
      shortage: cfg.shortage_event ? {
        event: cfg.shortage_event, n: short.events, players: short.ids.size, short_p50: quantile(shortBy, 0.5),
        opens_short: store.opens_short, opens_browse: store.opens_browse, from: Object.fromEntries(Object.entries(shortFrom).sort((a, b) => b[1] - a[1]).slice(0, LIST)),
        then_tapped: thenTapped, then_bought: thenBought, left_unbought: pairOf(left),
      } : null,
    };
  }
}

/**
 * The four game_diagnostics sections from the window's blocks (measure with `detail`, one a view): figures over
 * both platforms come from `all`; rows that carry a platform (loads, groups, slowest devices, levels, flagships,
 * store errors) come from each view, so each platform keeps its own top rows.
 */
export function sectionsOf(blocks, { platforms, head, cfg, lostSplit = true }) {
  const A = blocks.all.parts, views = ['all', ...platforms], plats = platforms.filter((p) => blocks[p]);
  const each = (k) => plats.flatMap((p) => blocks[p].parts[k]);
  return {
    load: {
      ...head, loads: views.flatMap((p) => blocks[p].parts.loads),
      launches: Object.fromEntries(views.filter((p) => blocks[p]).map((p) => [p, blocks[p].parts.launches])),
      slowest: each('slowest').sort((a, b) => b.p90 - a.p90 || b.n - a.n),
      outliers: A.outliers, stopped: A.stopped, no_start: A.no_start, startup_deaths: A.startup_deaths,
    },
    graphics: {
      // lost_split false: the lookup that tells a background loss from one in play failed or was cut short, so the
      // play figure may hold background losses (server/alerts.js holds the loss rule then).
      ...head, lost_split: lostSplit, context_lost: A.context_lost, midplay_deaths: A.midplay_deaths, lite: A.lite,
      levels: each('levels').sort((a, b) => b.players - a.players), flagships_low: each('flagships_low'),
    },
    funnel: { ...head, first_secs: cfg.first_minutes * 60, first_event: cfg.first_event, groups: views.flatMap((p) => blocks[p].parts.groups), stuck: A.stuck },
    store: {
      ...head, funnel: A.funnel, by_platform: Object.fromEntries(plats.map(p => [p, blocks[p].parts.funnel])),
      errors: each('errors').sort((a, b) => b.n - a.n), not_ready: each('not_ready').sort((a, b) => b.n - a.n),
      reasons: views.filter((p) => blocks[p]).flatMap((p) => blocks[p].parts.reasons), shortage: A.shortage,
    },
  };
}

/** The step the funnel's `done` counts: config's done_step, else the deepest step half the cohort reaches in time. */
export function doneStep(block, cfg) {
  if (cfg.done_step) return cfg.done_step;
  const g = block?.funnel5?.classes?.all;
  if (!g?.n) return null;
  const half = g.steps.filter((s) => s.players * 2 >= g.n);
  return (half.length ? half[half.length - 1] : g.steps[0])?.key || null;
}

/** A period's few numbers the alerts compare. */
export function scalars(b, { classes, step }) {
  return {
    load_first: { n: b.load.first.n, p90: b.load.first.p90 },
    load_repeat: { n: b.load.repeat.n, p90: b.load.repeat.p90 },
    launches: b.gfx.launches, context_lost: b.gfx.context_lost.events,
    lite_after_loss: b.gfx.lite.after_loss, lite_sticky: b.gfx.lite.sticky,
    funnel5: Object.fromEntries(classes.map((c) => { const g = b.funnel5.classes[c]; return [c, { n: g?.n || 0, done: step ? g?.steps.find((s) => s.key === step)?.players || 0 : 0 }]; })),
    funnel5_step: step,
    store_attempts: b.store.attempts, store_errors: b.store.errors.events,
    store_reasons: Object.fromEntries(b.store.errors.reasons.map((r) => [r.code, r.events])),
  };
}

/** Everything from the rows: the fact and the snapshot rows. Pure, so the tests can feed it rows by hand. */
export function build(raw, { rules, platforms, today, now, zone, cfg, truncated = false, notes = [], onSale = null }) {
  const live = new Set(platforms), S = prepare(raw, { rules, live, steps: cfg.funnel_steps || [] }), views = ['all', ...platforms];
  const asOf = new Date(now).toISOString(), end = now + 1;
  const m = (o) => measure(S, { now, cfg, live, to: end, ...o });

  const ranges = {};
  for (const [k, n] of Object.entries(RANGES)) {
    const start = dayStart(addDays(today, -(n - 1)), zone), before = dayStart(addDays(today, -(2 * n - 1)), zone);
    ranges[k] = Object.fromEntries(views.map((p) => [p, { cur: m({ from: start, platform: p }), prev: m({ from: before, to: start, platform: p }) }]));
  }

  const watch = {}, W = cfg.window_days;
  for (const p of views) {
    const classes = classesOf(p, live), cur = m({ from: now - DAY, platform: p }), base = m({ from: now - 8 * DAY, to: now - DAY, platform: p });
    const step = doneStep(base, cfg) || doneStep(cur, cfg);
    const versions = new Set();
    for (const pl of S.who.values()) if (p === 'all' || pl.platform === p) for (const x of S.events.get(pl.id) || []) if (x.e === 'Load:Ready' && x.ver && x.t >= now - W * DAY) versions.add(x.ver);
    const [nv, ov] = [...versions].sort((a, b) => vcmp(b, a));
    let version = null;
    if (nv && ov) {
      const vc = m({ from: now - W * DAY, platform: p, version: nv }), vb = m({ from: now - W * DAY, platform: p, version: ov });
      version = { new: nv, old: ov, cur: scalars(vc, { classes, step }), base: scalars(vb, { classes, step }) };
    }
    watch[p] = { cur: scalars(cur, { classes, step }), base: scalars(base, { classes, step }), version };
  }

  // Reuse the event scan for a matched previous window. Keep only aggregates in
  // the fact, never player IDs. The history table remains the source of record.
  const windowEnding = (day, to) => {
    const from = addDays(day, 1 - W), start = dayStart(from, zone);
    const blocks = Object.fromEntries(views.map((p) => [p, m({ from: start, to, platform: p, detail: true })]));
    const head = { as_of: asOf, zone, from, to: day, window_days: W, players: blocks.all.players, excluded: S.excluded, truncated };
    const values = sectionsOf(blocks, { platforms, head, cfg, lostSplit: raw.lost_ok !== false });
    return Object.fromEntries(SECTIONS.map(k => [k, { day, value: values[k] }]));
  };
  const sections = windowEnding(today, end);
  const prev = truncated ? {} : windowEnding(addDays(today, -W), dayStart(addDays(today, 1 - W), zone));
  const snapshot = { window_days: W, sections, prev: prev.load?.value.players ? prev : {} };
  const snapshots = SECTIONS.map(section => ({ section, window_days: W, ...sections[section] }));
  const fact = {
    v: VERSION, as_of: asOf, zone, today, window_days: W, first_secs: cfg.first_minutes * 60, first_event: cfg.first_event,
    players: S.who.size, excluded: S.excluded, unlisted: [...S.unlisted].sort(), truncated, ...(notes.length ? { notes } : {}), ...(onSale ? { on_sale: onSale } : {}),
    ranges, watch, snapshot,
  };
  return { fact, snapshots, unlisted: [...S.unlisted] };
}

/**
 * The step itself: pulls, then builds. `scanDays` covers the widest range and the one before it. Returns
 * { fact: {key, value}, snapshots: [{section, window_days, day, value}] }.
 */
export async function diagnostics({ game, hogql, P, at, today, now, zone, platforms, rules, onSale }) {
  const cfg = settings(game);
  const scanDays = 2 * Math.max(cfg.window_days, ...Object.values(RANGES));
  const scan = `timestamp >= ${at(dayStart(addDays(today, -(scanDays - 1)), zone))}`;
  const raw = await pull({ hogql, P, scan, cfg, at });
  const { fact, snapshots, unlisted } = build(raw, { rules, platforms, today, now, zone, cfg, truncated: raw.truncated, notes: raw.notes, onSale });
  return { fact: { key: 'posthog.diagnostics', value: fact }, snapshots, unlisted };
}
