// Turns what changed (dashboard_push_changes) into notifications and sends
// them to every device that asked for that kind. Shared by the hourly sync
// (Bun) and the RevenueCat webhook (Cloudflare), through any object with
// rpc(fn, args), the shape of both server/db.js and the sync's Store.
import config from '../config/games.json';
import { vapidOf, sendPush } from './webpush.js';
import { evaluate, transitions, worst } from './alerts.js';
import { windowOf } from './diagnostics.js';

export const KINDS = [
  ['players', 'New players', 'Someone opens a game for the first time (PostHog, within the hour).'],
  ['downloads', 'Store downloads', 'The App Store and Google Play report downloads (a day or two late).'],
  ['sales', 'Sales', 'A purchase, within seconds with the RevenueCat webhook, else within the hour.'],
  ['reviews', 'Ratings and reviews', 'A new App Store rating or written review.'],
  ['sync', 'Sync problems', 'A source stops syncing, and when it works again.'],
  ['alerts', 'Regressions', 'Load time, graphics, the first minutes or the store gets worse than the two weeks before or the version before, and when it recovers.'],
];
// The database keeps only the kinds its dashboard_push_subscribe lists. Until 20261209000200_alerts.sql adds 'alerts'
// there, no device can hold it, and a device that asked for sync problems hears about regressions too.
const STAND_IN = { alerts: 'sync' };
// Where each game's firing regressions are kept between rounds (game_facts), so each is told once each way.
export const ALERT_STATE = 'alerts.state';

