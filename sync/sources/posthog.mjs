// PostHog Query API (HogQL): daily and weekly active users, sessions, new
// users, session length, play time a day (play_secs), day 1 to day 30 retention, the first-steps and store funnels, unclean
// exits, errors, load times, where the graphics level settled, the last 48
// hours by the hour, and what the last day's players did, told in a few lines
// each. A day is a day in the reporting time zone (config/games.json,
// "timezone"), as for the other live events. Fact posthog.gfx: for each of
// the dashboard's ranges, how many different players last settled on each
// graphics level (the daily gfx_level rows count a player again every day).
// Daily counters beside the funnels: load_stopped, help_stuck (and help_stuck:<area>), shortage (the
// configured posthog.diagnostics.shortage_event), store_error:<product>, store_notready:<why>,
// store_open_short, gfx_lite:<1|2>. Once an hour, the diagnostics readout (rows for game_diagnostics, which
// the dashboard's panels and regressions read, and the fact posthog.diagnostics; sync/sources/posthog_diag.mjs).
//
// What the game must send for this to fill in (README.md, PostHog events):
//   - event names as the game's analytics ids: FTUE:01_Loaded, Load:Ready, Store:Tap:<product>,
//     Session:UncleanExit:<Loading|Playing>, Gfx:Level:<1-6>, App:Error; for the diagnostics also Load:ContextLost[:Back|:Front],
//     Load:Stopped, Gfx:Lite:<n> (value 0: lite by model), Device:Screen:<w>x<h>_<dpr>, Help:Stuck:<area>,
//     Store:Error:<product>, Store:NotReady:<product>:<why>, Shop:Open:<from>:<short|browse>:<store state>
//   - a `platform` property of ios or android (PostHog's own $os is the fallback)
// Needs <PREFIX>_POSTHOG_PROJECT_ID and a personal key (query:read): the shared POSTHOG_PERSONAL_API_KEY, scoped to
// every game's project, or <PREFIX>_POSTHOG_PERSONAL_API_KEY for a game whose project is in another PostHog account.
import { Rows, getJson, addDays, dateRange, keyPart, DAY, RANGES } from '../lib/util.mjs';
import { ownEnv, sharedEnv } from '../lib/env.mjs';
import { dayStart, REPORT_ZONE } from '../../server/zone.js';
import { activeWindows } from '../lib/active.mjs';
import { summarizeEvents } from '../lib/playtime.mjs';
import { tell } from '../lib/stories.mjs';
import { platformOf, vcmp, verdict, platformFrom, modelOf, ms, clean } from '../lib/players.mjs';
import { diagnostics, EVERY, cursorOf } from './posthog_diag.mjs';

export const source = 'posthog';
const RETENTION_DAYS = [1, 3, 7, 14, 30];
const STORY_PLAYERS = 40, HOUR = 3600000;
// One name a step across the games: Chillwater Lake says Store:Open, Store:Buy and Store:Fail where Pearl Tide says
// Shop:Open, Store:Tap and Store:Error.
const STORE_STEP = { Buy: 'Tap', Fail: 'Error' };
const COHORT_DAYS = 30, ROW_CAP = 5000;

