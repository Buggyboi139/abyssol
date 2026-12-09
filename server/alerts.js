// Regression alerts: which numbers in a game's diagnostics snapshot got worse, by fixed rules with a minimum sample.
// Two comparisons: the window (14 days) against the window before it, and the newest version against the one before,
// both inside the same snapshot. Pure: no I/O. The page evaluates statelessly on every request; the push
// (server/notify.js) passes what is already firing so a rule clears on its lower threshold instead of flapping.
// The same title and body feed the page, the Markdown digest and the notification, so the three never disagree.
import { section, loadsOf, launchesOf, lostInFront, groupOf, stepShares, stepLabel, reasonsOf, hasAllReasons, newestFirst, PLATFORM_WORD, FORMS, FORMS_OF, WINDOW_DAYS } from './diagnostics.js';

/**
 * Thresholds. A ratio rule fires at `fire` times the base and clears under `clear` times it; `gap` (seconds) and
 * `floor` (a rate) keep a small number from firing on a ratio alone. `min` is the sample each side needs.
 */
export const RULES = {
  load_first_p90: { label: 'First-launch load p90', focus: 'load', min: 30, fire: 1.25, critical: 1.5, clear: 1.1, gap: 3 },
  load_repeat_p90: { label: 'Repeat-launch load p90', focus: 'load', min: 100, fire: 1.25, critical: 1.5, clear: 1.1, gap: 2 },
  startup_death_rate: { label: 'Quit while loading', focus: 'load', min: 200, fire: 2, floor: 0.02, clear: 1.25, severity: 'warn' },
  context_loss_rate: { label: 'Graphics lost in front', focus: 'gfx', min: 200, fire: 2, floor: 0.01, clear: 1.25, severity: 'critical' },
  funnel: { label: 'First minutes', focus: 'funnel', min: 30, drop: 0.10, critical: 0.20, clear: 0.05 },
  store_error_rate: { label: 'Store errors', focus: 'store', min: 30, fire: 2, floor: 0.05, clear: 1.25, severity: 'critical' },
  store_reason_new: { label: 'New store failure', focus: 'store', min: 3, severity: 'warn' },
};
const FOCUS_ORDER = { load: 0, gfx: 1, funnel: 2, store: 3 };
const UNKNOWN = 'unknown';
// At least, with room for floating point: 54 / 90 - 45 / 90 is a hair under 0.1 and still a 10-point drop.
const ge = (a, b) => a >= b - 1e-9;

