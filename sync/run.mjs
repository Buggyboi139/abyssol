#!/usr/bin/env node
// Pulls each source's numbers for each game into the central database.
//
//   node sync/run.mjs <what> [options]
//
//   what       hourly (listing, revenuecat, posthog, supabase_game), quick (the same without
//              the listing), daily (apple, google),
//              all, or source names separated by commas
//   --game     one game's slug (default: every game in config/games.json)
//   --days     how many days back to pull (default 3 for hourly, 10 for daily)
//   --dry-run  pull and print, write nothing (no database needed)
//   --mock     answer every outside API from sync/mock (made-up numbers, no network)
//   --force    also pull platforms that are not live
//   --strict   exit 1 if any source reports an error
//   --create-report-request   Apple: make the app's ongoing analytics report request if it has none
//
// A game or platform that is not live is skipped, and the skip is recorded so
// the dashboard can say why it has nothing to show. A day is a day in the
// reporting time zone (config/games.json, "timezone").
import fs from 'node:fs';
import { loadGames, loadZone, gameRows, livePlatforms, platformSummary, loadDotEnv } from './lib/config.mjs';
import { Store } from './lib/store.mjs';
import { dayIn } from '../server/zone.js';
import * as listing from './sources/listing.mjs';
import * as revenuecat from './sources/revenuecat.mjs';
import * as posthog from './sources/posthog.mjs';
import * as apple from './sources/apple.mjs';
import * as google from './sources/google.mjs';
import * as supabase_game from './sources/supabase_game.mjs';
import { notifyChanges } from '../server/notify.js';

// The listing goes first: it learns which version is on sale, which RevenueCat's tester rule reads.
export const SOURCES = { listing, revenuecat, posthog, apple, google, supabase_game };
// quick runs every 15 minutes between the hourly runs: the sources that change by the minute (the listing's
// iTunes calls stay hourly: Apple limits them to about 20 a minute).
export const GROUPS = { hourly: ['listing', 'revenuecat', 'posthog', 'supabase_game'], quick: ['revenuecat', 'posthog', 'supabase_game'], daily: ['apple', 'google'], all: Object.keys(SOURCES) };

/**
 * One sync pass. Returns {runs, daily, hourly}: a run per source and game, and
 * the rows written (or, with dryRun, the rows that would have been).
 */
export async function sync({ what = 'all', games = loadGames(), zone = loadZone(), only = null, days = null, dryRun = false, force = false, env = process.env, fetchImpl = fetch, queryGameDb = null, createReportRequest = false, store = null, now = Date.now(), pause, log = () => {}, say = (res) => res.message || '' } = {}) {
  const asked = new Set(what.split(',').flatMap((w) => GROUPS[w] || [w]));
  for (const n of asked) if (!SOURCES[n]) throw new Error(`Unknown source "${n}". Use ${Object.keys(GROUPS).join(', ')}, or ${Object.keys(SOURCES).join(', ')}.`);
  const names = Object.keys(SOURCES).filter((n) => asked.has(n));
  const picked = only ? games.filter((g) => g.slug === only) : games;
  if (only && !picked.length) throw new Error(`No game "${only}" in config/games.json`);
  store ||= new Store({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY, dryRun, fetchImpl });
  await store.syncGames(gameRows(games, zone));

  const cache = new Map(), receipts = [], runs = [], today = dayIn(now, zone);
  for (const game of picked) {
    const platforms = livePlatforms(game, force);
    for (const name of names) {
      let res;
      if (!platforms.length) res = { status: 'skipped', message: `No live platform (${platformSummary(game)})` };
      else {
        const span = days ?? (GROUPS.daily.includes(name) ? 10 : 3);
        const fact = (key) => store.fact(game.slug, key);
        try { res = await SOURCES[name].run({ game, env, fetchImpl, days: span, platforms, today, now, zone, cache, queryGameDb, createReportRequest, pause, fact }); }
        catch (e) { res = { status: 'error', message: e.message }; }
      }
      let wrote = 0;
      // A source may report a problem and still have rows worth keeping (write: the listing's ranks when a rating read was bad).
      if (res.status === 'ok' || res.write) {
        try {
          wrote = await store.writeMetrics(res.daily || [], res.hourly || []);
          // The diagnostics history has its own table (20261209000100_diagnostics.sql): a database without it loses
          // the history and nothing else, and the run stays ok. It goes before the facts, because the readout's
          // fact is the clock that holds the next readout off: when the rows were refused for any other reason
          // (a timeout, a 5xx), the fact says so (history: 'unsaved') and the next run tries again.
          let facts = res.facts || [];
          if (res.diagnostics?.length) {
            try { await store.writeDiagnostics(res.diagnostics.map((d) => ({ game_slug: game.slug, ...d }))); }
            catch (e) {
              res = { ...res, message: `${res.message || ''}. Diagnostics history not saved: ${e?.status ? 'HTTP ' + e.status : 'write unavailable'}. Using the latest snapshot.` };
              if (e?.status !== 404) facts = facts.map((f) => (f.key === 'posthog.diagnostics' ? { ...f, value: { ...f.value, history: 'unsaved' } } : f));
            }
          }
          if (facts.length) await store.writeFacts(facts.map((f) => ({ game_slug: game.slug, key: f.key, value: f.value })));
          receipts.push(...(res.receipts || []));
        }
        catch (e) { res = { status: 'error', message: `Pulled, but the database refused the rows: ${e.message}` }; }
      }
      runs.push({ source: name, game_slug: game.slug, status: res.status, message: res.message || '', rows: wrote });
      log(`${res.status.padEnd(7)} ${game.slug.padEnd(16)} ${name.padEnd(14)} ${say(res)}`);
    }
  }
  await store.logRuns(runs.map(({ source, game_slug, status, message }) => ({ source, game_slug, status, message })));
  // What changed goes to the phones that asked (server/notify.js). A failure here never fails the sync.
  let pushed = null;
  if (!dryRun) {
    try { pushed = await notifyChanges(env, store, { fetchImpl, receipts }); if (pushed.messages.length) log(`push    ${pushed.messages.length} change${pushed.messages.length > 1 ? 's' : ''}, ${pushed.sent} sent, ${pushed.failed} failed`); }
    catch (e) { log(`push    could not check for changes: ${e.message}`); }
  }
  return { runs, daily: store.kept.daily, hourly: store.kept.hourly, facts: store.kept.facts, diagnostics: store.kept.diagnostics, pushed };
}

