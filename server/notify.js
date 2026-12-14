// Turns what changed (dashboard_push_changes) into notifications and sends
// them to every device that asked for that kind. Shared by the hourly sync
// (Bun) and the RevenueCat webhook (Cloudflare), through any object with
// rpc(fn, args), the shape of both server/db.js and the sync's Store.
import config from '../config/games.json';
import { vapidOf, sendPush, pushHostOk } from './webpush.js';
import { evaluate, transitions, worst } from './alerts.js';
import { windowOf, latestSnapshot, hasSection } from './diagnostics.js';

export const KINDS = [
  ['players', 'New players', 'Someone opens a game for the first time (PostHog, within the hour).'],
  ['downloads', 'Store downloads', 'The App Store and Google Play report downloads (a day or two late).'],
  ['sales', 'Sales', 'A purchase, within seconds with the RevenueCat webhook, else within the hour.'],
  ['reviews', 'Ratings and reviews', 'A new App Store rating or written review.'],
  ['sync', 'Sync problems', 'A source stops syncing, and when it works again.'],
  ['alerts', 'Regressions', 'Load time, graphics, the first minutes or the store gets worse than the two weeks before or the version before, and when it recovers.'],
];
// The database keeps only the kinds its dashboard_push_subscribe lists. Until 20261209000200_alerts.sql adds 'alerts'
// there (and dashboard_push_kinds, which says so), no device can hold it, and a device that asked for sync problems
// hears about regressions too. Once it's in, a device that turned Regressions off hears nothing of them.
const STAND_IN = { alerts: 'sync' };
// Where each game's firing regressions are kept between rounds (game_facts), so each is told once each way:
// { v: 2, rev, at, firing: {id: alert}, pending: [round] }. `rev` goes up by one each write (dashboard_alerts_claim
// writes only over the rev a round read); `pending` holds rounds told to no device yet.
export const ALERT_STATE = 'alerts.state';
// A round no device took (every send failed) waits and goes again on the next rounds, up to RETRIES times or a
// day. While a round is out being sent it is leased, so a round running beside it doesn't send it too.
const RETRIES = 6, LEASE = 10 * 60000, PENDING_DAY = 86400000;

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
  for (const { slug, game, fired = [], cleared = [], still = 0, id = null } of rounds || []) {
    if (!fired.length && !cleared.length) continue;
    const list = (as) => `${as.slice(0, 3).map((a) => a.title).join(' · ')}${as.length > 3 ? ` · +${as.length - 3} more` : ''}`;
    let title, body;
    if (fired.length) {
      title = fired.length === 1 ? `${game}: ${fired[0].title}` : `${game}: ${fired.length} regressions`;
      body = fired.length === 1 ? fired[0].body : list(fired);
      if (cleared.length) body = `${body} · Back to normal: ${cleared.length === 1 ? cleared[0].title || cleared[0].id : `${cleared.length} others`}`;
    } else {
      // "Back to normal" only when nothing is left firing; otherwise what cleared and how many are still open.
      const left = Math.max(0, Number(still) || 0);
      title = left ? `${game}: ${cleared.length === 1 ? 'a regression' : `${cleared.length} regressions`} cleared, ${left} still open` : `${game}: back to normal`;
      body = `No longer: ${list(cleared.map((a) => ({ title: a.title || a.label || a.id })))}`;
    }
    const m = { game_slug: slug, kind: 'alerts', severity: worst(fired) || 'cleared', title: title.slice(0, 160), body: body.slice(0, 400), url: `/#/game/${slug}?focus=diagnostics`, tag: `alerts-${slug}`.slice(0, 32) };
    if (id) m.round = id;
    out.push(m);
  }
  return out;
}

const notMigrated = (e) => e?.code === 'database_not_migrated' || e?.status === 404 || /\b404\b/.test(String(e?.message || ''));
const iso = (t) => new Date(t).toISOString();

/** alerts.state as kept: its rev (0 for none, or a state from before rev was kept), what is firing, what waits. */
function stateOf(kept) {
  const k = kept && typeof kept === 'object' ? kept : {};
  return {
    rev: Number.isInteger(k.rev) && k.rev > 0 ? k.rev : 0,
    firing: k.firing && typeof k.firing === 'object' ? k.firing : {},
    pending: Array.isArray(k.pending) ? k.pending.filter((p) => p && typeof p === 'object' && p.id) : [],
  };
}

/** Writes alerts.state over the rev a round read. True when it was this round's to write; false when another got there first. */
async function claim(store, slug, rev, value) {
  try { return (await store.rpc('dashboard_alerts_claim', { p_slug: slug, p_rev: rev, p_value: value }, { quiet: true })) === true; }
  catch (e) {
    if (!notMigrated(e)) throw e;
    // Before 20261209000200_alerts.sql there is no claim to make: the state is written as it was.
    await store.rpc('dashboard_upsert_facts', { p_facts: [{ game_slug: slug, key: ALERT_STATE, value }] });
    return true;
  }
}