const secs = (v) => `${(Math.round(v * 10) / 10).toFixed(1)} s`;
const pct = (v) => `${(Math.round(v * 1000) / 10).toFixed(1)}%`;
const int = (v) => Math.round(v).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${int(n)} ${Math.round(n) === 1 ? one : many}`;
const safe = (code) => String(code).slice(0, 40).replace(/[^\w.-]/g, '_');
// A list of rows, whatever came: anything but an array of objects is none.
const rowsOf = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

/** p90 seconds: fires at `fire`× the base and `gap` seconds slower, holds until under `clear`×. */
function p90Judge(r, cur, base, on) {
  if (!cur || !base || cur.n < r.min || base.n < r.min || cur.p90 == null || !(base.p90 > 0)) return UNKNOWN;
  const ratio = cur.p90 / base.p90, gap = cur.p90 - base.p90;
  if (!(ge(ratio, r.fire) && ge(gap, r.gap)) && !(on && ge(ratio, r.clear))) return null;
  return ge(ratio, r.critical) && ge(gap, r.gap) ? 'critical' : 'warn';
}

/** A rate, k of n: fires at `fire`× the base rate and at least `floor`, holds until under `clear`× or three quarters of the floor. */
function rateJudge(r, cur, base, on) {
  if (!cur || !base || cur.n < r.min || base.n < r.min) return UNKNOWN;
  const a = cur.k / cur.n, b = base.k / base.n;
  if (ge(a, r.floor) && ge(a, b * r.fire)) return r.severity;
  if (on && ge(a, r.floor * 0.75) && ge(a, b * r.clear)) return r.severity;
  return null;
}

/**
 * The first-minutes funnel: the step whose share of the cohort fell the most, in points. Both cohorts are big enough,
 * so a step either side lists and the other doesn't is a step nobody there reached: 0, which is how a step that loses
 * every player shows up.
 */
function funnelJudge(r, cur, base, on) {
  if (!cur || !base || (cur.players || 0) < r.min || (base.players || 0) < r.min) return { severity: UNKNOWN };
  const a = stepShares(cur), b = stepShares(base);
  let worst = null;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (/^0*1_/.test(key)) continue;
    const now = a[key] ?? 0, was = b[key] ?? 0, drop = was - now;
    if (!worst || drop > worst.drop) worst = { key, drop, cur: now, base: was };
  }
  if (!worst) return { severity: UNKNOWN };
  if (!ge(worst.drop, r.drop) && !(on && worst.drop > r.clear + 1e-9)) return { severity: null };
  return { severity: ge(worst.drop, r.critical) ? 'critical' : 'warn', ...worst };
}

/**
 * Every alert that fires for one game. `snap` is dashboard_diagnostics's answer. `live` is the game's live platforms.
 * `state` maps an alert's id to the alert as it was last told (or true) for the ones already firing: those hold
 * between the clear and fire thresholds, and one that can't be judged this time (too small a sample, a section
 * missing) comes back as it was, with `held: true`, so a gap in the data never reads as "back to normal".
 */
export function evaluate(snap, { live = ['ios', 'android'], state = {} } = {}) {
  const out = [], seen = new Set();
  const load = section(snap, 'load'), loadPrev = section(snap, 'load', 'prev');
  const gfx = section(snap, 'graphics'), gfxPrev = section(snap, 'graphics', 'prev');
  const funnel = section(snap, 'funnel'), funnelPrev = section(snap, 'funnel', 'prev');
  const store = section(snap, 'store'), storePrev = section(snap, 'store', 'prev');
  const W = Number(snap?.window_days) || Number(load?.window_days) || WINDOW_DAYS;
  const span = `last ${W} days`;
  // The baseline as it is: the window the `prev` snapshot covers, by its own dates (dashboard_diagnostics answers the
  // newest one at least a window older, which can be months older), not "the days before".
  const beforeOf = (name, value) => {
    const to = dayOnly(value?.to) || dayOnly(snap?.prev?.[name]?.day), w = Number(value?.window_days) || W;
    return to ? `the ${w} days to ${dayWord(to)}` : `the ${W} days before`;
  };
  // A comparison on a snapshot cut short (the sync hit its row limit) can't be trusted either way: its rules hold.
  const whole = (...xs) => xs.every((x) => x?.truncated !== true);
  // `rule` names the alert (version_ in front for the version comparison); `key` is its entry in RULES.
  const decide = (id, rule, key, severity, make, reliable = true) => {
    seen.add(id);
    if (!reliable) severity = UNKNOWN;
    if (severity === UNKNOWN) { const was = state[id]; if (was && typeof was === 'object') out.push({ ...was, held: true }); return; }
    if (!severity) return;
    out.push({ id, rule, basis: rule.startsWith('version_') ? 'version' : 'window', severity, focus: RULES[key].focus, label: RULES[key].label, ...make() });
  };

  // ---- Load time, each live platform: first and repeat p90 ----
  const loadBefore = beforeOf('load', loadPrev);
  for (const p of live) for (const kind of ['first', 'repeat']) {
    const rule = `load_${kind}_p90`, r = RULES[rule], what = kind === 'first' ? 'first launches' : 'repeat launches';
    const word = `${PLATFORM_WORD[p]} ${kind === 'first' ? 'first-launch' : 'repeat-launch'} load p90`;
    const cur = loadsOf(load, p)[kind], base = loadsOf(loadPrev, p)[kind], id = `${p}|${rule}`;
    decide(id, rule, rule, p90Judge(r, cur, base, !!state[id]), () => ({
      platform: p, metric: rule, value: cur.p90, base: base.p90, n: cur.n, base_n: base.n, unit: 'secs',
      title: `${word} ${secs(cur.p90)}, was ${secs(base.p90)}`,
      body: `${plural(cur.n, what.slice(0, -1), what)} in the ${span}, ${int(base.n)} in ${loadBefore}.`,
    }), whole(load, loadPrev));
    // The newest two releases launched on the platform, whichever kinds they have: a release with no first launches
    // yet holds the rule rather than letting the two before it stand in for "the newest against the one before".
    const vs = newestFirst(rowsOf(load?.loads).filter((x) => x.platform === p).map((x) => x.version)).slice(0, 2);
    if (vs.length < 2) continue;
    const vCur = loadsOf(load, p, vs[0])[kind], vBase = loadsOf(load, p, vs[1])[kind], vid = `${p}|version_${rule}`;
    decide(vid, `version_${rule}`, rule, p90Judge(r, vCur, vBase, !!state[vid]), () => ({
      platform: p, metric: rule, value: vCur.p90, base: vBase.p90, n: vCur.n, base_n: vBase.n, unit: 'secs', versions: { new: vs[0], old: vs[1] },
      title: `${word} ${secs(vCur.p90)} on ${vs[0]}, ${secs(vBase.p90)} on ${vs[1]}`,
      body: `${plural(vCur.n, what.slice(0, -1), what)} on ${vs[0]}, ${int(vBase.n)} on ${vs[1]}, ${span}.`,
    }), whole(load));
  }

  // ---- Rates over launches, both platforms (the snapshot doesn't split them) ----
  const versionsOf = (rows) => newestFirst(rows).slice(0, 2);
  const launchVersions = versionsOf([...rowsOf(load?.loads).filter((x) => ['all', 'ios', 'android'].includes(x.platform)).map((x) => x.version),
    ...Object.keys(load?.launches?.all?.by_version && typeof load.launches.all.by_version === 'object' ? load.launches.all.by_version : {})]);
  const rates = [
    ['startup_death_rate', 'Quit while loading on', ['quit while loading', 'quits while loading'],
      // A version the snapshot lists with 0 deaths is 0; one it doesn't list can't be judged.
      (s, v) => { const d = s?.startup_deaths, bv = d?.by_version; return !s ? null : v === '*' ? Number(d?.n) || 0 : bv && typeof bv === 'object' && v in bv ? Number(bv[v]) || 0 : null; }, load, loadPrev, 'load'],
    ['context_loss_rate', 'Graphics lost in play or loading on', ['loss in play or loading', 'losses in play or loading'],
      (s, v) => (s ? lostInFront(s, v) : null), gfx, gfxPrev, 'graphics'],
  ];
  // Losses are split from background ones by a lookup of their own; where it failed (lost_split false) a background
  // loss reads as one in play, so the loss rule holds instead of firing on it.
  const split = (x) => x?.lost_split !== false;
  for (const [rule, lead, things, k, cur, prev, name] of rates) {
    const r = RULES[rule], id = `all|${rule}`, before = beforeOf(name, prev);
    const sure = (...xs) => whole(load, ...xs) && (rule !== 'context_loss_rate' || xs.every(split));
    const curN = launchesOf(load, 'all'), baseN = launchesOf(loadPrev, 'all'), curK = k(cur, '*'), baseK = k(prev, '*');
    const c = curN != null && curK != null ? { k: curK, n: curN } : null, b = baseN != null && baseK != null ? { k: baseK, n: baseN } : null;
    decide(id, rule, rule, rateJudge(r, c, b, !!state[id]), () => ({
      platform: 'all', metric: rule, value: c.k / c.n, base: b.k / b.n, n: c.n, base_n: b.n, unit: 'pct',
      title: `${lead} ${pct(c.k / c.n)} of launches, was ${pct(b.k / b.n)}`,
      body: `${plural(c.k, ...things)} in ${plural(c.n, 'launch', 'launches')}, ${span}; ${int(b.k)} in ${int(b.n)} in ${before}. Both platforms.`,
    }), sure(cur, prev) && whole(loadPrev));
    if (launchVersions.length < 2) continue;
    const [vn, vo] = launchVersions, vid = `all|version_${rule}`;
    const vc = { k: k(cur, vn), n: launchesOf(load, 'all', vn) }, vb = { k: k(cur, vo), n: launchesOf(load, 'all', vo) };
    const ok = (x) => x.k != null && x.n != null;
    decide(vid, `version_${rule}`, rule, rateJudge(r, ok(vc) ? vc : null, ok(vb) ? vb : null, !!state[vid]), () => ({
      platform: 'all', metric: rule, value: vc.k / vc.n, base: vb.k / vb.n, n: vc.n, base_n: vb.n, unit: 'pct', versions: { new: vn, old: vo },
      title: `${lead} ${pct(vc.k / vc.n)} of launches on ${vn}, ${pct(vb.k / vb.n)} on ${vo}`,
      body: `${int(vc.k)} in ${plural(vc.n, 'launch', 'launches')} on ${vn}, ${int(vb.k)} in ${int(vb.n)} on ${vo}, ${span}. Both platforms.`,
    }), sure(cur));
  }

  // ---- The first minutes: each form of each live platform, and each platform's newest version ----
  const mins = Math.round((Number(funnel?.first_secs) || 300) / 60), funnelBefore = beforeOf('funnel', funnelPrev);
  for (const p of live) {
    for (const f of FORMS_OF[p]) {
      const id = `${p}|funnel_${f}`, cur = groupOf(funnel, p, f), base = groupOf(funnelPrev, p, f), j = funnelJudge(RULES.funnel, cur, base, !!state[id]);
      decide(id, `funnel_${f}`, 'funnel', j.severity, () => ({
        platform: p, metric: 'funnel', form: f, step: j.key, value: j.cur, base: j.base, n: cur.players, base_n: base.players, unit: 'pp',
        title: `${FORMS[f]}: ${stepLabel(j.key)} within ${mins} minutes ${pct(j.cur)}, was ${pct(j.base)}`,
        body: `${plural(cur.players, `new ${FORMS[f]} player`)} in the ${span}, ${int(base.players)} in ${funnelBefore}.`,
      }), whole(funnel, funnelPrev));
    }
    const vs = newestFirst(rowsOf(funnel?.groups).filter((g) => g.platform === p && (g.form ?? '*') === '*').map((g) => g.version)).slice(0, 2);
    if (vs.length < 2) continue;
    const id = `${p}|version_funnel`, cur = groupOf(funnel, p, '*', vs[0]), base = groupOf(funnel, p, '*', vs[1]), j = funnelJudge(RULES.funnel, cur, base, !!state[id]);
    decide(id, 'version_funnel', 'funnel', j.severity, () => ({
      platform: p, metric: 'funnel', step: j.key, value: j.cur, base: j.base, n: cur.players, base_n: base.players, unit: 'pp', versions: { new: vs[0], old: vs[1] },
      title: `${PLATFORM_WORD[p]}: ${stepLabel(j.key)} within ${mins} minutes ${pct(j.cur)} on ${vs[0]}, ${pct(j.base)} on ${vs[1]}`,
      body: `${plural(cur.players, 'new player')} who started on ${vs[0]}, ${int(base.players)} on ${vs[1]}, ${span}.`,
    }), whole(funnel));
  }

  // ---- The store: errors over price taps, and a failure code the window before never saw ----
  const storeBefore = beforeOf('store', storePrev);
  {
    const id = 'all|store_error_rate', f = store?.funnel, fb = storePrev?.funnel;
    const c = f ? { k: Number(f.error) || 0, n: Number(f.tap) || 0 } : null, b = fb ? { k: Number(fb.error) || 0, n: Number(fb.tap) || 0 } : null;
    decide(id, 'store_error_rate', 'store_error_rate', rateJudge(RULES.store_error_rate, c, b, !!state[id]), () => ({
      platform: 'all', metric: 'store_error_rate', value: c.k / c.n, base: b.k / b.n, n: c.n, base_n: b.n, unit: 'pct',
      title: `Store errors on ${pct(c.k / c.n)} of price taps, was ${pct(b.k / b.n)}`,
      body: `${plural(c.k, 'error')} in ${plural(c.n, 'tap')}, ${span}; ${int(b.k)} in ${int(b.n)} in ${storeBefore}. Both platforms.`,
    }), whole(store, storePrev));
  }
  // "New" needs the whole list of codes the window before had (`reasons`), not its top rows: a code that was there
  // but outside the top ten isn't new. A baseline without the whole list can't say, so the rule holds.
  const codes = store ? reasonsOf(store).filter((x) => x.code !== 'unknown') : [], had = storePrev && hasAllReasons(storePrev) ? new Map(reasonsOf(storePrev).map((x) => [`${x.kind}|${x.code}`, x.n])) : null;
  const reasonIds = new Set([...codes.map((x) => `all|store_reason_new:${x.kind}:${safe(x.code)}`), ...Object.keys(state).filter((k) => k.startsWith('all|store_reason_new:'))]);
  for (const id of reasonIds) {
    const x = codes.find((c) => `all|store_reason_new:${c.kind}:${safe(c.code)}` === id), on = !!state[id];
    let severity;
    if (!store || !had) severity = UNKNOWN;
    else if (!x) severity = null;
    else if (on) severity = RULES.store_reason_new.severity;
    else severity = x.n >= RULES.store_reason_new.min && !had.get(`${x.kind}|${x.code}`) ? RULES.store_reason_new.severity : null;
    const what = x?.kind === 'not_ready' ? 'store not ready' : 'store error';
    decide(id, 'store_reason_new', 'store_reason_new', severity, () => ({
      platform: 'all', metric: 'store_reason_new', code: x.code, value: x.n, base: 0, n: x.n, base_n: 0, unit: 'count',
      title: `New ${what}: ${x.code}, ${plural(x.n, 'time')}`,
      body: `${plural(x.players, 'player')} in the ${span}; none in ${storeBefore}.`,
    }), whole(store, storePrev));
  }

  // Anything firing before that no rule looked at this time (a platform no longer live, a section gone) holds too.
  for (const [id, was] of Object.entries(state)) if (!seen.has(id) && was && typeof was === 'object') out.push({ ...was, held: true });
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1) || FOCUS_ORDER[a.focus] - FOCUS_ORDER[b.focus] || a.id.localeCompare(b.id));
}

function dayOnly(v) { const s = String(v ?? '').slice(0, 10); return /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`)) ? s : null; }
function dayWord(d) { return new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); }