const PLAT = { ios: 'iOS', android: 'Android' };
const SOURCE = { revenuecat: 'RevenueCat', posthog: 'PostHog', apple: 'App Store Connect', google: 'Google Play', listing: 'the store listing', supabase_game: "the game's database" };
const whole = (v) => Math.round(Number(v) || 0);
const num = (v) => whole(v).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${num(n)} ${whole(n) === 1 ? one : many}`;
const money = (v) => `$${(Math.round((Number(v) || 0) * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const stars = (n) => '★'.repeat(Math.max(0, Math.min(5, whole(n)))) + '☆'.repeat(Math.max(0, 5 - Math.min(5, whole(n))));
// "2 Android, 1 iOS": how a rise splits over the platforms, largest first.
const split = (rows) => rows.filter((r) => whole(r.delta) > 0).sort((a, b) => b.delta - a.delta).map((r) => `${num(r.delta)} ${PLAT[r.platform]}`).join(', ');
// The whole game's count for today or all time (every platform, both stores), as the database gives it.
const total = (rows, key) => { const g = rows.find((r) => r[`game_${key === 'now' ? 'total' : 'today'}`] != null); return g ? Number(g[`game_${key === 'now' ? 'total' : 'today'}`]) : rows.reduce((n, r) => n + Number(r[key] || 0), 0); };
// A store's report day, "Wed, Nov 26" (a date with no time: read as UTC).
const day = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
// Only an https picture from Apple's own image servers goes out as the notification's picture.
const iconOf = (rows) => { const u = rows.find((r) => r.icon)?.icon; return typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\.mzstatic\.com\//.test(u) ? u : null; };
const line = (...parts) => parts.filter(Boolean).join(' · ');

/**
 * The notifications for a list of changes: one per game and kind.
 * `sale` is the webhook's own sale, so its product can be named.
 */
export function messages(changes, { sale } = {}) {
  const groups = new Map();
  for (const c of changes || []) {
    const key = `${c.game_slug}|${c.kind}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const out = [];
  for (const [key, rows] of groups) {
    const [slug, kind] = key.split('|'), game = rows[0].game, url = `/#/game/${slug}`;
    const of = (metric) => rows.filter((r) => r.metric === metric);
    const sum = (metric) => of(metric).reduce((n, r) => n + Number(r.delta || 0), 0);
    let title = null, body = null;
    if (kind === 'players') {
      const n = whole(sum('new_users')), r = of('new_users');
      if (n > 0) {
        title = `${game}: ${plural(n, 'new player')}`;
        body = line(split(r), total(r, 'today') > 0 ? `${num(total(r, 'today'))} today` : null, `${num(total(r, 'now'))} all time`);
      }
    } else if (kind === 'downloads') {
      const both = [...of('downloads'), ...of('installs')], apple = whole(sum('downloads')), play = whole(sum('installs'));
      if (apple + play > 0) {
        const store = apple && play ? '' : apple ? 'App Store ' : 'Google Play ';
        title = `${game}: ${plural(apple + play, `new ${store}download`)}`;
        const last = both.filter((r) => r.delta > 0).map((r) => String(r.last_date || '')).filter(Boolean).sort().pop();
        body = line(apple && play ? `App Store ${num(apple)}, Google Play ${num(play)}` : null,
          last ? `reported through ${day(last)}` : null, `${num(total(both, 'now'))} all time`);
      }
    } else if (kind === 'sales') {
      const t = of('transactions'), v = of('revenue'), n = whole(sum('transactions')), amount = sum('revenue');
      if (n > 0) {
        const named = sale && sale.game === slug && n === 1 && sale.product ? sale.product : null;
        title = `${game}: ${n === 1 ? 'a sale' : `${num(n)} sales`}${amount > 0 ? `, ${money(amount)}` : ''}`;
        const rose = t.filter((r) => r.delta > 0);
        const where = rose.length > 1 ? split(t) : `on ${PLAT[rose[0]?.platform] || 'the store'}`;
        const todayAmount = total(v, 'today');
        body = line(named ? `${named} ${where}` : where, total(t, 'today') > 0 ? `${plural(total(t, 'today'), 'sale')} today${todayAmount > 0 ? `, ${money(todayAmount)}` : ''}` : null,
          total(v, 'now') > 0 ? `${money(total(v, 'now'))} all time` : null);
      }
    } else if (kind === 'reviews') {
      const written = whole(sum('reviews_total')), review = of('reviews_total')[0]?.detail;
      // New ratings by storefront (rating_count_<cc>), the most first: "US 2, CA 1".
      const by = rows.filter((r) => /^rating_count_[a-z]{2}$/.test(r.metric) && whole(r.delta) > 0).sort((a, b) => b.delta - a.delta || a.metric.localeCompare(b.metric));
      const ratings = by.reduce((n, r) => n + whole(r.delta), 0), now = by[0]?.detail || {};
      const where = by.length === 1 ? by[0].metric.slice(-2).toUpperCase() : by.map((r) => `${r.metric.slice(-2).toUpperCase()} ${num(r.delta)}`).join(', ');
      if (written > 0) {
        title = `${game}: ${written === 1 ? 'a new review' : `${written} new reviews`} on the App Store`;
        body = review ? `${stars(review.rating)} ${review.title ? `${review.title}: ` : ''}${String(review.body || '').slice(0, 160)}` : 'Open the dashboard to read it.';
      } else if (ratings > 0) {
        title = `${game}: ${plural(ratings, 'new rating')} (${where}) on the App Store`;
        const avg = Number(now.rating), count = whole(now.count);
        body = now.rating != null && Number.isFinite(avg) ? `Average ${(Math.round(avg * 100) / 100).toFixed(2)} ★${count ? ` from ${plural(count, 'rating')}` : ''}` : 'Open the dashboard for the average.';
      }
    } else if (kind === 'sync') {
      const bad = rows.filter((r) => r.failing), good = rows.filter((r) => !r.failing);
      if (bad.length) { title = `${game}: ${bad.map((r) => SOURCE[r.source] || r.source).join(', ')} stopped syncing`; body = bad.map((r) => r.message).filter(Boolean).join(' · ').slice(0, 240) || 'See the sync badges on the dashboard.'; }
      else if (good.length) { title = `${game}: ${good.map((r) => SOURCE[r.source] || r.source).join(', ')} syncing again`; body = 'The last pull worked.'; }
    }
    if (title) {
      const m = { game_slug: slug, kind, title, body, url, tag: `${kind}-${slug}`.slice(0, 32) };
      const icon = iconOf(rows);
      if (icon) m.icon = icon;
      out.push(m);
    }
  }
  return out;
}

/**
 * One notification a game for the regressions that started (or got worse) and the ones that ended this round.
 * `rounds`: [{ slug, game, fired: Alert[], cleared: Alert[] }]. A notification opens the game at its diagnostics.
 */
export function alertMessages(rounds) {
  const out = [];
  for (const { slug, game, fired = [], cleared = [] } of rounds || []) {
    if (!fired.length && !cleared.length) continue;
    const list = (as) => `${as.slice(0, 3).map((a) => a.title).join(' · ')}${as.length > 3 ? ` · +${as.length - 3} more` : ''}`;
    let title, body;
    if (fired.length) {
      title = fired.length === 1 ? `${game}: ${fired[0].title}` : `${game}: ${fired.length} regressions`;
      body = fired.length === 1 ? fired[0].body : list(fired);
      if (cleared.length) body = `${body} · Back to normal: ${cleared.length === 1 ? cleared[0].title || cleared[0].id : `${cleared.length} others`}`;
    } else {
      title = `${game}: back to normal`;
      body = `No longer: ${list(cleared.map((a) => ({ title: a.title || a.label || a.id })))}`;
    }
    out.push({ game_slug: slug, kind: 'alerts', severity: worst(fired) || 'cleared', title: title.slice(0, 160), body: body.slice(0, 400), url: `/#/game/${slug}?focus=diagnostics`, tag: `alerts-${slug}`.slice(0, 32) });
  }
  return out;
}

const notMigrated = (e) => e?.code === 'database_not_migrated' || e?.status === 404 || /\b404\b/.test(String(e?.message || ''));

/**
 * Evaluates each live game's diagnostics against what was already firing, keeps the new state, and returns the
 * notifications for what changed. A game whose snapshots or state can't be read is left as it was. With no
 * diagnostics in the database yet (the migration isn't applied), nothing happens.
 */
export async function alertRounds(store, { games = config.games } = {}) {
  const rounds = [];
  for (const g of games || []) {
    const live = ['ios', 'android'].filter((p) => g.platforms?.[p]?.status === 'live');
    if (!live.length) continue;
    let snap, kept;
    try {
      snap = await store.rpc('dashboard_diagnostics', { p_slug: g.slug, p_window: windowOf(g) }, { quiet: true });
      kept = await store.rpc('dashboard_fact', { p_slug: g.slug, p_key: ALERT_STATE });
    } catch (e) { if (notMigrated(e)) return rounds; continue; }
    if (!snap?.sections || !Object.keys(snap.sections).length) continue;
    const before = kept?.firing && typeof kept.firing === 'object' ? kept.firing : {};
    const t = transitions(before, evaluate(snap, { live, state: before }));
    if (!t.changed) continue;
    await store.rpc('dashboard_upsert_facts', { p_facts: [{ game_slug: g.slug, key: ALERT_STATE, value: { v: 1, at: new Date().toISOString(), firing: t.next } }] });
    rounds.push({ slug: g.slug, game: g.display_name || g.slug, fired: t.fired, cleared: t.cleared });
  }
  return rounds;
}

/** Tells every device that wants regressions what started and what ended since the last round. */
export async function notifyAlerts(env, store, { fetchImpl = fetch, games } = {}) {
  return deliver(env, store, alertMessages(await alertRounds(store, { games })), { fetchImpl });
}

/**
 * Sends each message to the devices that want its kind. Returns
 * { sent, failed, gone, messages } and records the round in the database.
 */
export async function deliver(env, store, list, { fetchImpl = fetch, only = null } = {}) {
  const vapid = vapidOf(env);
  const result = { sent: 0, failed: 0, gone: 0, messages: list };
  if (!vapid || !list.length) return result;
  const subs = only ? [only] : await store.rpc('dashboard_push_subscriptions', {});
  if (!subs?.length) return result;
  const ok = new Set(), failed = new Set(), gone = new Set(), log = [];
  const held = new Set(subs.flatMap((s) => s.kinds || []));
  const wants = (s, kind) => (s.kinds || []).includes(kind) || (!!STAND_IN[kind] && !held.has(kind) && (s.kinds || []).includes(STAND_IN[kind]));
  for (const m of list) {
    let sent = 0, bad = 0;
    for (const s of subs) {
      if (!only && !wants(s, m.kind)) continue;
      if (gone.has(s.endpoint)) continue;
      const urgency = m.kind === 'sales' || m.severity === 'critical' ? 'high' : 'normal';
      const r = await sendPush(vapid, s, { title: m.title, body: m.body, url: m.url, tag: m.tag, icon: m.icon }, { fetchImpl, urgency, topic: m.tag.replace(/[^A-Za-z0-9_-]/g, '_') });
      if (r.ok) { ok.add(s.endpoint); sent++; }
      else if (r.gone) { gone.add(s.endpoint); bad++; }
      else { failed.add(s.endpoint); bad++; }
    }
    result.sent += sent; result.failed += bad;
    log.push({ game_slug: m.game_slug || null, kind: m.kind, title: m.title, body: m.body, sent, failed: bad });
  }
  result.gone = gone.size;
  if (gone.size) await store.rpc('dashboard_push_forget', { p_endpoints: [...gone] });
  if (!only) await store.rpc('dashboard_push_sent', { p_ok: [...ok], p_failed: [...failed].filter((e) => !ok.has(e)), p_log: log });
  return result;
}

/**
 * Asks the database what changed and tells every device that wants to hear it. After a sync (no `sale`), the
 * regressions too, on their own: a failure there never loses the other messages. The webhook's sale never runs them.
 */
export async function notifyChanges(env, store, { fetchImpl = fetch, sale, games } = {}) {
  const changes = await store.rpc('dashboard_push_changes', {});
  const result = await deliver(env, store, messages(changes, { sale }), { fetchImpl });
  if (sale) return result;
  try {
    const more = await notifyAlerts(env, store, { fetchImpl, games });
    return { sent: result.sent + more.sent, failed: result.failed + more.failed, gone: result.gone + more.gone, messages: [...result.messages, ...more.messages] };
  } catch (e) {
    console.error(`regressions: ${e?.message || e}`);
    return result;
  }
}