/**
 * Rounds in the order they happened, as one: what fired and cleared since the last round any device took. An alert
 * that fired and then cleared before either was told is neither; one that cleared and fired again is told as fired.
 */
function merge(items) {
  const fired = new Map(), cleared = new Map();
  for (const it of items) {
    for (const a of it.fired || []) { cleared.delete(a.id); fired.set(a.id, a); }
    for (const a of it.cleared || []) { if (fired.has(a.id)) fired.delete(a.id); else cleared.set(a.id, a); }
  }
  return { fired: [...fired.values()], cleared: [...cleared.values()] };
}

/**
 * Evaluates each live game's diagnostics against what was already firing, claims the new state, and returns the
 * rounds to tell: what changed, with any earlier round no device took. Each round is in alerts.state (`pending`,
 * leased) before it is sent, and only the round that claimed the state tells it, so two runs at once never tell one
 * change twice; settle() takes it out once a device has it. A game whose snapshots or state can't be read is left as
 * it was. The same current/previous pair as the dashboard is available in the fact on older databases.
 */
export async function alertRounds(store, { games = config.games, now = Date.now() } = {}) {
  const rounds = [];
  for (const g of games || []) {
    const live = ['ios', 'android'].filter((p) => g.platforms?.[p]?.status === 'live');
    if (!live.length) continue;
    let snap, kept;
    try {
      const windowDays = windowOf(g);
      try { snap = await store.rpc('dashboard_diagnostics', { p_slug: g.slug, p_window: windowDays }, { quiet: true }); }
      catch (e) { if (!notMigrated(e)) continue; }
      const fact = await store.rpc('dashboard_fact', { p_slug: g.slug, p_key: 'posthog.diagnostics' });
      if (fact?.snapshot?.window_days === windowDays) snap = latestSnapshot(snap, fact.snapshot);
      if (!hasSection(snap)) continue;
      kept = await store.rpc('dashboard_fact', { p_slug: g.slug, p_key: ALERT_STATE });
    } catch { continue; }
    const st = stateOf(kept), judged = !!(snap?.sections && Object.keys(snap.sections).length);
    const t = judged ? transitions(st.firing, evaluate(snap, { live, state: st.firing })) : { fired: [], cleared: [], next: st.firing, changed: false };
    // What waits from rounds no device took, and isn't out with a round still running (its lease).
    const due = st.pending.filter((p) => !(Date.parse(p.lease) > now));
    if (!t.changed && !due.length) continue;
    const told = merge([...due, { fired: t.fired, cleared: t.cleared }]), rev = st.rev + 1;
    const round = told.fired.length || told.cleared.length ? {
      id: `${g.slug}:${rev}`, fired: told.fired, cleared: told.cleared, still: Object.keys(t.next).length,
      since: due.map((p) => p.since).filter(Boolean).sort()[0] || iso(now), tries: Math.max(0, ...due.map((p) => Number(p.tries) || 0)), lease: iso(now + LEASE),
    } : null;
    const pending = [...st.pending.filter((p) => !due.includes(p)), ...(round ? [round] : [])];
    let won = false;
    try { won = await claim(store, g.slug, st.rev, { v: 2, rev, at: iso(now), firing: t.next, pending }); }
    catch (e) { console.error(`regressions: ${g.slug}: ${e?.message || e}`); }
    if (won && round) rounds.push({ slug: g.slug, game: g.display_name || g.slug, ...round });
  }
  return rounds;
}

/**
 * After a round was sent: one a device took, or that no device wants, leaves alerts.state; one every send failed
 * for waits for the next round, unless it has been tried RETRIES times or for a day. `outcomes` maps a round's id to
 * {sent, failed}. Re-read and claimed again if another round wrote the state meanwhile.
 */
export async function settle(store, rounds, outcomes, { now = Date.now() } = {}) {
  for (const r of rounds) {
    const o = outcomes?.get?.(r.id), took = !o || o.sent > 0 || !o.failed;
    for (let attempt = 0; attempt < 3; attempt++) {
      const kept = await store.rpc('dashboard_fact', { p_slug: r.slug, p_key: ALERT_STATE }), st = stateOf(kept);
      const mine = st.pending.find((p) => p.id === r.id);
      if (!mine) break;
      const tries = (Number(mine.tries) || 0) + 1, keep = !took && tries < RETRIES && now - (Date.parse(mine.since) || now) < PENDING_DAY;
      const pending = st.pending.flatMap((p) => (p.id !== r.id ? [p] : keep ? [{ ...p, tries, lease: null }] : []));
      if (await claim(store, r.slug, st.rev, { ...kept, v: 2, rev: st.rev + 1, at: iso(now), pending })) break;
    }
  }
}