/** The worst severity in a list: 'critical', 'warn', or null for none. */
export const worst = (alerts) => (alerts?.some((a) => a.severity === 'critical') ? 'critical' : alerts?.length ? 'warn' : null);

/**
 * What changed since the last round: `fired` are new or now worse (warn to critical), `cleared` were firing and are
 * not. `next` is the state to keep: each firing alert by id, as told. `changed` is whether `next` differs from
 * `before` at all, a severity that eased (critical to warn: not told) included, so the eased one is what's kept and
 * a later return to critical is told again.
 */
export function transitions(before, alerts) {
  const was = before && typeof before === 'object' ? before : {}, next = {}, fired = [], cleared = [];
  for (const a of alerts) {
    const { held, ...kept } = a;
    next[a.id] = held && was[a.id] ? was[a.id] : kept;
    if (held) continue;
    const old = was[a.id];
    if (!old || (old.severity !== 'critical' && a.severity === 'critical')) fired.push(kept);
  }
  for (const [id, old] of Object.entries(was)) if (!(id in next)) cleared.push(old && typeof old === 'object' ? old : { id });
  const sev = (x) => (x && typeof x === 'object' ? x.severity : x);
  const moved = Object.keys(next).length !== Object.keys(was).length || Object.keys(next).some((id) => !(id in was) || sev(next[id]) !== sev(was[id]));
  return { fired, cleared, next, changed: fired.length > 0 || cleared.length > 0 || moved };
}