function parseArgs(argv) {
  const o = { what: argv[0] && !argv[0].startsWith('--') ? argv[0] : 'all' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--game') o.only = argv[++i];
    else if (a === '--days') o.days = Math.max(1, parseInt(argv[++i], 10) || 0) || null;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--mock') o.mock = true;
    else if (a === '--force') o.force = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--create-report-request') o.createReportRequest = true;
    else if (a === '--help' || a === '-h') o.help = true;
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) { console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 17).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); return; }
  loadDotEnv();
  let games = loadGames();
  let env = process.env, fetchImpl = fetch, queryGameDb = null;
  if (o.mock) {
    const m = await import('./mock/fetch.mjs');
    const real = { SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY };
    games = m.mockGames(games);
    const fake = m.mockFetch(), dbHost = real.SUPABASE_URL ? new URL(real.SUPABASE_URL).host : null;
    env = { ...m.mockEnv(games), ...real };
    // The database is still the real (or local) one; only the outside APIs are stand-ins.
    fetchImpl = (url, opts) => (dbHost && new URL(url).host === dbHost ? fetch(url, opts) : fake(url, opts));
    queryGameDb = m.mockGameDb; o.pause = 0;
  }
  console.log(`sync ${o.what}${o.only ? ' for ' + o.only : ''}${o.dryRun ? ' (dry run: nothing is written)' : ''}${o.mock ? ' (mock APIs)' : ''}${o.force ? ' (forced: platforms that are not live too)' : ''}`);
  // In GitHub Actions the log and the run summary are public when the repository is, so a pull that worked says only
  // how many rows it wrote: the numbers (revenue, players) go to the database alone. SYNC_LOG=full prints them.
  const quiet = !!process.env.GITHUB_ACTIONS && process.env.SYNC_LOG !== 'full';
  const shown = (status, message) => {
    const m = String(message || '');
    if (!quiet) return m;
    // Error messages can contain private analytics numbers or echoed queries.
    if (status === 'error') return (m.match(/HTTP \d{3}/)?.[0] || 'Source error') + ' · see dashboard';
    if (status !== 'ok') return 'skipped';
    return (m.match(/^\d+ rows(?:, \d+ days)?/)?.[0] || 'written') +
      (m.includes('Diagnostics history not saved') ? ' · snapshot fallback' : '');
  };
  const { runs, daily, hourly, facts, diagnostics } = await sync({ ...o, games, env, fetchImpl, queryGameDb, log: (l) => console.log(l), say: (r) => shown(r.status, r.message) });

  if (o.dryRun) {
    // Totals by source, platform, and key, so a dry run shows what it read.
    const tot = new Map();
    for (const r of daily) { const k = `${r.game_slug}  ${r.source}  ${r.platform}  ${r.metric_key}`; const t = tot.get(k) || { sum: 0, n: 0 }; t.sum += r.metric_value; t.n++; tot.set(k, t); }
    console.log(`\n${daily.length} daily and ${hourly.length} hourly rows would be written. Sum over the days pulled:`);
    for (const [k, t] of [...tot].sort()) console.log(`  ${k.padEnd(74)} ${String(Math.round(t.sum * 100) / 100).padStart(10)}  (${t.n} days)`);
    if (facts.length) console.log(`\n${facts.length} facts would be written:`);
    for (const f of facts) if (f.key !== "revenuecat.purchase_history") console.log(`  ${f.game_slug}  ${f.key}  ${JSON.stringify(f.value).slice(0, process.env.SYNC_LOG === 'full' ? 100000 : 700)}`);
    if (diagnostics.length) console.log(`\n${diagnostics.length} diagnostics snapshots would be written:`);
    for (const d of diagnostics) console.log(`  ${d.game_slug}  ${d.section}  ${d.window_days}d to ${d.day}  ${JSON.stringify(d.value).slice(0, process.env.SYNC_LOG === 'full' ? 100000 : 700)}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const icon = { ok: '✅', skipped: '⏭️', error: '❌' };
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Sync ${o.what}\n\n| Game | Source | Status | Detail |\n|---|---|---|---|\n` + runs.map((r) => `| ${r.game_slug} | ${r.source} | ${icon[r.status]} ${r.status} | ${shown(r.status, r.message).replace(/\|/g, '/')} |`).join('\n') + '\n');
  }
  const bad = runs.filter((r) => r.status === 'error');
  if (bad.length) console.log(`\n${bad.length} source${bad.length > 1 ? 's' : ''} reported an error (shown on the dashboard's sync badges).`);
  if (o.strict && bad.length) process.exit(1);
}

const direct = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (direct) main().catch((e) => { console.error('sync failed:', e.message); process.exit(1); });