/** Tells every device that wants regressions what started and what ended since the last round. */
export async function notifyAlerts(env, store, { fetchImpl = fetch, games, now = Date.now() } = {}) {
  const rounds = await alertRounds(store, { games, now });
  const result = await deliver(env, store, alertMessages(rounds), { fetchImpl });
  try { await settle(store, rounds, result.outcomes, { now }); }
  catch (e) { console.error(`regressions: could not record what was sent: ${e?.message || e}`); }
  return result;
}

/**
 * Sends each message to the devices that want its kind. Returns
 * { sent, failed, gone, messages } and records the round in the database.
 */
export async function deliver(env, store, list, { fetchImpl = fetch, only = null } = {}) {
  const vapid = vapidOf(env);
  // outcomes: each message's {sent, failed} by its round (regressions), for settle().
  const result = { sent: 0, failed: 0, gone: 0, messages: list, outcomes: new Map() };
  if (!vapid || !list.length) return result;
  const subs = only ? [only] : await store.rpc('dashboard_push_subscriptions', {});
  if (!subs?.length) return result;
  const ok = new Set(), failed = new Set(), gone = new Set(), log = [];
  const legacy = only ? new Set() : await standingIn(store, list);
  const wants = (s, kind) => (s.kinds || []).includes(kind) || (legacy.has(kind) && (s.kinds || []).includes(STAND_IN[kind]));
  for (const m of list) {
    let sent = 0, bad = 0;
    for (const s of subs) {
      if (!only && !wants(s, m.kind)) continue;
      if (gone.has(s.endpoint)) continue;
      // Only a known push service is sent to (server/webpush.js): a stored endpoint is never a way to reach anywhere else.
      if (!pushHostOk(s.endpoint, env)) { failed.add(s.endpoint); bad++; continue; }
      const urgency = m.kind === 'sales' || m.severity === 'critical' ? 'high' : 'normal';
      const r = await sendPush(vapid, s, { title: m.title, body: m.body, url: m.url, tag: m.tag, icon: m.icon }, { fetchImpl, urgency, topic: m.tag.replace(/[^A-Za-z0-9_-]/g, '_') });
      if (r.ok) { ok.add(s.endpoint); sent++; }
      else if (r.gone) { gone.add(s.endpoint); bad++; }
      else { failed.add(s.endpoint); bad++; }
    }
    result.sent += sent; result.failed += bad;
    if (m.round) result.outcomes.set(m.round, { sent, failed: bad });
    log.push({ game_slug: m.game_slug || null, kind: m.kind, title: m.title, body: m.body, sent, failed: bad });
  }
  result.gone = gone.size;
  if (gone.size) await store.rpc('dashboard_push_forget', { p_endpoints: [...gone] });
  if (!only) await store.rpc('dashboard_push_sent', { p_ok: [...ok], p_failed: [...failed].filter((e) => !ok.has(e)), p_log: log });
  return result;
}

/**
 * The kinds in a list of messages that go to their stand-in's devices instead: the ones the database can't hold yet
 * (dashboard_push_kinds missing, or not listing them). A database that can't be asked for another reason is taken
 * to hold them: better a regression unsent than one sent to a device that turned it off.
 */
export async function standingIn(store, list) {
  const kinds = [...new Set(list.map((m) => m.kind).filter((k) => STAND_IN[k]))];
  if (!kinds.length) return new Set();
  let held;
  try { held = await store.rpc('dashboard_push_kinds', {}, { quiet: true }); }
  catch (e) { if (!notMigrated(e)) return new Set(); held = null; }
  return new Set(kinds.filter((k) => !(Array.isArray(held) && held.includes(k))));
}

/**
 * Asks the database what changed and tells every device that wants to hear it. After a sync (no `sale`), the
 * regressions too, on their own: a failure there never loses the other messages. The webhook's sale never runs them.
 */
export async function notifyChanges(env, store, { fetchImpl = fetch, sale, games, receipts = [] } = {}) {
  const changes = await store.rpc('dashboard_push_changes', { p_tz: config.timezone });
  // Claim each newly reconciled store transaction on the same unique key
  // used by the webhook. An earlier notification must not fire again.
  for (const r of receipts) {
    const fresh = await store.rpc('dashboard_record_sale', { p_event_id:r.id, p_game:r.game, p_platform:r.platform, p_at:r.at, p_metrics:{} });
    if (fresh) continue;
    for (const row of changes || []) if (row.kind === 'sales' && row.game_slug === r.game && row.platform === r.platform) {
      row.delta = Math.max(0, row.delta - (row.metric === 'transactions' ? r.n : r.amount));
    }
  }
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