export async function run(ctx) {
  const { game, env, fetchImpl, days, platforms, today, now, zone = REPORT_ZONE } = ctx;
  const key = sharedEnv(env, game, 'POSTHOG_PERSONAL_API_KEY'), project = ownEnv(env, game, 'POSTHOG_PROJECT_ID');
  if (!key || !project) return { status: 'skipped', message: `Not connected: set POSTHOG_PERSONAL_API_KEY and ${game.env_prefix}_POSTHOG_PROJECT_ID` };
  const host = (sharedEnv(env, game, 'POSTHOG_HOST') || 'https://us.posthog.com').replace(/\/+$/, '');
  const prop = game.posthog?.platform_property || 'platform', errorEvent = game.posthog?.error_event || 'App:Error';
  const shortageEvent = game.posthog?.diagnostics?.shortage_event || null;
  if (!/^[A-Za-z0-9_$]+$/.test(prop) || /['\\]/.test(errorEvent) || /['\\]/.test(shortageEvent || '')) return { status: 'error', message: 'config/games.json: posthog.platform_property or error_event has characters a query cannot hold' };
  if (!/^[A-Za-z0-9_+\-/]+$/.test(zone)) return { status: 'error', message: 'config/games.json: timezone has characters a query cannot hold' };

  const hogql = async (query) => {
    const j = await getJson(fetchImpl, `${host}/api/projects/${encodeURIComponent(project)}/query/`, {
      method: 'POST', timeout: 60000,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query }, name: 'abyssol-sync' }),
    });
    const cols = j.columns || [];
    return (j.results || []).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
  };

  const from = addDays(today, -days), end = addDays(today, 1), dates = dateRange(from, today);
  const P = `lower(coalesce(toString(properties.${prop}), toString(properties.$os), ''))`;
  const D = `toDate(toTimeZone(timestamp, '${zone}'))`; // the reporting zone's day
  const PF = `multiIf(${P} = 'mac os x' or ${P} like 'ios%' or ${P} like 'iphone%' or ${P} like 'ipad%', 'ios', ${P} like 'android%', 'android', 'other')`;
  const at = (t) => `toDateTime('${new Date(t).toISOString().slice(0, 19).replace('T', ' ')}', 'UTC')`;
  const span = (a, b) => `timestamp >= ${at(dayStart(a, zone))} and timestamp < ${at(dayStart(b, zone))}`;
  const day = (v) => String(v).slice(0, 10);

  const rows = new Rows(game.slug, source), facts = [];
  const live = new Set(platforms);
  const put = (raw, date, k, v) => { const p = platformOf(raw); if (!live.has(p)) return; rows.add(p, date, k, +v || 0); rows.add('all', date, k, +v || 0); };
  const zero = (keys, ds = dates) => { for (const d of ds) for (const p of [...platforms, 'all']) for (const k of keys) rows.add(p, d, k, 0); };
  // okCount counts steps that read PostHog and worked; a step that had nothing to do (the throttled diagnostics) is
  // neither, so a PostHog that refuses every query can't pass as ok on a skip alone.
  const failed = [], skipped = []; let okCount = 0;
  // Who is a player (sync/lib/players.mjs): the owner's devices (<PREFIX>_POSTHOG_EXCLUDE), the reviewers' cities, and
  // when each version went on sale. iOS's newest version comes from the listing when config/games.json doesn't have it
  // yet, so a release counts within the hour without a commit; config wins. Android's stays in config.
  const C = game.posthog?.cohorts || {};
  const listed = new Set(ownEnv(env, game, 'POSTHOG_EXCLUDE').split(/[\s,]+/).filter(Boolean)), cities = C.review_cities || {};
  const onSale = Object.fromEntries(Object.entries(C.on_sale || {}).filter(([p]) => p !== '_').map(([p, v]) => [p, { ...v }]));
  if (live.has('ios') && ctx.fact) {
    try { const l = await ctx.fact('listing.ios'); if (l?.version && l.version_released && !onSale.ios?.[l.version]) onSale.ios = { ...(onSale.ios || {}), [l.version]: l.version_released }; }
    catch { /* config alone */ }
  }
  const rules = { listed, onSale, cities, decisions: new Map() }, unlisted = new Set();
  const SKIP = Symbol('skip');
  const step = async (name, fn) => { try { if ((await fn()) === SKIP) skipped.push(name); else okCount++; } catch (e) { failed.push(`${name}: ${e.message}`); } };

  // Exact-day cohorts (fact posthog.cohorts): every player who sent the first-launch event, by the day of it (day 0)
  // in the cohort zone, the version and platform they started on, and the later days (1 to 30) they were seen on that
  // exact calendar day. Nothing between is filled in: seen on day 0 and day 7 is day 7 alone. The server counts day N
  // only for players whose day N had ended by `today`. A row is [platform, day 0, version, [days seen]]: no ids.
  // Left out: App Review, TestFlight and pre-launch-report installs (a start before the version went on sale, or a city
  // that is the reviewers'), a version with no on-sale time that is newer or older than every one listed (unlisted:
  // the run's message names it), emulators, and the devices <PREFIX>_POSTHOG_EXCLUDE lists (the owner's and
  // household's analytics ids, comma-separated). Players seen with no first-launch event started before PostHog:
  // included in activity with the same device checks, never assigned a made-up day 0.
  // A stable keyset avoids the API's OFFSET restriction. Never commit a partial
  // page set. Exclusions also constrain daily, session, funnel and story queries.
  const quote = x => "'" + String(x).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
  const rejected = [];
  let eligible;
  await step('cohorts', async () => {
    const first = C.first_event || 'FTUE:01_Loaded';
    if (/['\\]/.test(first)) throw new Error('config/games.json: posthog.cohorts has characters a query cannot hold');
    const F = `event = '${first}'`;
    // Pair the earliest known build with its own timestamp for installs
    // without a first-launch event. Never compare an upgrade to an older visit.
    const versioned = "notEmpty(coalesce(toString(properties.app_version), ''))";
    const earliest = `minIf(timestamp, ${versioned}) as seen_from, argMinIf(toString(properties.app_version), timestamp, ${versioned}) as seen_version`;
    const latest = ['ios', 'android'].map(p => `maxIf(timestamp, ${PF} = '${p}') as last_${p}`).join(', ');
    const r = [];
    let cursor = null;
    for (;;) {
      const page = await hogql(`select distinct_id as id, countIf(${F}) as f, minIf(timestamp, ${F}) as t0, toString(toDate(toTimeZone(minIf(timestamp, ${F}), '${zone}'))) as d0, argMinIf(toString(properties.app_version), timestamp, ${F}) as v, argMinIf(${P}, timestamp, ${F}) as plat, argMinIf(toString(properties.$os), timestamp, ${F}) as os, argMinIf(toString(properties.$raw_user_agent), timestamp, ${F}) as ua, argMinIf(toString(properties.$geoip_city_name), timestamp, ${F}) as city, argMax(${P}, timestamp) as recent_plat, argMax(toString(properties.$os), timestamp) as recent_os, argMax(toString(properties.app_version), timestamp) as recent_v, argMax(toString(properties.$raw_user_agent), timestamp) as recent_ua, argMax(toString(properties.$geoip_city_name), timestamp) as recent_city, argMax(toString(properties.device_model), timestamp) as model, argMaxIf(event, timestamp, event like 'Device:Model:%') as model_ev, ${earliest}, ${latest}, arrayMap(x -> toString(x), groupUniqArray(${D})) as days from events where ${cursor == null ? '' : 'distinct_id > ' + quote(cursor) + ' and '}timestamp < ${at(now)} group by distinct_id order by distinct_id limit ${ROW_CAP}`);
      r.push(...page);
      if (page.length < ROW_CAP) break;
      const next = page.at(-1).id;
      if (!next || next === cursor) throw new Error('Cohort cursor failed to advance');
      cursor = next;
    }
    const excluded = { review: 0, unlisted: 0, emulator: 0, listed: 0, no_day0: 0 }, players = [];
    const span = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
    const activity = [];
    for (const x of r) {
      const started = +x.f > 0;
      const evidence = k => (started && clean(x[k])) || clean(x['recent_' + k]) || clean(x[k]);
      const p = platformFrom(evidence('plat'), evidence('os'));
      const seenVersion = !started && clean(x.seen_version);
      const v = seenVersion || evidence('v'), t0 = started ? ms(x.t0) : seenVersion ? ms(x.seen_from) : undefined;
      const why = live.has(p) ? verdict({ id: x.id, platform: p, version: v, t0, ua: evidence('ua'), model: clean(x.model) || modelOf(x.model_ev), city: evidence('city') }, rules) : 'inactive';
      rules.decisions.set(String(x.id), { why, platform: p, version: v });
      activity.push({ last_ios: x.last_ios, last_android: x.last_android, reason: why, started, platform: p, version: v });
      if (why !== 'player') {
        rejected.push(x.id);
        if (why !== 'inactive') excluded[why]++;
        if (why === 'unlisted') unlisted.add(`${p === 'ios' ? 'iOS' : 'Android'} ${v}`);
        continue;
      }
      if (!started) { excluded.no_day0++; continue; }
      const d0 = day(x.d0), seen = [...new Set((x.days || []).map((d) => span(d0, day(d))).filter((n) => n > 0 && n <= COHORT_DAYS))].sort((a, b) => a - b);
      players.push([p, d0, v, seen]);
    }
    facts.push({ key: 'posthog.players', value: activeWindows(activity, { today, zone, now, platforms }) });
    eligible = rejected.length ? `distinct_id not in (${rejected.map(quote).join(", ")})` : "1 = 1";
    players.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : vcmp(a[2], b[2])));
    facts.push({ key: 'posthog.cohorts', value: { as_of: new Date(now).toISOString(), zone, today, first_event: first, excluded, on_sale: onSale, truncated: false, players } });
  });

  if (!eligible) return { status: 'error', message: failed.join('; ') };

  // Verify each rolling count independently. Group on the store and on 'all'
  // so an ID that appears in both stores only counts once in the combined view.
  await step('players', async () => {
    const snapshot = facts.find(f => f.key === 'posthog.players').value;
    const windows = Object.entries(RANGES);
    const since = n => at(dayStart(addDays(today, 1 - n), zone));
    const counts = windows.map(([k, n]) => `countIf(last_seen >= ${since(n)}) as n_${k}`).join(', ');
    const stores = platforms.map(quote).join(', ');
    const check = await hogql(`/* active check */ select p, ${counts} from (select distinct_id, arrayJoin([${PF}, 'all']) as p, max(timestamp) as last_seen from events where ${eligible} and ${PF} in (${stores}) and timestamp >= ${since(Math.max(...Object.values(RANGES)))} and timestamp < ${at(now)} group by distinct_id, p) group by p limit 10`);
    const totals = new Map(check.map(x => [x.p, x]));
    let mismatch = false;
    for (const [k] of windows) for (const p of ['all', ...platforms]) {
      const bucket = snapshot.coverage[k][p];
      bucket.verified = snapshot.ranges[k][p] === Number(totals.get(p)?.['n_' + k] ?? 0);
      if (!bucket.verified) mismatch = true;
    }
    if (mismatch) throw new Error('Active counts differ from the PostHog cross-check');
  });

  // Daily active users and sessions. A session is PostHog's $session_id, or,
  // where the SDK sends none, a launch (Load:Ready, which both games send once
  // a launch; else Session:Open:* or FTUE:01_Loaded). With them: how long the
  // launches took, and how many lost the graphics context or fell back to lite graphics.
  await step('actives', async () => {
    const r = await hogql(`select ${D} as day, ${P} as platform, uniq(distinct_id) as users, uniq(properties.$session_id) as sessions, countIf(event = 'Load:Ready') as loads, countIf(event like 'Session:Open:%' or event = 'FTUE:01_Loaded') as opens, sumIf(toFloat(properties.value), event = 'Load:Ready') as load_secs, countIf(event like 'Load:ContextLost%') as lost, uniqIf(distinct_id, event like 'Gfx:Lite:%') as lite from events where ${eligible} and ${span(from, end)} group by day, platform order by day limit 50000`);
    zero(['dau', 'sessions', 'loads', 'load_secs', 'context_lost', 'gfx_lite']);
    for (const x of r) {
      const d = day(x.day);
      put(x.platform, d, 'dau', x.users); put(x.platform, d, 'sessions', Math.max(+x.sessions || 0, +x.loads || 0, +x.opens || 0));
      put(x.platform, d, 'loads', x.loads); put(x.platform, d, 'load_secs', x.load_secs); put(x.platform, d, 'context_lost', x.lost); put(x.platform, d, 'gfx_lite', x.lite);
    }
  });

  // Play time: each PostHog session ($session_id) from its first event to its last, added up on the day it began
  // (play_secs). Over the day's dau it is Google Play's average app usage time per daily active user.
  await step('play_time', async () => {
    // A day before the window, so a session that began just before it is whole and left out, not cut short.
    const r = await hogql(`select toDate(toTimeZone(start, '${zone}')) as day, platform, sum(secs) as secs from (select toString(properties.$session_id) as sid, any(${PF}) as platform, dateDiff('second', min(timestamp), max(timestamp)) as secs, min(timestamp) as start from events where ${eligible} and ${span(addDays(from, -1), end)} and toString(properties.$session_id) != '' group by sid having start >= ${at(dayStart(from, zone))}) group by day, platform limit 50000`);
    zero(['play_secs']);
    for (const x of r) put(x.platform, day(x.day), 'play_secs', x.secs);
  });

  // Weekly active users: everyone seen in the seven days ending on each day.
  await step('wau', async () => {
    const r = await hogql(`select addDays(day, arrayJoin(range(7))) as wday, platform, uniq(distinct_id) as users from (select ${D} as day, distinct_id, ${P} as platform from events where ${eligible} and ${span(addDays(from, -6), end)} group by day, distinct_id, platform) group by wday, platform having wday >= toDate('${from}') and wday <= toDate('${today}') limit 50000`);
    zero(['wau']);
    for (const x of r) put(x.platform, day(x.wday), 'wau', x.users);
  });

  // New users by first day (any event), and how many of each day's came back 1, 3, 7, 14, and 30 days on. The
  // dashboard's retention reads the exact-day cohorts below instead; these rows stay for the new-player counts.
  await step('retention', async () => {
    const cohortFrom = addDays(today, -Math.max(days, 31));
    const back = RETENTION_DAYS.map((n) => `countIf(has(days, addDays(first_day, ${n}))) as d${n}`).join(', ');
    const r = await hogql(`select first_day, platform, count() as cohort, ${back} from (select distinct_id, min(${D}) as first_day, groupUniqArray(${D}) as days, any(${P}) as platform from events where ${eligible} group by distinct_id) where first_day >= toDate('${cohortFrom}') and first_day <= toDate('${today}') group by first_day, platform limit 50000`);
    zero(['new_users', ...RETENTION_DAYS.map((n) => `retained_d${n}`)], dateRange(cohortFrom, today));
    for (const x of r) { put(x.platform, day(x.first_day), 'new_users', x.cohort); for (const n of RETENTION_DAYS) put(x.platform, day(x.first_day), `retained_d${n}`, x[`d${n}`]); }
  });

  // The funnels and the trouble counters, from the game's own event ids. Beside them: store errors by product and
  // not-ready by why, launches stopped after three losses, players stuck, Lite launches by Lite level, and the shop
  // opened for something the player couldn't afford.
  await step('events', async () => {
    const r = await hogql(`select ${D} as day, ${P} as platform, event, count() as n, uniq(distinct_id) as users from events where ${eligible} and ${span(from, end)} and (event like 'FTUE:%' or event like 'Store:%' or event like 'Shop:Open%' or event like 'Session:UncleanExit%' or event = '${errorEvent}' or event like 'Gfx:Level:%' or event like 'Gfx:Lite:%' or event = 'Load:Stopped' or event like 'Help:Stuck:%'${shortageEvent ? ` or event = '${shortageEvent}'` : ''}) group by day, platform, event limit 50000`);
    zero(['unclean_exits', 'app_errors', 'load_stopped', 'help_stuck', ...(shortageEvent ? ['shortage'] : [])]);
    for (const x of r) {
      const d = day(x.day), parts = String(x.event).split(':');
      if (parts[0] === 'FTUE') { if (parts[1] && parts[1] !== 'Start') put(x.platform, d, `ftue:${keyPart(parts[1])}`, x.users); }
      else if (parts[0] === 'Store') {
        const stepName = STORE_STEP[parts[1]] || parts[1];
        if (parts[1]) put(x.platform, d, `store:${keyPart(stepName)}`, x.n);
        if (stepName === 'Error' && parts[2]) put(x.platform, d, `store_error:${keyPart(parts[2])}`, x.n);
        if (stepName === 'NotReady') put(x.platform, d, `store_notready:${keyPart(parts[3] || 'unknown')}`, x.n);
      }
      else if (parts[0] === 'Shop') { put(x.platform, d, 'store:Open', x.n); if (parts[3] === 'short') put(x.platform, d, 'store_open_short', x.n); }
      else if (parts[0] === 'Session') { put(x.platform, d, 'unclean_exits', x.n); if (parts[2]) put(x.platform, d, `unclean_exit:${keyPart(parts[2])}`, x.n); }
      // Gfx:Level:<n> and Gfx:Lite:<n> share a first part: a Lite launch is never a graphics level.
      else if (parts[0] === 'Gfx' && parts[1] === 'Level') { if (parts[2]) put(x.platform, d, `gfx_level:${keyPart(parts[2])}`, x.users); }
      else if (parts[0] === 'Gfx' && parts[1] === 'Lite') { if (parts[2]) put(x.platform, d, `gfx_lite:${keyPart(parts[2])}`, x.users); }
      else if (x.event === 'Load:Stopped') put(x.platform, d, 'load_stopped', x.n);
      else if (parts[0] === 'Help') { put(x.platform, d, 'help_stuck', x.n); if (parts[2]) put(x.platform, d, `help_stuck:${keyPart(parts[2])}`, x.n); }
      else if (shortageEvent && x.event === shortageEvent) put(x.platform, d, 'shortage', x.n);
      else if (x.event === errorEvent) put(x.platform, d, 'app_errors', x.n);
    }
    // A historical re-pull can move the only event of its kind to a new
    // date. Replace the old count too, but only after a successful query.
    const breakdowns = rows.daily.filter(r => r.metric_key.includes(':') || r.metric_key === 'store_open_short');
    for (const p of [...platforms, 'all']) {
      const keys = new Set(breakdowns.filter(r => r.platform === p).map(r => r.metric_key));
      for (const k of keys) for (const d of dates) rows.add(p, d, k, 0);
    }
  });

  // Graphics level, each player once: where a player last settled in each of the dashboard's ranges. A day's
  // gfx_level row counts that day's players, so adding 30 of them counts someone who plays daily 30 times.
  await step('gfx', async () => {
    const ranges = {};
    for (const [k, n] of Object.entries(RANGES)) {
      const r = await hogql(`select platform, gfx_level, count() as players from (select distinct_id, any(${P}) as platform, argMax(event, timestamp) as gfx_level from events where ${eligible} and timestamp >= ${at(dayStart(addDays(today, -(n - 1)), zone))} and event like 'Gfx:Level:%' group by distinct_id) group by platform, gfx_level limit 1000`);
      const out = { all: {}, ...Object.fromEntries(platforms.map((p) => [p, {}])) };
      for (const x of r) {
        const p = platformOf(x.platform), level = String(x.gfx_level).split(':')[2];
        if (!live.has(p) || !level) continue;
        for (const o of [out[p], out.all]) o[keyPart(level)] = (o[keyPart(level)] || 0) + (+x.players || 0);
      }
      ranges[k] = out;
    }
    facts.push({ key: 'posthog.gfx', value: { as_of: new Date(now).toISOString(), zone, today, ranges } });
  });

  // Session length: each PostHog session ($session_id) from its first event to its last, counted in the range its
  // start falls in, for each of the dashboard's ranges and live platform: how many, the average and the median, in
  // seconds (a median can't be added up from days, so it's worked out here for each range). posthog-js
  // ends a session after 30 minutes without an event, so a shorter stay in the background counts as play.
  await step('session_length', async () => {
    const starts = Object.entries(RANGES).map(([k, n]) => [k, at(dayStart(addDays(today, -(n - 1)), zone))]), widest = Math.max(...Object.values(RANGES));
    const cols = starts.map(([k, a]) => `countIf(start >= ${a}) as n_${k}, avgIf(secs, start >= ${a}) as avg_${k}, quantileExact(0.5)(if(start >= ${a}, secs, null)) as med_${k}`).join(', ');
    // A day before the widest range, so a session that began just before it is whole and left out, not cut short.
    const r = await hogql(`select arrayJoin([platform, 'all']) as p, ${cols} from (select toString(properties.$session_id) as sid, any(${PF}) as platform, dateDiff('second', min(timestamp), max(timestamp)) as secs, min(timestamp) as start from events where ${eligible} and timestamp >= ${at(dayStart(addDays(today, -widest), zone))} and toString(properties.$session_id) != '' group by sid having start >= ${at(dayStart(addDays(today, -(widest - 1)), zone))} and platform in (${[...live].map((p) => `'${p}'`).join(', ') || "''"})) group by p limit 100`);
    const ranges = {};
    for (const [k] of starts) {
      ranges[k] = {};
      for (const x of r) {
        const n = +x[`n_${k}`] || 0;
        ranges[k][x.p] = n ? { sessions: n, avg_secs: +x[`avg_${k}`] || 0, median_secs: +x[`med_${k}`] || 0 } : { sessions: 0, avg_secs: null, median_secs: null };
      }
    }
    facts.push({ key: 'posthog.sessions', value: { as_of: new Date(now).toISOString(), zone, today, ranges } });
  });

  // The last 48 hours, by the hour: who was playing, and who was seen for the first time.
  const hourStart = Math.floor(now / HOUR) * HOUR - 47 * HOUR;
  const hourOf = (v) => new Date(ms(v)).toISOString();
  await step('hourly', async () => {
    const r = await hogql(`select toStartOfHour(timestamp) as hour, ${P} as platform, uniq(distinct_id) as users, count() as n from events where ${eligible} and timestamp >= ${at(hourStart)} group by hour, platform limit 50000`);
    for (let t = hourStart; t <= now; t += HOUR) for (const p of [...platforms, 'all']) { const h = new Date(t).toISOString(); rows.addHour(p, h, 'active_users', 0); rows.addHour(p, h, 'new_users', 0); }
    for (const x of r) {
      const p = platformOf(x.platform); if (!live.has(p)) continue;
      for (const q of [p, 'all']) { rows.addHour(q, hourOf(x.hour), 'active_users', +x.users || 0); rows.addHour(q, hourOf(x.hour), 'events', +x.n || 0); }
    }
    const f = await hogql(`select toStartOfHour(first) as hour, platform, count() as n from (select distinct_id, min(timestamp) as first, any(${P}) as platform from events where ${eligible} group by distinct_id) where first >= ${at(hourStart)} group by hour, platform limit 50000`);
    for (const x of f) { const p = platformOf(x.platform); if (live.has(p)) for (const q of [p, 'all']) rows.addHour(q, hourOf(x.hour), 'new_users', +x.n || 0); }
  });

  // Right now: today in the reporting zone and the last 24 hours.
  const todayStart = dayStart(today, zone), dayAgo = now - DAY;
  await step('live', async () => {
    const A = at(dayAgo), T = at(todayStart);
    const r = await hogql(`select platform, countIf(last >= ${A}) as active24, countIf(last >= ${A} and first >= ${A}) as new24, countIf(last >= ${A} and first < ${A}) as back24, sumIf(bought, last >= ${A}) as bought24, countIf(last >= ${T}) as active, countIf(first >= ${T}) as fresh, countIf(last >= ${T} and first < ${T}) as back, count() as everyone from (select distinct_id, min(timestamp) as first, max(timestamp) as last, any(${P}) as platform, countIf(event like 'Store:Bought%' and timestamp >= ${A}) as bought from events where ${eligible} group by distinct_id) group by platform limit 100`);
    const blank = () => ({ today: { date: today, new: 0, active: 0, returning: 0 }, last24h: { new: 0, active: 0, returning: 0, purchases: 0 }, players: 0 });
    const out = { all: blank(), ...Object.fromEntries(platforms.map((p) => [p, blank()])) };
    for (const x of r) {
      const p = platformOf(x.platform); if (!live.has(p)) continue;
      for (const o of [out[p], out.all]) {
        o.today.new += +x.fresh || 0; o.today.active += +x.active || 0; o.today.returning += +x.back || 0;
        o.last24h.new += +x.new24 || 0; o.last24h.active += +x.active24 || 0; o.last24h.returning += +x.back24 || 0; o.last24h.purchases += +x.bought24 || 0;
        o.players += +x.everyone || 0;
      }
    }
    facts.push({ key: 'posthog.live', value: { as_of: new Date(now).toISOString(), zone, day_started: new Date(todayStart).toISOString(), ...out } });
  });

  // What the last day's players did, the most recent first.
  await step('stories', async () => {
    const A = at(dayAgo), B = at(now);
    const who = `select distinct_id from events where ${eligible} and timestamp >= ${A} and timestamp < ${B} group by distinct_id order by max(timestamp) desc, distinct_id limit ${STORY_PLAYERS}`;
    const seen = await hogql(`select distinct_id, min(timestamp) as first, max(timestamp) as last, argMax(${PF}, timestamp) as platform, argMax(toString(properties.app_version), timestamp) as version, argMax(toString(properties.$geoip_country_code), timestamp) as country from events where timestamp < ${B} and distinct_id in (${who}) group by distinct_id limit ${STORY_PLAYERS}`);
    // Pin the same players for every page. Only summaries go to the database.
    const events = new Map(seen.map(s => [s.distinct_id, []]));
    if (events.size) {
      const ids = [...events.keys()].map(quote).join(', ');
      let after = '';
      for (let page = 0; ; page++) {
        if (page >= 10) throw new Error('Story event limit reached. Previous snapshot retained.');
        const batch = await hogql(`/* stories */ select distinct_id, event, timestamp as ts, toUnixTimestamp64Micro(timestamp) as tus, toString(uuid) as uid, toString(properties.$session_id) as sid, toFloat(properties.value) as amount, toString(properties.chapter) as chapter from events where timestamp >= ${A} and timestamp < ${B} and distinct_id in (${ids}) ${after} order by timestamp desc, uuid desc limit ${ROW_CAP}`);
        for (const e of batch) events.get(e.distinct_id)?.push(e);
        if (batch.length < ROW_CAP) break;
        const { tus, uid } = cursorOf(batch.at(-1));
        after = `and (toUnixTimestamp64Micro(timestamp) < ${tus} or (toUnixTimestamp64Micro(timestamp) = ${tus} and uuid < toUUID('${uid}')))`;
      }
    }
    const players = seen.map(s => ({
      id: s.distinct_id, platform: platformOf(s.platform), version: clean(s.version), country: clean(s.country),
      first: ms(s.first), last: ms(s.last), ...summarizeEvents(events.get(s.distinct_id), dayAgo),
    }))
      .filter((p) => live.has(p.platform) && p.last >= dayAgo).sort((a, b) => b.last - a.last).slice(0, STORY_PLAYERS);
    facts.push({ key: 'posthog.stories', value: { as_of: new Date(now).toISOString(), since: new Date(dayAgo).toISOString(), limit: STORY_PLAYERS, players: players.map((p) => tell(p, dayAgo)) } });
  });

  // The diagnostics readout, once an hour at most: its fact's as_of is the clock. Its snapshot rows go to their own
  // table, which sync/run.mjs writes apart from the rest, so a database without that table loses only them. A
  // readout whose rows the database refused for a passing reason (history: 'unsaved', set by sync/run.mjs) holds
  // nothing off: the next run reads and writes it again.
  let diag = [];
  await step('diagnostics', async () => {
    const last = ctx.fact ? await ctx.fact('posthog.diagnostics').catch(() => null) : null;
    if (last?.snapshot?.sections && last.as_of && last.history !== 'unsaved' && last.zone === zone && last.today === today && now - Date.parse(last.as_of) < EVERY) return SKIP;
    const out = await diagnostics({ game, hogql, P, at, today, now, zone, platforms, rules, onSale });
    facts.push(out.fact); diag = out.snapshots;
    for (const v of out.unlisted) unlisted.add(v);
  });

  if (!okCount) return { status: 'error', message: failed.join('; ') };
  const daily = rows.daily, hourly = rows.hourly;
  const dau = daily.filter((r) => r.platform === 'all' && r.metric_key === 'dau');
  const avg = dau.length ? dau.reduce((a, r) => a + r.metric_value, 0) / dau.length : 0;
  const lag = unlisted.size ? `. No on-sale time for ${[...unlisted].join(', ')}: its players are left out (config/games.json, posthog.cohorts.on_sale)` : '';
  const incomplete = failed.some(x => /^(actives|play_time|session_length|players|retention|stories|diagnostics):/.test(x));
  return { status: incomplete ? 'error' : 'ok', write: incomplete, daily, hourly, facts, diagnostics: diag, message: `${daily.length + hourly.length} rows, ${days} days: ${avg.toFixed(1)} average DAU${lag}${failed.length ? '. Failed: ' + failed.join('; ') : ''}` };
}
