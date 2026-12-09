// The page as Markdown, for the Copy button. Each panel that has something to say carries a `md` function (set in
// main.js); the page is those, in the order they stand on screen, under a heading for the view. The diagnostics and
// regressions are also written straight from the API's body (no page needed), for the Copy digest button.
import { fmt, day, deltaText } from './format.js';

/** A cell's text: DOM nodes by their text, pipes escaped, one line. Nothing is a dash; an empty string stays empty. */
export const cell = (v) => (v == null ? '—' : String(v.nodeType ? v.textContent : v).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'));

const NUMERIC = /^(?:—|[−+-]?[$#]?[\d.,]+(?:[%×]|\s?(?:pp|pts|min|s|days?))?(?:\s.*)?|[▲▼] [\d.,]+(?:[%×]|\s?(?:pp|pts|s))?)$/;

/** A Markdown table. Columns empty in every row are left out; a column of figures is right-aligned. */
export function table(columns, rows) {
  if (!rows?.length) return null;
  const text = rows.map((r) => r.map(cell));
  const keep = columns.map((_, i) => i === 0 || text.some((r) => r[i] && r[i] !== '—'));
  const cols = columns.map(cell).filter((_, i) => keep[i]), body = text.map((r) => r.filter((_, i) => keep[i]));
  const right = cols.map((_, i) => i > 0 && body.every((r) => !r[i] || NUMERIC.test(r[i])));
  return [`| ${cols.join(' | ')} |`, `|${right.map((r) => (r ? ' ---: ' : ' --- ')).join('|')}|`, ...body.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

/** What an info button holds (its facts and sentences) as Markdown lines. */
export function about(btn) {
  const out = [];
  for (const kid of btn?.mdKids || []) {
    if (!kid?.nodeType) continue;
    if (kid.classList?.contains('pop-row')) out.push(`- **${cell(kid.querySelector('.pop-k'))}:** ${cell(kid.querySelector('.pop-v'))}`);
    else { const t = kid.textContent.replace(/\s+/g, ' ').trim(); if (t) out.push(`- ${t}`); }
  }
  return out.length ? out.join('\n') : null;
}

/** An empty panel's badge and words. */
export const emptyLine = (e) => `_${[e.badge, e.text].filter(Boolean).join(': ')}_`;

/** Joins blocks with a blank line between them, leaving out the empty ones. */
export const blocks = (...parts) => parts.flat(Infinity).filter((p) => p != null && p !== false && p !== '').join('\n\n');

/** Every panel under `root` that knows its Markdown, in page order. */
export function pageMarkdown(root, title, lines) {
  const parts = [...root.querySelectorAll('*')].filter((el) => typeof el.md === 'function').map((el) => { try { return el.md(); } catch (e) { return `_Could not copy this panel: ${e.message}_`; } });
  return `${blocks(`# ${title}`, lines.filter(Boolean).join('  \n'), parts)}\n`;
}

/** Puts text on the clipboard, with the old way as a fallback where the new one is refused. */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not allowed here: try the old way */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

// ---------------------------------------------------------------------------------------------------------------
// Regressions and diagnostics, from the API's body alone
// ---------------------------------------------------------------------------------------------------------------

const SEV_WORD = { critical: 'Critical', warn: 'Warning' };
const PLAT_WORD = { all: 'Both platforms', ios: 'iOS', android: 'Android' };
const int = (v) => fmt(v, 'int'), secs = (v) => fmt(v, 'secs'), pct = (v) => fmt(v, 'pct');

/** A change against the window before: "+14%", "−2.1 pp", "New"; empty when there is nothing to compare. */
export const changeMd = (d) => (!d ? '' : d.unit === 'new' ? 'New' : d.dir === 0 ? 'No change' : d.unit === 'pp' ? `${d.dir > 0 ? '+' : '−'}${Math.abs(d.value).toFixed(1)} pp` : `${d.dir > 0 ? '+' : '−'}${deltaText(d)}`);
/** The same inside a sentence: "no change", "new". */
const inline = (d) => { const t = changeMd(d); return t === 'No change' || t === 'New' ? t.toLowerCase() : t; };

/** The regressions as a list: severity, platform, what got worse, and the sample it rests on. */
export function alertsMd(alerts, status = 'ok') {
  // "No regressions" only when they were checked: a snapshot that couldn't be read, or isn't there yet, says so.
  const unchecked = status === 'unavailable' ? '_Regressions not checked: the diagnostics snapshot could not be read._'
    : status === 'no_snapshot' ? '_Regressions not checked yet: no diagnostics snapshot._' : null;
  if (!alerts?.length) return unchecked || '_No regressions._';
  if (unchecked) return `${unchecked}\n\n${alertsList(alerts)}`;
  return alertsList(alerts);
}
function alertsList(alerts) {
  return alerts.map((a) => `- **${SEV_WORD[a.severity] || a.severity}** · ${PLAT_WORD[a.platform] || a.platform} · ${cell(a.title)} — ${cell(a.body)}${a.held ? ' _(held: too little or incomplete data this round to judge)_' : ''}`).join('\n');
}

/** The panels' titles, shared by the page and the digest. */
export function diagTitle(key, view) {
  return { load: 'Load time', gfx: 'Graphics health', funnel: `First ${Math.round((view?.first_secs || 300) / 60)} minutes`, store: 'Store friction' }[key];
}

/** Load time: `md` is its figures, `table` the slowest devices. */
export function loadParts(L) {
  if (!L || L.empty) return { md: L?.empty ? emptyLine(L.empty) : null, table: null };
  const row = (label, x) => x && [label, secs(x.p50), secs(x.p75), secs(x.p90), changeMd(x.delta), int(x.n), int(x.players)];
  const sd = L.startup_deaths || {};
  return {
    md: blocks(
      table(['Launch', 'p50', 'p75', 'p90', 'p90 change', 'Launches', 'Players'], [row('First', L.first), row('Repeat', L.repeat)].filter(Boolean)),
      table(['', 'Times', 'Players', 'Detail'], [
        ['Stopped while loading', int(L.stopped?.n), int(L.stopped?.players), ''],
        ['Did not start', int(L.no_start?.n), int(L.no_start?.players), 'No renderer, or a load error'],
        ['Quit while loading', int(sd.n), int(sd.players), sd.rate == null ? '' : `${pct(sd.rate)} of launches${sd.delta ? `, ${inline(sd.delta)}` : ''}`],
      ]),
      L.both_platforms && '_Stopped, did not start and quit while loading are counted over both platforms._',
      L.outliers ? `_${int(L.outliers)} ${L.outliers === 1 ? 'load' : 'loads'} outside 0 to 600 seconds left out of the percentiles._` : null,
      L.versions?.length ? ['**By version**', table(['Version', 'First p50', 'First p90', 'First launches', 'Repeat p50', 'Repeat p90', 'Repeat launches'],
        L.versions.map((v) => [v.version, secs(v.first?.p50), secs(v.first?.p90), int(v.first?.n), secs(v.repeat?.p50), secs(v.repeat?.p90), int(v.repeat?.n)]))] : null),
    table: L.slowest?.length ? { columns: ['Device', 'Kind', 'Loads', 'Players', 'p50', 'p90'], rows: L.slowest.map((r) => [r.device, r.form || '', int(r.n), int(r.players), secs(r.p50), secs(r.p90)]) } : null,
  };
}

/** Graphics health: `md` is losses, Lite, flagships and versions; `table` the graphics level by device. */
export function gfxParts(G) {
  if (!G || G.empty) return { md: G?.empty ? emptyLine(G.empty) : null, table: null };
  return {
    md: blocks(
      table(['Context lost', 'Times', 'Players'], [['In play', int(G.lost.play.n), int(G.lost.play.players)], ['In the background', int(G.lost.background.n), int(G.lost.background.players)], ['While loading', int(G.lost.loading.n), int(G.lost.loading.players)], ['Quit in play', int(G.midplay_deaths?.n), int(G.midplay_deaths?.players)]]),
      G.loss_rate != null ? `**Lost in play or loading:** ${pct(G.loss_rate)} of ${int(G.launches)} launches${G.delta_loss ? ` (${inline(G.delta_loss)} against the window before)` : ''}` : null,
      G.lite?.length ? table(['Lite', 'Players', 'By device model', 'After a loss', 'Launches since', 'Still on Lite', 'Stuck'], G.lite.map((l) => [`Lite ${l.level}`, int(l.players), int(l.by_model), int(l.after_loss), int(l.launches_after), int(l.launches_lite), l.sticky == null ? '—' : pct(l.sticky)])) : null,
      G.flagships_low?.length ? ['**Flagships at level 1**', table(['Device', 'Platform', 'Players', 'At level 1', 'Capped by Lite 2', 'Auto settled there'], G.flagships_low.map((r) => [r.device, PLAT_WORD[r.platform] || r.platform || '', int(r.players), int(r.at_level_1), int(r.lite_2), int(r.auto)]))] : null,
      G.by_version?.length ? ['**Context lost by version**', table(['Version', 'In play', 'Background', 'Loading', 'Launches', 'In front, of launches'], G.by_version.map((v) => [v.version, int(v.play), int(v.background), int(v.loading), int(v.launches), v.rate == null ? '—' : pct(v.rate)]))] : null,
      G.both_platforms && '_Losses, Lite and quits in play are counted over both platforms._'),
    table: G.levels?.length ? { columns: ['Device', 'Kind', 'Players', 'Most at', 'At level 1', 'Lite', 'Flagship'], rows: G.levels.map((r) => [r.device, r.form || '', int(r.players), r.most == null ? '—' : `Level ${r.most}`, int(r.at_level_1), int(r.lite), r.flagship ? 'Yes' : '']) } : null,
  };
}

/** The first minutes: `md` is by version and where players asked for help; `table` each step for each class. */
export function funnelParts(F) {
  if (!F || F.empty) return { md: F?.empty ? emptyLine(F.empty) : null, table: null };
  return {
    md: blocks(
      `_A cohort: players whose first launch fell in the window. A step counts when it came within the first ${Math.round(F.first_secs / 60)} minutes of play._`,
      F.versions?.length ? ['**By starting version**', table(['Version', 'Players', ...F.labels], F.versions.map((v) => [`${PLAT_WORD[v.platform] || v.platform} ${v.version}`, int(v.n), ...v.shares.map((x) => (x == null ? '—' : pct(x)))]))] : null,
      F.stuck?.n ? `**Asked for help:** ${int(F.stuck.n)} times, ${int(F.stuck.players)} players${F.stuck.areas.length ? ` (${F.stuck.areas.map((a) => `${a.area} ${int(a.n)}`).join(', ')})` : ''}` : null),
    table: { columns: ['Step', ...F.classes.map((c) => `${c.label} (n ${int(c.n)})`)], rows: F.keys.map((k, i) => [F.labels[i], ...F.classes.map((c) => { const s = c.steps[i]; return s ? `${int(s.players)} · ${pct(s.share)}${s.delta && s.delta.dir !== 0 ? ` (${changeMd(s.delta)})` : ''}` : '—'; })]) },
  };
}

/** Store friction: `md` is the error rate, steps, reasons and shortage; `table` the errors by product. */
export function storeParts(S) {
  if (!S || S.empty) return { md: S?.empty ? emptyLine(S.empty) : null, table: null };
  const sh = S.shortage;
  return {
    md: blocks(
      S.error_rate != null ? `**Errors:** ${pct(S.error_rate)} of price taps (${int(S.errors)} in ${int(S.attempts)})${S.delta_error ? `, ${inline(S.delta_error)} against the window before` : ''}` : null,
      S.steps?.length ? table(['Step', 'Times'], S.steps.map((x) => [x.label, int(x.count)])) : null,
      S.reasons?.length ? ['**Why it failed**', table(['Reason', 'Kind', 'Times', 'Players'], S.reasons.map((r) => [r.code, r.kind === 'not_ready' ? 'Store not ready' : 'Error', int(r.n), int(r.players)]))] : null,
      S.unknown_reasons && '_The games send no reason with a store error yet, so every error reads as unknown._',
      S.not_ready?.length ? ['**Store not ready**', table(['Product', 'Why', 'Times', 'Players'], S.not_ready.map((r) => [r.sku, r.why, int(r.n), int(r.players)]))] : null,
      sh?.n ? ['**Short of currency**', table(['', 'Value'], [['Times short', int(sh.n)], ['Players', int(sh.players)], ['Short by, median', sh.short_p50 == null ? '—' : int(sh.short_p50)], ['Then tapped a price', int(sh.then_tapped)], ['Then bought', int(sh.then_bought)], ['Left the wardrobe unbought', int(sh.left_unbought?.n)]])] : null,
      S.both_platforms && '_The store funnel is counted over both platforms; the errors are this platform\'s own._'),
    table: S.error_rows?.length ? { columns: ['Product', 'Reason', 'Platform', 'Version', 'Times', 'Players', 'Sheet up, median'], rows: S.error_rows.map((r) => [r.sku, r.reason || 'unknown', PLAT_WORD[r.platform] || r.platform || '', r.version || '', int(r.n), int(r.players), r.sheet_secs_p50 == null ? '—' : secs(r.sheet_secs_p50)]) } : null,
  };
}

/** The window a snapshot covers, in words: "Last 14 days, Nov 25 to Dec 8, against the 14 days to Nov 24". */
export function windowWords(d) {
  if (!d?.to) return `Last ${d?.window_days || 14} days`;
  const span = `Last ${d.window_days} days${d.from ? `, ${day(d.from)} to ${day(d.to)}` : `, to ${day(d.to)}`}`;
  return `${span}${d.prev_to ? `, against the ${d.window_days} days to ${day(d.prev_to)}` : ', nothing earlier to compare yet'}`;
}

/** Every diagnostics section, each under its own heading. */
export function diagnosticsMd(d, level = '###') {
  if (!d) return null;
  const part = (key, view, parts) => [`${level} ${diagTitle(key, view)}`, parts.md, parts.table && table(parts.table.columns, parts.table.rows)];
  return blocks(`_${windowWords(d)}._${d.truncated ? ' _The sync hit its row limit: some players are missing._' : ''}`,
    part('load', d.load, loadParts(d.load)), part('gfx', d.gfx, gfxParts(d.gfx)), part('funnel', d.funnel, funnelParts(d.funnel)), part('store', d.store, storeParts(d.store)));
}

/**
 * A digest of a body as the API gave it: for a game, its regressions and diagnostics; for the overview, each game's
 * regressions. Nothing is read off the page.
 */
export function digestMd(body, { title, lines = [] } = {}) {
  const head = lines.filter(Boolean).join('  \n');
  if (Array.isArray(body?.games)) {
    return `${blocks(`# ${title} — regressions digest`, head, body.games.map((g) => [`## ${g.game.name}`,
      g.alerts?.length || g.state === 'live' ? alertsMd(g.alerts, g.alerts_status) : `_${g.state_label}: not live, nothing watched_`]))}\n`;
  }
  const d = body?.extras?.diagnostics;
  return `${blocks(`# ${title} — diagnostics digest`, head, '## Regressions', alertsMd(body?.alerts, body?.alerts_status), d && ['## Diagnostics', diagnosticsMd(d)])}\n`;
}
