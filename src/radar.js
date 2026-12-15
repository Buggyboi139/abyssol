// Radar Cockpit: the signed-in dashboard. Both games load side by side from /api/game, and every number on the page is
// a field of that answer (server/metrics.js buildGame). Nothing is invented here: a missing field reads as a dash or as
// the reason the server gives for it.
import './radar.css';
import { watchCalendar } from './calendar.js';
import { dayStart, REPORT_ZONE } from '../server/zone.js';
import { slugs } from './routes.js';
import { api, explain, Unauthorized } from './api.js';
import { exportReport } from './report.js';
import { fmt, ago, day, hour, dateOf, deltaText } from './format.js';

const C = { cyan: '#38bdf8', em: '#10b981', pink: '#f472b6', sky: '#60a5fa', amber: '#f59e0b', red: '#f43f5e', violet: '#a78bfa', ice: '#a5f3fc', slate: '#94a3b8' };
const GAME_COLOR = { 'pearl-tide': C.pink, 'chillwater-lake': C.sky };
const GAME_SHORT = { 'pearl-tide': 'PT', 'chillwater-lake': 'CW' };
const GAME_NAME = { 'pearl-tide': 'Pearl Tide', 'chillwater-lake': 'Chillwater Lake' };
const PLAT = { all: 'All platforms', ios: 'iOS', android: 'Google Play' };
const PLAT_SHORT = { all: 'All', ios: 'iOS', android: 'Play' };
const SERIES = [
  { key: 'active', label: 'Active', color: C.cyan },
  { key: 'returning', label: 'Returning', color: C.em },
  { key: 'new', label: 'New', color: C.violet },
  { key: 'downloads', label: 'Downloads', color: C.ice },
];
const VIEWS = [
  { id: 'now', label: 'Now 24h' }, { id: 'players', label: 'Players' }, { id: 'reviews', label: 'Reviews' },
  { id: 'bench', label: 'Benchmarks' }, { id: 'big', label: 'Big Picture' }, { id: 'diag', label: 'Diagnostics' },
];
// Rows where less is better (config/benchmarks.json marks them "lower": true).
const LOWER = new Set(['user_loss']);
const AREA_C = { Sea: '#38bdf8', Reef: '#34d399', House: '#f472b6', Home: '#f472b6', Shore: '#22d3ee', Boat: '#60a5fa', Cabin: '#c084fc', Lake: '#38bdf8', Dock: '#22d3ee', Shop: '#fbbf24', Unassigned: '#64748b' };
const PALETTE = ['#38bdf8', '#34d399', '#f472b6', '#c084fc', '#fbbf24', '#22d3ee', '#fb7185', '#a3e635'];
const SYNC_C = { ok: C.em, stale: C.amber, waiting: C.amber, error: C.red, off: C.slate, never: C.slate };
// Report pages (src/report.js reportPart) behind each section's "Current section" export.
const SECTION_PAGES = { now: ['home'], players: ['people'], reviews: ['listing'], bench: ['bench'], big: ['ret', 'funnel', 'money', 'listing', 'channel'], diag: ['diagnostics', 'sync'] };
// Saved links and pushes (src/routes.js) land on a section and a panel in it.
const ROUTE_VIEW = { home: 'now', portfolio: 'now', diagnostics: 'diag', checkout: 'diag', loads: 'diag', graphics: 'diag', breakdown: 'big' };
const ROUTE_FOCUS = { diagnostics: 'alerts', checkout: 'checkout', loads: 'load', graphics: 'gfx', breakdown: 'funnel' };

const ICON = {
  chev: '<path d="M9 6l6 6-6 6"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>',
  ok: '<path d="M5 12l5 5 9-10"/>',
  star: '<path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.3L12 17.5 6.5 20.4l1-6.3L3 9.7l6.2-.9z" fill="currentColor" stroke="none"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  link: '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  gauge: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-6"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M3 4h2l2.5 11h11L21 8H7"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 13a8 8 0 0 0 14.5 4.5L20 16"/><path d="M4 3v5h5M20 21v-5h-5"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
  out: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5M5 12h11"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  save: '<path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  funnel: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6"/>',
};
const ico = (k, extra = '') => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"${extra ? ' ' + extra : ''}>${ICON[k]}</svg>`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sum = (xs) => xs.reduce((a, b) => a + (b || 0), 0);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const int = (v) => fmt(v, 'int');
const usd = (v) => fmt(v, 'usd');
const pct = (v) => fmt(v, 'pct');
const plural = (n, one, many = one + 's') => `${int(n)} ${n === 1 ? one : many}`;
const shortOf = (slug) => GAME_SHORT[slug] || String(slug).slice(0, 2).toUpperCase();
const colorOf = (slug) => GAME_COLOR[slug] || C.cyan;
const gameDot = (slug) => `<span class="gdot" style="color:${colorOf(slug)}" aria-hidden="true"></span>`;
const hourTick = new Intl.DateTimeFormat('en-US', { timeZone: REPORT_ZONE, hour: 'numeric' });
const stamp = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? dateOf(iso) : '—');
const ftueNumber = (key) => parseInt(String(key), 10) || 0;
const dur = (secs) => (!isNum(secs) ? '—' : secs < 90 ? `${Math.round(secs)} s` : fmt(secs, 'mins'));
function areaColor(name) {
  if (AREA_C[name]) return AREA_C[name];
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
// "393x852_3" is a screen: 393 × 852 points at 3×.
function device(name, form) {
  const m = /^(\d+)x(\d+)(?:_([\d.]+))?$/.exec(String(name || ''));
  const forms = { iphone: 'iPhone', ipad: 'iPad', android: 'Android' };
  if (!m) return String(name || '?');
  return `${forms[form] ? forms[form] + ' ' : ''}${m[1]}×${m[2]}${m[3] ? ` @${m[3]}×` : ''}`;
}
function delta(d, label = '') {
  if (!d) return '';
  const text = deltaText(d), arrow = d.unit === 'new' || d.dir === 0 ? '' : d.dir > 0 ? '▲' : '▼';
  const cls = d.good === true ? 'mv-up' : d.good === false ? 'mv-dn' : 'faint';
  return `<span class="${cls} tiny" title="Against the period before">${arrow}${esc(text)}${label ? ' ' + esc(label) : ''}</span>`;
}
const emptyBox = (e, fallback = 'No data yet') => `<div class="empty">${esc(e?.badge || fallback)}${e?.text ? `<div class="tiny">${esc(e.text)}</div>` : ''}</div>`;

// ======================================================== charts
let uid = 0;
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  // Each of these splits into four readable gridline steps.
  for (const m of [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
function segPath(vals, x, y, from, to) {
  let d = '', pen = false;
  for (let i = from; i <= to; i++) {
    const v = vals[i];
    if (v == null) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  }
  return d;
}
function areaPath(vals, x, y, base, to) {
  let d = '', start = null;
  const close = (end) => { if (start != null) d += `L${x(end).toFixed(1)},${base}L${x(start).toFixed(1)},${base}Z`; start = null; };
  for (let i = 0; i <= to; i++) {
    const v = vals[i];
    if (v == null) { close(i - 1); continue; }
    d += `${start == null ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    if (start == null) start = i;
  }
  close(to);
  return d;
}
/** A scrubbable line chart. cfg: { labels, xFmt, yFmt, series: [{ key, color, values, area, dashFrom, dash, width, hidden }], onScrub, initial }. */
function mountLine(host, cfg) {
  const W = Math.max(260, Math.round(host.clientWidth || 340)), H = cfg.height || 220;
  const pl = 40, pr = 12, pt = 14, pb = 26, iw = W - pl - pr, ih = H - pt - pb, n = cfg.labels.length, base = pt + ih;
  const vis = cfg.series.filter((s) => !s.hidden);
  const max = niceMax(Math.max(0, ...vis.flatMap((s) => s.values.filter(isNum))) * 1.08);
  const x = (i) => pl + (n <= 1 ? iw / 2 : (i * iw) / (n - 1));
  const y = (v) => pt + ih - (v / max) * ih;
  const id = 'rc' + ++uid;
  let g = '<g class="grid">', ax = '<g class="axis">';
  for (let k = 0; k <= 4; k++) {
    const v = (max * k) / 4, yy = y(v).toFixed(1);
    g += `<line x1="${pl}" x2="${W - pr}" y1="${yy}" y2="${yy}"/>`;
    ax += `<text x="${pl - 6}" y="${+yy + 3.5}" text-anchor="end">${esc(cfg.yFmt(v))}</text>`;
  }
  const ticks = Math.min(n, W < 420 ? 4 : 6);
  for (let k = 0; k < ticks; k++) {
    const i = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
    ax += `<text x="${x(i).toFixed(1)}" y="${H - 7}" text-anchor="${ticks === 1 ? 'middle' : k === 0 ? 'start' : k === ticks - 1 ? 'end' : 'middle'}">${esc(cfg.xFmt(cfg.labels[i], i))}</text>`;
  }
  g += '</g>'; ax += '</g>';
  let defs = '<defs>', paths = '';
  vis.forEach((s, si) => {
    const gid = `${id}g${si}`;
    defs += `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".28"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient>`;
    const solidTo = s.dashFrom != null ? Math.max(0, s.dashFrom - 1) : n - 1;
    if (s.area) paths += `<path d="${areaPath(s.values, x, y, base, n - 1)}" fill="url(#${gid})"/>`;
    paths += `<path d="${segPath(s.values, x, y, 0, solidTo)}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2.2}" stroke-linejoin="round" stroke-linecap="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''} style="filter:drop-shadow(0 0 4px ${s.color}88)"/>`;
    if (s.dashFrom != null && s.dashFrom < n) paths += `<path d="${segPath(s.values, x, y, solidTo, n - 1)}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2.2}" stroke-dasharray="4 4" stroke-linecap="round"/>`;
  });
  defs += '</defs>';
  const dots = vis.map((s) => `<circle r="4.5" fill="${s.color}" stroke="#060a14" stroke-width="2" style="filter:drop-shadow(0 0 6px ${s.color})"/>`).join('');
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(cfg.aria || 'Chart')}">${defs}${g}${ax}${paths}<line class="beam" y1="${pt}" y2="${base}"/><g class="dots">${dots}</g><rect x="${pl}" y="${pt}" width="${iw}" height="${ih}" fill="transparent" style="cursor:crosshair"/></svg>`;
  const svg = host.firstChild, beam = svg.querySelector('.beam'), dotEls = [...svg.querySelectorAll('.dots circle')];
  function set(i) {
    if (!n) return;
    i = clamp(i, 0, n - 1);
    beam.setAttribute('x1', x(i)); beam.setAttribute('x2', x(i));
    dotEls.forEach((c, k) => {
      const v = vis[k].values[i];
      if (!isNum(v)) c.setAttribute('opacity', 0);
      else { c.setAttribute('opacity', 1); c.setAttribute('cx', x(i)); c.setAttribute('cy', y(v)); }
    });
    cfg.onScrub?.(i);
  }
  const idxAt = (e) => { const r = svg.getBoundingClientRect(); const px = ((e.clientX - r.left) * W) / r.width; return Math.round(((px - pl) / iw) * (n - 1)); };
  let drag = false;
  svg.addEventListener('pointerdown', (e) => { drag = true; set(idxAt(e)); });
  svg.addEventListener('pointermove', (e) => { if (drag || e.pointerType === 'mouse') set(idxAt(e)); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) svg.addEventListener(t, () => { drag = false; });
  set(cfg.initial == null ? n - 1 : cfg.initial);
  return { set };
}
/** Grouped bars. cfg: { labels, xFmt, yFmt, groups: [{ color, values }], onScrub, initial }. */
function mountBars(host, cfg) {
  const W = Math.max(260, Math.round(host.clientWidth || 340)), H = cfg.height || 190;
  const pl = 40, pr = 8, pt = 12, pb = 26, iw = W - pl - pr, ih = H - pt - pb, n = cfg.labels.length, base = pt + ih;
  const max = niceMax(Math.max(0, ...cfg.groups.flatMap((g) => g.values.filter(isNum))) * 1.08);
  const slot = iw / Math.max(1, n), gw = Math.max(2, slot * 0.72), bw = gw / cfg.groups.length;
  const y = (v) => pt + ih - (v / max) * ih;
  let s = '<g class="grid">', ax = '<g class="axis">';
  for (let k = 0; k <= 4; k++) { const v = (max * k) / 4, yy = y(v).toFixed(1); s += `<line x1="${pl}" x2="${W - pr}" y1="${yy}" y2="${yy}"/>`; ax += `<text x="${pl - 6}" y="${+yy + 3.5}" text-anchor="end">${esc(cfg.yFmt(v))}</text>`; }
  const ticks = Math.min(n, W < 420 ? 5 : 7);
  for (let k = 0; k < ticks; k++) {
    const i = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
    const last = k === ticks - 1 && ticks > 1, first = k === 0 && ticks > 1;
    ax += `<text x="${(pl + slot * (i + (last ? 1 : first ? 0 : 0.5))).toFixed(1)}" y="${H - 7}" text-anchor="${last ? 'end' : first ? 'start' : 'middle'}">${esc(cfg.xFmt(cfg.labels[i], i))}</text>`;
  }
  s += '</g>'; ax += '</g>';
  let bars = '';
  for (let i = 0; i < n; i++) cfg.groups.forEach((g, gi) => {
    const v = g.values[i];
    if (!isNum(v) || v <= 0) return;
    const bx = pl + slot * i + (slot - gw) / 2 + gi * bw, by = y(v);
    bars += `<rect data-i="${i}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(1, bw - (cfg.groups.length > 1 ? 1.5 : 1)).toFixed(1)}" height="${(base - by).toFixed(1)}" rx="${Math.min(3, bw / 3).toFixed(1)}" fill="${g.color}" opacity=".8"/>`;
  });
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(cfg.aria || 'Bar chart')}">${s}${ax}<rect class="hl" y="${pt}" height="${ih}" width="${slot}" fill="rgba(56,189,248,.1)" rx="4"/>${bars}<rect x="${pl}" y="${pt}" width="${iw}" height="${ih}" fill="transparent" style="cursor:crosshair"/></svg>`;
  const svg = host.firstChild, hl = svg.querySelector('.hl'), rects = [...svg.querySelectorAll('rect[data-i]')];
  function set(i) {
    if (!n) return;
    i = clamp(i, 0, n - 1);
    hl.setAttribute('x', pl + slot * i);
    rects.forEach((r) => r.setAttribute('opacity', +r.dataset.i === i ? 1 : 0.55));
    cfg.onScrub?.(i);
  }
  const idxAt = (e) => { const r = svg.getBoundingClientRect(); return Math.floor(((((e.clientX - r.left) * W) / r.width) - pl) / slot); };
  let drag = false;
  svg.addEventListener('pointerdown', (e) => { drag = true; set(idxAt(e)); });
  svg.addEventListener('pointermove', (e) => { if (drag || e.pointerType === 'mouse') set(idxAt(e)); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) svg.addEventListener(t, () => { drag = false; });
  set(cfg.initial == null ? n - 1 : cfg.initial);
}
function sparkSVG(vals, color) {
  const v = vals.map((x) => (isNum(x) ? x : null)), n = v.length, nums = v.filter((x) => x != null);
  if (nums.length < 2) return `<svg viewBox="0 0 120 40" preserveAspectRatio="none" aria-hidden="true"><line x1="0" x2="120" y1="36" y2="36" stroke="${color}" stroke-dasharray="3 4" opacity=".4" vector-effect="non-scaling-stroke"/></svg>`;
  const max = Math.max(...nums) * 1.1 || 1;
  const x = (i) => (i * 120) / (n - 1), y = (q) => 38 - (q / max) * 34;
  const gid = 'sp' + ++uid, lastI = v.map((q, i) => (q == null ? -1 : i)).filter((i) => i >= 0).pop();
  return `<svg viewBox="0 0 120 40" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".4"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${areaPath(v, x, y, 40, n - 1)}" fill="url(#${gid})"/><path d="${segPath(v, x, y, 0, n - 1)}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" style="filter:drop-shadow(0 0 3px ${color})"/><circle cx="${x(lastI)}" cy="${y(v[lastI])}" r="2.4" fill="#fff"/></svg>`;
}

// ======================================================== benchmark spectrum
function spectrumModel(row, values) {
  const inv = LOWER.has(row.id);
  const L = row.percentiles ? { low: '25th pct', average: 'Median', high: '75th pct', top: 'Top' } : { low: 'Low end', average: 'Average', high: 'High end', top: 'Top games' };
  const anchors = [];
  for (const k of ['low', 'average', 'high', 'top']) {
    const v = row[k];
    if (isNum(v) && (!anchors.length || v > anchors.at(-1).v)) anchors.push({ k, v, label: L[k] });
  }
  const FR = { 1: [0.5], 2: [0.32, 0.68], 3: [0.22, 0.5, 0.78], 4: [0.16, 0.4, 0.64, 0.84] }[anchors.length] || [];
  anchors.forEach((a, i) => { a.pos = FR[i]; });
  const vmax = Math.max(0, ...values.filter(isNum));
  const last = anchors.length ? anchors.at(-1).v : vmax || 1;
  const pts = [];
  if (!anchors.length || anchors[0].v > 0) pts.push({ v: 0, pos: 0.02 }); else anchors[0].pos = 0.05;
  anchors.forEach((a) => pts.push({ v: a.v, pos: a.pos }));
  pts.push({ v: Math.max(last * 1.6, vmax * 1.08, last + 1e-9), pos: 0.98 });
  const map = (v) => {
    if (!isNum(v)) return null;
    let p = pts.at(-1).pos;
    if (v <= pts[0].v) p = pts[0].pos;
    else for (let i = 1; i < pts.length; i++) if (v <= pts[i].v) { const a = pts[i - 1], b = pts[i]; p = a.pos + ((v - a.v) / (b.v - a.v)) * (b.pos - a.pos); break; }
    return inv ? 1 - p : p;
  };
  return { anchors: anchors.map((a) => ({ ...a, pos: inv ? 1 - a.pos : a.pos })), map };
}
function valueColor(r) {
  if (!r || r.value == null || r.early || !r.tone) return C.slate;
  if (r.tone === 'good') return C.em;
  if (r.tone === 'flat') return C.cyan;
  const deep = LOWER.has(r.id) ? isNum(r.high) && r.value > r.high : isNum(r.low) && r.value < r.low;
  return deep ? C.red : C.amber;
}
function toneChip(r) {
  if (r.value == null) return '';
  if (r.early || !r.tone) return 'Early read';
  return r.short || r.verdict || '';
}
const chipClass = (r) => (r.value == null || r.early || !r.tone ? '' : r.tone === 'good' ? 'good' : r.tone === 'flat' ? 'info' : valueColor(r) === C.red ? 'bad' : 'warn');
function takeaway(r) {
  if (r.value == null) return r.need || 'No figure yet';
  if (r.early || !r.tone) return `Early read: ${fmt(r.value, r.format)} so far`;
  return r.verdict || r.short || fmt(r.value, r.format);
}
/** items: [{ slug, row }] sharing one benchmark id. */
function spectrumHTML(items) {
  const ref = items.find((x) => ['low', 'average', 'high', 'top'].some((k) => isNum(x.row[k])))?.row || items[0].row;
  const m = spectrumModel(ref, items.map((x) => x.row.value)), n = m.anchors.length;
  const ticks = m.anchors.map((a, i) => `<span class="tk${i % 2 ? ' lo' : ''}${n > 1 && a.pos < 0.2 ? ' l' : ''}${n > 1 && a.pos > 0.8 ? ' r' : ''}" style="left:${(a.pos * 100).toFixed(1)}%"><em><b>${esc(a.label)}</b>${esc(fmt(a.v, ref.format))}</em></span>`).join('');
  const shown = items.filter((x) => x.row.value != null);
  const dots = shown.map((x, i) => {
    const p = m.map(x.row.value), early = x.row.early || !x.row.tone;
    return `<span class="dot${early ? ' early' : ''}${i % 2 ? ' b' : ''}" style="left:${(p * 100).toFixed(1)}%;--c:${valueColor(x.row)};--g:${colorOf(x.slug)}" title="${esc(GAME_NAME[x.slug] || x.slug)}: ${esc(fmt(x.row.value, ref.format))}"><em style="color:${colorOf(x.slug)}">${items.length > 1 ? shortOf(x.slug) + ' ' : ''}${esc(fmt(x.row.value, ref.format))}</em></span>`;
  }).join('');
  const none = !shown.length ? `<span class="spec-none">${esc(items[0].row.need || 'Waiting for more data')}</span>` : '';
  return `<div class="spec${shown.length > 1 ? ' two' : ''}${!n ? ' bare' : ''}" role="img" aria-label="${esc(ref.label)} against the benchmark"><span class="tr"></span>${ticks}${dots}${none}</div>`;
}
function targetBar(r, label) {
  if (!r) return `<div class="tbar"><div class="lbl"><span>${esc(label)}</span><b class="faint">—</b></div><div class="tneed">No benchmark for this view</div></div>`;
  const mid = r.average, hi = r.high, v = r.value, col = valueColor(r);
  const top = Math.max((hi ?? mid ?? 1) * 1.18, (v ?? 0) * 1.08, 1e-9);
  const pc = (q) => clamp((q / top) * 100, 0, 100).toFixed(1);
  const early = v != null && (r.early || !r.tone);
  return `<div class="tbar"><div class="lbl"><span>${esc(label)}</span><b style="color:${col}">${esc(fmt(v, r.format))}${early ? ' <span class="tiny faint">early</span>' : ''}</b></div>
    <div class="track" style="--c:${col}">${v != null ? `<span class="fill" style="width:${pc(v)}%"></span>` : ''}${isNum(mid) ? `<span class="mid" style="left:${pc(mid)}%"><em>${r.percentiles ? 'median' : 'typical'} ${esc(fmt(mid, r.format))}</em></span>` : ''}${isNum(hi) ? `<span class="hi" style="left:${pc(hi)}%" title="${r.percentiles ? '75th percentile' : 'High end'}: ${esc(fmt(hi, r.format))}"></span>` : ''}</div>
    ${v == null ? `<div class="tneed">Waiting for more data · ${esc(r.need || 'No figure yet')}</div>` : ''}</div>`;
}

// ======================================================== the dashboard
export function radar(root, { slug, platform = 'all', days = 7, page = 'home', notify, signOut, expired }) {
  const hash = location.hash || '';
  const deepGame = /^#\/game\//.test(hash);
  let stored = null;
  try { stored = JSON.parse(sessionStorage.getItem('abyssol.nav') || 'null'); } catch { /* private mode */ }
  const S = {
    game: deepGame && slugs.includes(slug) ? slug : 'both',
    plat: platform, days, h48: false,
    view: page !== 'home' && page !== 'portfolio' ? ROUTE_VIEW[page] || 'now' : (VIEWS.some((v) => v.id === stored?.view) ? stored.view : 'now'),
    on: { active: true, returning: true, new: true, downloads: true },
    pf: 'all', rf: 'all', ret: 'all', bench: days === 7 ? 7 : 30, open: new Set(), pick: slugs[0],
  };
  let pendingFocus = ROUTE_FOCUS[page] ? { slug: deepGame ? slug : null, panel: ROUTE_FOCUS[page] } : null;
  let views = {}, errors = {}, benchViews = {}, benchKey = '', loaded = false, busy = false, seqNo = 0, closed = false, retryTimer, toastTimer;

  document.documentElement.classList.add('radar');
  root.innerHTML = `<div class="rc" id="rc">
    <div class="rc-top" id="rc-top">
      <header class="bar">
        <div class="brand"><svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><defs><radialGradient id="rc-lg" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#38bdf8" stop-opacity=".9"/><stop offset="1" stop-color="#38bdf8" stop-opacity="0"/></radialGradient></defs><circle cx="16" cy="16" r="14" fill="none" stroke="rgba(56,189,248,.35)"/><circle cx="16" cy="16" r="9" fill="none" stroke="rgba(56,189,248,.25)"/><path d="M16 16 L27 9" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/><circle cx="16" cy="16" r="5" fill="url(#rc-lg)"/><circle cx="23" cy="20" r="2" fill="#10b981"/></svg><span>Abyssol</span></div>
        <div class="counters" aria-live="polite"><div class="ctr"><b id="rc-ctr-active" style="color:var(--cyan)">—</b><span>Active 24h</span></div><div class="ctr"><b id="rc-ctr-rev" style="color:#6ee7b7">—</b><span>Rev 24h</span></div></div>
        <div class="acts">
          <button class="iconbtn" type="button" data-act="refresh" aria-label="Refresh" title="Refresh">${ico('sync')}</button>
          <button class="iconbtn bell" type="button" data-act="notify" aria-label="Notifications" title="Notifications">${ico('bell')}<i class="bell-dot" id="rc-bell-dot" hidden></i></button>
          <button class="copy" type="button" data-act="export" aria-haspopup="dialog" aria-label="Copy Markdown report">${ico('copy')}<span>Copy MD</span></button>
          <button class="iconbtn" type="button" data-act="signout" aria-label="Sign out" title="Sign out">${ico('out')}</button>
        </div>
        <span class="brk" aria-hidden="true"></span>
        <div class="filters">
          <div class="seg" role="group" aria-label="Game"><button type="button" data-game="both">Both</button>${slugs.map((s) => `<button type="button" data-game="${s}" title="${esc(GAME_NAME[s] || s)}">${shortOf(s)}</button>`).join('')}</div>
          <div class="seg" role="group" aria-label="Platform">${['all', 'ios', 'android'].map((p) => `<button type="button" data-plat="${p}">${PLAT_SHORT[p]}</button>`).join('')}</div>
        </div>
      </header>
      <nav class="rail" role="tablist" aria-label="Sections" id="rc-rail"></nav>
    </div>
    <main id="rc-main">${VIEWS.map((v) => `<section class="view" id="rv-${v.id}" role="tabpanel" aria-labelledby="rt-${v.id}"></section>`).join('')}</main>
    <div class="toast" id="rc-toast" role="status" aria-live="polite"></div>
    <dialog class="rc-sheet" id="rc-sheet" aria-labelledby="rcx-title"></dialog>
  </div>`;
  const app = root.querySelector('#rc'), $ = (q, el = app) => el.querySelector(q), $$ = (q, el = app) => [...el.querySelectorAll(q)];

  // ------------------------------------------------ data
  const inScope = () => (S.game === 'both' ? slugs : [S.game]).filter((s) => views[s]);
  const isLive = (v) => !!(v && v.state === 'live' && v.extras?.analysis);
  const liveScope = () => inScope().filter((s) => isLive(views[s]));
  const nameOf = (s) => views[s]?.game?.name || GAME_NAME[s] || s;
  const rowsOf = (s, src = views) => src[s]?.extras?.benchmarks?.rows || [];
  const rowOf = (s, id, src = views) => rowsOf(s, src).find((r) => r.id === id) || null;
  const playersOf = (s) => (views[s]?.extras?.stories?.players || []).map((p) => ({ ...p, slug: s }));
  const reviewsOf = (s) => (views[s]?.extras?.listing?.reviews || []).map((r) => ({ ...r, slug: s }));
  const allPlayers = () => inScope().flatMap(playersOf).sort((a, b) => Date.parse(b.last_seen) - Date.parse(a.last_seen));
  const allReviews = () => inScope().flatMap(reviewsOf).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
  const benchIds = () => new Set(inScope().flatMap((s) => rowsOf(s).map((r) => r.id)));
  const alertsOf = (s) => views[s]?.alerts || [];

  async function load({ quiet = false } = {}) {
    clearTimeout(retryTimer);
    const seq = ++seqNo;
    busy = true;
    app.setAttribute('aria-busy', 'true');
    $('[data-act="refresh"]').classList.add('spin');
    if (!quiet || !loaded) paintLoading();
    const results = await Promise.allSettled(slugs.map((s) => api.game(s, S.days + 'd', S.plat)));
    if (seq !== seqNo || closed) return;
    busy = false;
    app.removeAttribute('aria-busy');
    $('[data-act="refresh"]').classList.remove('spin');
    if (results.some((r) => r.status === 'rejected' && r.reason instanceof Unauthorized)) return expired();
    const next = {}, errs = {};
    results.forEach((r, i) => {
      if (r.status === 'fulfilled' && r.value?.game?.slug === slugs[i]) next[slugs[i]] = r.value;
      else { errs[slugs[i]] = r.status === 'rejected' ? explain(r.reason) : 'The answer was for another game.'; if (r.status === 'rejected') console.error(r.reason); }
    });
    // Keep what was on screen when a quiet refresh fails for one game.
    for (const s of Object.keys(errs)) if (quiet && views[s] && views[s].days === S.days && views[s].platform === S.plat) next[s] = views[s];
    views = next; errors = errs; benchViews = {}; benchKey = ''; loaded = true;
    if (!Object.keys(views).length) return paintError();
    render({ keepScroll: quiet });
    if (pendingFocus) { const f = pendingFocus; pendingFocus = null; requestAnimationFrame(() => focusPanel(f.panel, f.slug)); }
    // Give the midnight pull time to finish: a live game with no reading for today yet is asked again in a minute.
    const early = Object.values(views).some((v) => v.state === 'live' && !v.today && Date.parse(v.generated_at) - dayStart(v.to) < 10 * 60000);
    if (early) retryTimer = setTimeout(() => { if (!document.hidden && !closed) load({ quiet: true }); }, 60000);
  }
  function paintLoading() {
    const box = `<div class="grid2">${slugs.map((s) => `<div class="panel skel"><div class="row">${gameDot(s)}<b>${esc(GAME_NAME[s] || s)}</b></div><div class="tiny faint" style="margin-top:6px">Loading…</div></div>`).join('')}</div>`;
    for (const v of VIEWS) { const el = $('#rv-' + v.id); el.classList.toggle('on', v.id === S.view); if (v.id === S.view) el.innerHTML = box; }
    renderChrome();
  }
  function paintError() {
    const msg = Object.entries(errors).map(([s, m]) => `${GAME_NAME[s] || s}: ${m}`).join(' · ') || 'Something went wrong.';
    for (const v of VIEWS) { const el = $('#rv-' + v.id); el.classList.toggle('on', v.id === S.view); el.innerHTML = v.id === S.view ? `<div class="panel" role="alert"><b>Couldn't load the dashboard</b><p class="muted small">${esc(msg)}</p><button class="btn-wide" type="button" data-act="retry">Try again</button></div>` : ''; }
    renderChrome();
  }
  async function loadBench() {
    const key = `${S.bench}|${S.plat}`;
    if (S.bench === S.days || benchKey === key) return;
    benchKey = key;
    const seq = seqNo;
    const results = await Promise.allSettled(slugs.map((s) => api.game(s, S.bench + 'd', S.plat)));
    if (seq !== seqNo || closed || benchKey !== key) return;
    if (results.some((r) => r.status === 'rejected' && r.reason instanceof Unauthorized)) return expired();
    benchViews = Object.fromEntries(results.flatMap((r, i) => (r.status === 'fulfilled' ? [[slugs[i], r.value]] : [])));
    if (S.view === 'bench') renderBench();
  }

  // ------------------------------------------------ shell
  function saveNav() {
    const q = new URLSearchParams({ range: S.days + 'd', platform: S.plat });
    const next = (S.game === 'both' ? '#/overview?' : `#/game/${S.game}?`) + q;
    if (location.hash !== next) history.replaceState(history.state, '', next);
    try { sessionStorage.setItem('abyssol.nav', JSON.stringify({ view: S.view })); } catch { /* private mode */ }
  }
  function renderChrome() {
    $$('[data-game]', $('.filters')).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.game === S.game)));
    $$('[data-plat]', $('.filters')).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.plat === S.plat)));
    const live = liveScope().map((s) => views[s].today?.last24h).filter(Boolean);
    const act = live.map((t) => t.active).filter(isNum), rev = live.map((t) => t.revenue).filter(isNum);
    $('#rc-ctr-active').textContent = act.length ? int(sum(act)) : '—';
    $('#rc-ctr-rev').textContent = rev.length ? usd(sum(rev)) : '—';
    const anyAlert = Object.values(views).some((v) => v.alerts?.length);
    $('#rc-bell-dot').hidden = !anyAlert;
    $('[data-act="notify"]').setAttribute('aria-label', anyAlert ? 'Notifications · open regression alerts' : 'Notifications');
    const counts = { players: allPlayers().length, reviews: allReviews().length, bench: benchIds().size, diag: inScope().reduce((a, s) => a + alertsOf(s).length, 0) };
    $('#rc-rail').innerHTML = VIEWS.map((v) => {
      const n = counts[v.id];
      const badge = !loaded || n == null ? '' : v.id === 'diag' ? (n ? `<span class="n bad">${n}</span>` : '') : `<span class="n">${n}</span>`;
      return `<button class="pill" role="tab" type="button" id="rt-${v.id}" data-view="${v.id}" aria-selected="${S.view === v.id}" aria-controls="rv-${v.id}" tabindex="${S.view === v.id ? 0 : -1}">${v.label}${badge}</button>`;
    }).join('');
    const top = $('#rc-top');
    if (top) document.documentElement.style.scrollPaddingTop = top.offsetHeight + 12 + 'px';
  }
  const RENDER = { now: renderNow, players: renderPlayers, reviews: renderReviews, bench: renderBench, big: renderBig, diag: renderDiag };
  function render({ keepScroll = true } = {}) {
    const y = window.scrollY;
    renderChrome();
    for (const v of VIEWS) { const el = $('#rv-' + v.id); el.classList.toggle('on', v.id === S.view); if (v.id !== S.view) el.innerHTML = ''; }
    RENDER[S.view]();
    saveNav();
    if (keepScroll) window.scrollTo(0, y);
  }
  function show(view, { scroll = true } = {}) {
    S.view = view;
    render({ keepScroll: !scroll });
    if (scroll) window.scrollTo({ top: 0 });
    $('#rt-' + view)?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  function toast(msg) {
    const t = $('#rc-toast');
    t.textContent = msg; t.classList.add('on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2400);
  }
  function focusEl(id) {
    const t = document.getElementById(id);
    if (!t) return false;
    t.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash');
    return true;
  }
  // A panel: alerts, load, gfx, checkout (Diagnostics) or funnel (Big Picture), for one game or the first that has it.
  function focusPanel(panel, slug) {
    const view = panel === 'funnel' ? 'big' : 'diag';
    if (S.view !== view) show(view);
    const order = slug ? [slug, ...inScope()] : inScope();
    requestAnimationFrame(() => {
      if (panel === 'alerts') return focusEl('rc-alerts');
      for (const s of order) if (focusEl(panel === 'funnel' ? `big-${s}-funnel` : `diag-${s}-${panel}`)) return;
    });
  }

  // ======================================================== NOW
  function horizonVerdict(s) {
    const v = views[s], live = Object.values(v.game.platforms || {}).filter((p) => p.status === 'live' && p.launched).map((p) => p.launched).sort()[0];
    const dayN = live ? Math.round((Date.parse(v.to) - Date.parse(live)) / 86400000) + 1 : null;
    const graded = rowsOf(s).filter((r) => r.value != null && !r.early && r.tone);
    const good = graded.filter((r) => r.tone === 'good').length, bad = graded.filter((r) => r.tone === 'bad').length;
    if (alertsOf(s).length) return { text: `Needs attention · ${plural(alertsOf(s).length, 'open alert')}`, c: C.red, i: 'alert' };
    if (dayN != null && dayN < 14) return { text: `Early launch · day ${dayN}`, c: C.amber, i: 'gauge' };
    if (!graded.length) return { text: 'Early launch · waiting for graded benchmarks', c: C.amber, i: 'gauge' };
    if (bad > good) return { text: `Needs attention · ${bad} of ${graded.length} benchmarks behind`, c: C.amber, i: 'alert' };
    if (good * 2 >= graded.length) return { text: 'Beating typical indie launch', c: C.em, i: 'up' };
    return { text: 'Tracking typical indie launch', c: C.cyan, i: 'gauge' };
  }
  function seriesOf(v, id) { return v.charts?.players?.series?.find((x) => x.id === id) || null; }
  function horizonCard(s) {
    const v = views[s], col = colorOf(s);
    if (!isLive(v)) {
      return `<article class="panel horizon" style="--g:${col}"><div class="hz-head"><div class="hz-title">${esc(nameOf(s))}</div><span class="chip">${esc(v?.state_label || 'Unavailable')}</span></div>
        <div class="empty" style="margin-top:12px">${esc(errors[s] || (v ? `${v.state_label} · No live data yet` : 'Not loaded'))}</div></article>`;
    }
    const t = v.today, d = t?.last24h || {}, a = v.extras.analysis.today || {}, L = v.extras.listing;
    const dl = v.charts.downloads?.today ?? a.i ?? null, dlEst = v.charts.downloads?.today == null && a.estimated && a.i != null;
    const vals = { active: d.active, new: d.new, returning: d.returning, downloads: dl };
    const mx = Math.max(1, ...Object.values(vals).filter(isNum));
    const met = (k, lbl, c) => `<div class="met" style="--c:${c}"><b>${int(vals[k])}</b><span>${lbl}</span><i style="width:${isNum(vals[k]) ? ((vals[k] / mx) * 100).toFixed(0) : 0}%"></i></div>`;
    const revenue = d.revenue ?? a.r ?? null, purchases = d.purchases ?? a.tx ?? null;
    const rating = L?.rating ?? t?.rating?.value ?? null, ratingN = L?.rating_count ?? t?.rating?.count ?? null;
    const n = alertsOf(s).length, unchecked = v.alerts_status && !['ok', 'not_live'].includes(v.alerts_status);
    const verdict = horizonVerdict(s);
    const active = seriesOf(v, 'active')?.values || [], spark = active.slice(-14);
    const dau = v.kpis?.find((k) => k.id === 'dau');
    return `<article class="panel horizon" style="--g:${col}" id="now-${s}">
      <div class="hz-head"><div class="hz-title"><span class="pulse" title="Live"></span>${esc(nameOf(s))}</div>
        ${rating != null ? `<span class="chip" style="color:#fcd34d" title="${esc(L?.store || 'Store')} rating">${ico('star', 'style="width:12px;height:12px"')} ${fmt(rating, 'num')} <span class="faint">(${int(ratingN)})</span></span>` : ''}
        <button class="chip btn ${n ? 'bad' : unchecked ? 'warn' : 'good'}" type="button" data-go="diag" data-panel="alerts" data-slug="${s}">${ico(n ? 'alert' : 'ok', 'style="width:12px;height:12px"')} ${n ? plural(n, 'alert') : unchecked ? 'Unchecked' : 'All clear'}</button></div>
      <div class="small faint" style="margin-top:2px">Last 24 hours · ${esc(t?.source || 'waiting for today\'s first sync')}${t?.as_of ? ` · ${esc(ago(t.as_of))}` : ''}</div>
      <div class="strip">${met('active', 'Active', C.cyan)}${met('new', 'New', C.violet)}${met('returning', 'Returning', C.em)}${met('downloads', dlEst ? 'Downloads ≈' : 'Downloads', C.ice)}</div>
      <div class="tiny faint" style="margin-top:6px">Today so far: ${int(t?.now?.active)} active · ${int(t?.now?.new)} new · ${int(t?.now?.returning)} returning · downloads are today's${dlEst ? ', estimated until the store reports' : ''}</div>
      <div class="revline"><span class="small muted">24h revenue · ${purchases == null ? '—' : plural(purchases, 'purchase')}</span><b>${usd(revenue)}</b></div>
      ${targetBar(rowOf(s, 'playtime'), 'Play time a day')}
      ${targetBar(rowOf(s, 'd1'), 'Came back next day (D1)')}
      <div class="verdict" style="background:${verdict.c}1a;color:${verdict.c};border:1px solid ${verdict.c}55">${ico(verdict.i)} ${esc(verdict.text)}</div>
      <div class="spark">${sparkSVG(spark, col)}<div style="text-align:right;flex:none"><div class="tiny faint">${spark.length}-day active</div><b>${dau?.delta ? delta(dau.delta) : '<span class="faint tiny">No prior period</span>'}</b><div class="tiny faint">DAU vs prior ${v.days}d</div></div></div>
    </article>`;
  }
  function renderNow() {
    const el = $('#rv-now'), scope = inScope();
    const horizon = scope.map(horizonCard).join('') || '<div class="empty">No game loaded.</div>';
    const QUICK = ['d1', 'playtime', 'session_length', 'page_to_download', 'store_conversion', 'd7', 'paying_players', 'downloads_month'];
    const avail = (id) => scope.some((s) => rowOf(s, id)?.value != null);
    const ids = [...QUICK.filter(avail), ...QUICK.filter((id) => !avail(id) && scope.some((s) => rowOf(s, id)))].slice(0, 4);
    const quick = ids.map((id) => {
      const items = scope.map((s) => ({ slug: s, row: rowOf(s, id) })).filter((x) => x.row);
      return `<div class="card"><h3 style="font-size:14px">${esc(items[0].row.label)}</h3>${spectrumHTML(items)}
        ${items.map((x) => `<div class="take" style="--c:${valueColor(x.row)}">${gameDot(x.slug)}<b>${esc(takeaway(x.row))}</b></div>`).join('')}</div>`;
    }).join('');
    const players = allPlayers().slice(0, 3).map((p) => playerCard(p, true)).join('') || '<div class="empty">No players in the last day for this scope.</div>';
    const reviews = allReviews().slice(0, 2).map(reviewCard).join('') || `<div class="empty">${S.plat === 'android' ? 'Google Play written reviews aren\'t connected.' : 'No written reviews in this scope yet.'}</div>`;
    const missing = Object.keys(errors).map((s) => `<div class="empty" role="alert">${esc(GAME_NAME[s] || s)}: ${esc(errors[s])}</div>`).join('');
    el.innerHTML = `${missing}<div class="grid2${scope.length === 1 ? ' solo' : ''}">${horizon}</div>
      <div class="sec panel">
        <div class="sec-h"><h2>Players by day</h2><span class="sub">${S.game === 'both' ? 'Both games added together · ' : ''}${esc(PLAT[S.plat])} · tap or drag to scrub</span></div>
        <div class="readout" id="rc-ro"></div>
        <div class="ctl"><div class="when" id="rc-when"></div>
          <div class="seg" role="group" aria-label="Range">${[7, 30, 90, '48h'].map((r) => `<button type="button" data-range="${r}" aria-pressed="${r === '48h' ? S.h48 : !S.h48 && S.days === r}">${r === '48h' ? '48h' : r + 'D'}</button>`).join('')}</div></div>
        <div class="chart-host" id="rc-cockpit"></div>
        <div class="legend" id="rc-cleg"></div>
      </div>
      <div class="sec">
        <div class="sec-h"><h2>Where you sit</h2><span class="sub">Against typical games · last ${S.days} days</span></div>
        ${quick ? `<div class="grid2">${quick}</div>` : '<div class="empty">No benchmarks for this view yet.</div>'}
        <button class="btn-wide" type="button" data-view="bench">Explore all ${benchIds().size} benchmarks →</button>
      </div>
      <div class="sec grid2">
        <div><div class="sec-h"><h2>Latest reviews</h2><button class="link" type="button" data-view="reviews">See all →</button></div>${reviews}</div>
        <div><div class="sec-h"><h2>Live players</h2><button class="link" type="button" data-view="players">See all →</button></div>${players}</div>
      </div>`;
    drawCockpit();
  }
  // Each game's series on one date axis, added together where both games have a value.
  function combineDaily() {
    const list = liveScope().map((s) => views[s]).filter((v) => v.charts.players?.dates);
    const dates = [...new Set(list.flatMap((v) => v.charts.players.dates))].sort();
    const out = { dates, est: dates.map(() => false), revenue: dates.map(() => null), tx: dates.map(() => null) };
    for (const k of ['active', 'returning', 'new', 'downloads']) out[k] = dates.map(() => null);
    out.has = { active: false, returning: false, new: false, downloads: false };
    for (const v of list) {
      const pos = new Map(dates.map((d, i) => [d, i])), cd = v.charts.players.dates;
      for (const s of v.charts.players.series) {
        if (!(s.id in out.has)) continue;
        out.has[s.id] = true;
        let vals = s.values.slice(), est = vals.map(() => false);
        // A late series (the stores post a day or two behind): after the last posted day, the server's own install
        // estimate (first launches) for each date, drawn dashed.
        if (s.late) {
          const lastPosted = vals.map((x, i) => (x == null ? -1 : i)).filter((i) => i >= 0).pop() ?? -1;
          const byDate = new Map([...(v.extras.analysis.current?.rows || []), v.extras.analysis.today].filter(Boolean).map((r) => [r.date, r]));
          for (let i = lastPosted + 1; i < cd.length; i++) { const r = byDate.get(cd[i]); if (r && isNum(r.i)) { vals[i] = r.i; est[i] = true; } }
        }
        cd.forEach((d, i) => {
          const j = pos.get(d);
          if (!isNum(vals[i])) return;
          out[s.id][j] = (out[s.id][j] || 0) + vals[i];
          if (est[i]) out.est[j] = true;
        });
      }
      const R = v.charts.revenue;
      if (R?.dates) R.dates.forEach((d, i) => {
        const j = pos.get(d);
        if (j == null) return;
        if (isNum(R.revenue?.[i])) out.revenue[j] = (out.revenue[j] || 0) + R.revenue[i];
        if (isNum(R.transactions?.[i])) out.tx[j] = (out.tx[j] || 0) + R.transactions[i];
      });
    }
    return out;
  }
  function combineHourly() {
    const list = liveScope().map((s) => views[s].extras.hourly).filter(Boolean);
    const hours = [...new Set(list.flatMap((h) => h.hours))].sort();
    const out = { hours, has: {}, notes: list.map((h) => h.note).filter(Boolean) };
    for (const k of ['active', 'new']) out[k] = hours.map(() => null);
    for (const h of list) {
      const pos = new Map(hours.map((x, i) => [x, i]));
      for (const s of h.series) {
        if (!(s.id in out)) continue;
        out.has[s.id] = true;
        h.hours.forEach((x, i) => { if (isNum(s.values[i])) out[s.id][pos.get(x)] = (out[s.id][pos.get(x)] || 0) + s.values[i]; });
      }
    }
    return out;
  }
  function drawCockpit() {
    const host = $('#rc-cockpit');
    if (!host) return;
    const h48 = S.h48, D = h48 ? combineHourly() : combineDaily();
    const labels = h48 ? D.hours : D.dates;
    if (!labels.length) {
      host.innerHTML = `<div class="empty">${h48 ? 'No hourly counts for the last 48 hours yet.' : esc(liveScope().map((s) => views[s].charts.players?.empty?.badge).find(Boolean) || 'No players by day yet.')}</div>`;
      $('#rc-ro').innerHTML = ''; $('#rc-when').innerHTML = ''; $('#rc-cleg').innerHTML = '';
      return;
    }
    const avail = (k) => !!D.has[k];
    const firstEst = h48 ? -1 : D.est.indexOf(true);
    const series = SERIES.map((s) => ({
      ...s, values: avail(s.key) ? D[s.key] : labels.map(() => null), hidden: !S.on[s.key] || !avail(s.key),
      area: s.key === 'active' || s.key === 'returning', dashFrom: s.key === 'downloads' && firstEst >= 0 ? firstEst : null, width: s.key === 'active' ? 2.6 : 2,
    }));
    $('#rc-ro').innerHTML = series.map((s) => `<button class="rpill" type="button" data-series="${s.key}" style="--c:${s.color}" aria-pressed="${S.on[s.key] && avail(s.key)}"${avail(s.key) ? '' : ` disabled title="${h48 ? 'Not counted by the hour' : 'Not reported for this view'}"`}><span class="k"><i></i>${s.label}</span><b data-v="${s.key}">—</b></button>`).join('');
    const notes = h48 ? ['Hourly, Central time. Returning and downloads are daily only.', ...D.notes]
      : [...(firstEst >= 0 ? [`<span style="--c:${C.ice}"><i class="dash"></i>Downloads: first launches stand in until the store reports land</span>`] : []), ...liveScope().flatMap((s) => (views[s].charts.players?.notes || []).map((n) => `${S.game === 'both' ? shortOf(s) + ': ' : ''}${n}`))];
    $('#rc-cleg').innerHTML = notes.map((n) => (n.startsWith('<span') ? n : `<span>${esc(n)}</span>`)).join('');
    mountLine(host, {
      labels, series, height: 230, aria: h48 ? 'Players by hour, last 48 hours' : 'Players by day',
      xFmt: (l) => (h48 ? hourTick.format(new Date(l)) : day(l)), yFmt: (v) => fmt(v, 'int'),
      onScrub: (i) => {
        series.forEach((s) => { const b = $(`[data-v="${s.key}"]`, $('#rc-ro')); if (b) b.textContent = avail(s.key) ? int(s.values[i]) : '—'; });
        const est = !h48 && D.est[i] ? ' <span class="chip warn" style="padding:0 7px">est.</span>' : '';
        const rev = !h48 && isNum(D.revenue[i]) ? ` · <span style="color:#6ee7b7">${usd(D.revenue[i])}</span>${isNum(D.tx[i]) ? ` <span class="faint">· ${plural(D.tx[i], 'purchase')}</span>` : ''}` : '';
        $('#rc-when').innerHTML = `<b>${esc(h48 ? hour(labels[i]) : day(labels[i]))}</b>${rev}${est}`;
      },
    });
  }

  // ======================================================== PLAYERS
  const PF = {
    all: () => true, new: (p) => p.new, returning: (p) => !p.new,
    bought: (p) => (p.facts?.shop?.bought?.length || 0) > 0,
    issues: (p) => (p.flags?.length || 0) > 0 || (p.facts?.marks || []).some((m) => m.tone === 'bad' || m.tone === 'warn'),
  };
  function stepNames(s) {
    const names = {};
    for (const st of views[s]?.charts?.ftue?.steps || []) { const k = ftueNumber(st.key); if (k && !names[k]) names[k] = st.label; }
    return names;
  }
  function playerChips(p) {
    const f = p.facts || {}, out = [];
    for (const m of f.marks || []) out.push(`<span class="chip ${m.tone === 'neutral' ? '' : esc(m.tone)}">${esc(m.label)}</span>`);
    if (f.quests) out.push(`<span class="chip info" title="Offered ${f.quests.offered} · accepted ${f.quests.accepted} · finished ${f.quests.done} · given up ${f.quests.left}">Quests ${f.quests.done}/${f.quests.accepted || f.quests.offered}</span>`);
    if (f.chapters) out.push(`<span class="chip">${f.chapters.finished?.length ? `Ch ${esc(f.chapters.finished.join(', '))} done` : ''}${f.chapters.begun?.length ? `${f.chapters.finished?.length ? ' · ' : ''}Ch ${esc(f.chapters.begun.join(', '))} started` : ''}</span>`);
    if (f.runway) out.push(`<span class="chip good" title="Opened ${f.runway.opened} · rated ${f.runway.rated} · submitted ${f.runway.sent} · entered ${f.runway.entered}">Runway${f.runway.sent ? ' · submitted' : f.runway.rated ? ` · rated ${f.runway.rated}` : ' · opened'}</span>`);
    if (f.shop) out.push(`<span class="chip${f.shop.bought?.length ? ' good' : ''}" title="${f.shop.bought?.length ? 'Bought ' + esc(f.shop.bought.join(', ')) : ''}">${ico('cart', 'style="width:12px;height:12px"')} ${f.shop.opens} open${f.shop.opens === 1 ? '' : 's'} · ${f.shop.taps} tap${f.shop.taps === 1 ? '' : 's'}${f.shop.bought?.length ? ` · bought ${esc(f.shop.bought.join(', '))}` : ''}${f.shop.cancels ? ` · ${f.shop.cancels} cancel` : ''}</span>`);
    if (f.gfx) out.push(`<span class="chip" title="Graphics level">Gfx L${esc(f.gfx)}</span>`);
    for (const o of f.other || []) out.push(`<span class="chip">${esc(o.name)} ×${int(o.n)}</span>`);
    return out.join('');
  }
  function playerCard(p, compact) {
    const f = p.facts || {}, s = p.slug, total = views[s]?.extras?.stories?.ftue_steps || 0, step = f.ftue?.step || 0, names = stepNames(s);
    let stepper = '';
    if (f.ftue && total > 0) {
      stepper = `<div class="stepper" role="img" aria-label="First-time steps: ${step} of ${total}">`;
      for (let i = 1; i <= total; i++) {
        stepper += `<span class="s${i <= step ? ' on' : ''}${i === step && step < total ? ' cur' : ''}" title="${i}. ${esc(names[i] || '')}"></span>`;
        if (i < total) stepper += `<span class="ln${i < step ? ' on' : ''}"></span>`;
      }
      stepper += `</div><div class="step-l"><span>${esc(names[1] || 'Start')}</span><span style="color:${step >= total ? '#6ee7b7' : 'var(--dim)'}">${step}/${total} · ${esc(f.ftue.name)}</span><span>${esc(names[total] || '')}</span></div>`;
    }
    const areas = (f.areas || []).filter((a) => a.secs > 0), atotal = sum(areas.map((a) => a.secs)) || 1;
    const estimated = (p.estimated_secs || 0) > 0 || areas.some((a) => a.estimated_secs > 0);
    const areaBar = areas.length ? `<div class="areabar" role="img" aria-label="Time by area">${areas.map((a) => `<i style="width:${((a.secs / atotal) * 100).toFixed(1)}%;--c:${areaColor(a.name)}" title="${esc(a.name)} ${esc(dur(a.secs))}${a.estimated_secs ? ' (estimated)' : ''}"></i>`).join('')}</div>
      <div class="arealeg">${areas.map((a) => `<span style="--c:${areaColor(a.name)}"><i></i>${esc(a.name)} ${a.secs >= 90 ? Math.round(a.secs / 60) + 'm' : a.secs + 's'}${a.estimated_secs ? '≈' : ''}</span>`).join('')}</div>` : '';
    const played = p.played_secs != null ? `${estimated ? '≈ ' : ''}${dur(p.played_secs)}` : '—';
    const load = f.load_secs, loadC = load == null ? 'var(--dim)' : load <= 5 ? C.em : load < 15 ? C.amber : C.red;
    const meta = [nameOf(s), `${PLAT_SHORT[p.platform] || p.platform || '?'}${p.version ? ' ' + p.version : ''}`, p.country, f.screen ? f.screen + ' screen' : null, p.launches ? plural(p.launches, 'launch', 'launches') : null].filter(Boolean).map(esc).join(' · ');
    const open = S.open.has(s + p.tag);
    const events = (p.events || []).map(([name, n]) => `<li><code>${esc(name)}</code><b>×${int(n)}</b></li>`).join('');
    return `<article class="pcard${open ? ' open' : ''}" data-tag="${esc(s + p.tag)}">
      <div class="p-head">${gameDot(s)}<span class="p-tag">#${esc(p.tag)}</span><span class="chip ${p.new ? 'info' : 'good'}">${p.new ? 'New' : 'Returning'}</span>
        <span class="grow"></span><span class="small muted" title="${esc(p.last_seen)}">${ico('clock', 'style="width:13px;height:13px;vertical-align:-2px"')} ${esc(ago(p.last_seen))}</span></div>
      <div class="p-meta">${meta}</div>
      ${stepper}${areaBar}
      <div class="row between small" style="margin-top:8px;flex-wrap:wrap"><span><b>${esc(played)}</b> <span class="muted">played${estimated ? ` (${esc(dur(p.estimated_secs || sum(areas.map((a) => a.estimated_secs || 0))))} estimated)` : ''}</span></span>
        <span style="color:${loadC}">${ico('bolt', 'style="width:13px;height:13px;vertical-align:-2px"')} ${load == null ? 'no load time' : esc(fmt(load, 'secs')) + ' load'}</span></div>
      <div class="chips">${playerChips(p)}</div>
      ${compact ? '' : `<button class="link tl-btn" type="button" data-tl="${esc(s + p.tag)}" aria-expanded="${open}">${ico('chev')} Story &amp; ${plural((p.events || []).length, 'trigger')}</button>
      <div class="tl"><div class="small muted" style="margin-bottom:6px">${esc(p.head)} · first seen ${esc(ago(p.first_seen))}</div>
        ${(p.lines || []).map((l) => `<div class="tl-i" style="--c:${C.cyan}">${esc(l)}</div>`).join('')}
        ${(p.flags || []).length ? `<div class="chips">${p.flags.map((x) => `<span class="chip warn">${esc(x)}</span>`).join('')}</div>` : ''}
        <div class="small muted" style="margin:10px 0 4px">Every trigger it flipped · event × count</div><ul class="evts">${events || '<li class="faint">No events recorded</li>'}</ul></div>`}
    </article>`;
  }
  function renderPlayers() {
    const el = $('#rv-players'), ps = allPlayers();
    const pills = [['all', 'All'], ['new', 'New'], ['returning', 'Returning'], ['bought', 'Bought'], ['issues', 'Issues']]
      .map(([k, l]) => `<button class="fpill" type="button" data-pf="${k}" aria-pressed="${S.pf === k}">${l}<span class="c">${ps.filter(PF[k]).length}</span></button>`).join('');
    const list = ps.filter(PF[S.pf]);
    const since = liveScope().map((s) => views[s].extras.stories).filter(Boolean)[0];
    const areaNames = [...new Set(list.flatMap((p) => (p.facts?.areas || []).map((a) => a.name)))];
    const cols = window.innerWidth >= 760 ? 2 : 1;
    el.innerHTML = `<div class="sec-h"><h2>Live roster</h2><span class="sub">${plural(ps.length, 'player')} · most recent first${since ? ` · since ${esc(ago(since.since))}` : ''}</span></div>
      <div class="filterbar">${pills}</div>
      ${areaNames.length ? `<div class="arealeg" style="margin:8px 2px 12px">${areaNames.map((a) => `<span style="--c:${areaColor(a)}"><i></i>${esc(a)}</span>`).join('')}<span class="faint">≈ includes estimated time</span></div>` : ''}
      ${list.length ? `<div class="grid2" style="align-items:start">${Array.from({ length: cols }, (_, c) => `<div>${list.filter((_, i) => i % cols === c).map((p) => playerCard(p, false)).join('')}</div>`).join('')}</div>`
        : `<div class="empty">${ps.length ? 'No players match this filter.' : 'No player stories in the last day for this scope.'}</div>`}`;
  }

  // ======================================================== REVIEWS
  const starsStr = (r) => { const n = Math.round(r || 0); return '★'.repeat(clamp(n, 0, 5)) + '☆'.repeat(clamp(5 - n, 0, 5)); };
  function reviewCard(r) {
    const tone = r.rating >= 5 ? 'good' : r.rating >= 4 ? 'info' : r.rating >= 3 ? 'warn' : 'bad';
    return `<article class="rv"><div class="row between"><span class="stars" aria-label="${esc(r.rating)} stars">${starsStr(r.rating)}</span><span class="chip ${tone}">${esc(r.rating)}★</span></div>
      ${r.title ? `<div class="t">${esc(r.title)}</div>` : ''}${r.body ? `<q>${esc(r.body)}</q>` : ''}
      <div class="row wrap small muted" style="margin-top:8px">${gameDot(r.slug)} ${esc(nameOf(r.slug))} · App Store${r.territory ? ' · ' + esc(r.territory) : ''} · ${esc(stamp(r.at))}</div></article>`;
  }
  function playTiles(v) {
    const m = (v.extras?.more || []).filter((t) => t.source === 'Google Play' && /^(Rating|Reviews, last 7 days)$/.test(t.label));
    return m.map((t) => `<span class="chip">${esc(t.label)} ${esc(fmt(t.value, t.format))}</span>`).join('');
  }
  function renderReviews() {
    const el = $('#rv-reviews'), scope = inScope();
    const heroes = scope.map((s) => {
      const v = views[s], L = v?.extras?.listing, col = colorOf(s);
      if (!isLive(v)) return `<article class="panel" style="border-top:3px solid ${col}"><div class="row">${gameDot(s)}<h3>${esc(nameOf(s))}</h3></div><div class="empty" style="margin-top:10px">${esc(v?.state_label || 'Unavailable')} · No listing yet</div></article>`;
      if (!L) {
        return `<article class="panel" style="border-top:3px solid ${col}"><div class="row">${gameDot(s)}<h3>${esc(nameOf(s))}</h3><span class="chip">${esc(PLAT[S.plat])}</span></div>
          <div class="empty" style="margin-top:10px">${S.plat === 'android' ? 'Google Play written reviews aren\'t connected. The App Store listing shows on All and iOS.' : 'No store listing snapshot yet.'}</div>
          ${playTiles(v) ? `<div class="chips">${playTiles(v)}</div>` : ''}</article>`;
      }
      const sfMax = Math.max(1, ...(L.by_storefront || []).map((x) => x.count || 0));
      const sf = (L.by_storefront || []).map((x) => `<div class="r"><span>${esc(x.cc)}</span><div class="hbar"><i style="width:${(((x.count || 0) / sfMax) * 100).toFixed(0)}%;--c:#fbbf24"></i></div><span style="text-align:right">${x.rating == null ? '—' : fmt(x.rating, 'num') + '★'} <span class="faint">${int(x.count)}</span></span></div>`).join('');
      const rated = new Set((L.by_storefront || []).map((x) => x.cc));
      const quiet = (L.storefronts || []).filter((c) => !rated.has(c)).map((c) => `<span class="chip faint">${esc(c)} —</span>`).join('');
      const pend = (L.pending || []).map((p) => `<span class="chip warn">${ico('clock', 'style="width:12px;height:12px"')} ${esc(p.version)} · ${esc(p.label)}${p.created ? ' since ' + esc(stamp(p.created)) : ''}${p.release ? ' · ' + esc(p.release) + ' release' : ''}</span>`).join('');
      const change = v.today?.rating?.change;
      const hist = L.history?.count?.filter(isNum) || [];
      return `<article class="panel" style="border-top:3px solid ${col}">
        <div class="row" style="margin-bottom:10px">${gameDot(s)}<h3>${esc(nameOf(s))}</h3><span class="grow"></span><span class="tiny faint">${esc(L.store)} · checked ${esc(ago(L.checked_at))}</span></div>
        <div class="rhero"><div class="bigstar"><b>${L.rating == null ? '—' : fmt(L.rating, 'num')}</b><div class="stars">${starsStr(L.rating)}</div>
          <div class="tiny muted">${int(L.rating_count)} ratings</div>${isNum(change) ? `<div class="tiny" style="color:${change > 0 ? '#6ee7b7' : 'var(--dim)'}">${change > 0 ? '+' : ''}${int(change)} since yesterday</div>` : ''}</div>
          <div class="hist">${sf || '<div class="tiny faint">No storefront ratings yet</div>'}</div></div>
        ${hist.length > 1 ? `<div class="spark" style="margin-top:8px">${sparkSVG(L.history.count, '#fbbf24')}<div class="tiny faint" style="flex:none">Ratings, last ${v.days}d</div></div>` : ''}
        ${quiet ? `<div class="chips">${quiet}</div>` : ''}
        <div class="chips"><span class="chip good">${esc(L.version || '—')} on sale${L.version_released ? ' since ' + esc(stamp(L.version_released)) : ''}</span>${pend}<span class="chip">${int(L.reviews_total)} written</span>${L.released ? `<span class="chip">First released ${esc(stamp(L.released))}</span>` : ''}</div>
        ${S.plat === 'all' && playTiles(v) ? `<div class="chips"><span class="chip faint">Google Play</span>${playTiles(v)}</div>` : ''}
      </article>`;
    }).join('');
    const all = allReviews();
    const RF = { all: () => true, five: (r) => r.rating >= 5, low: (r) => r.rating <= 4 };
    const pills = [['all', 'All'], ['five', '5★'], ['low', '≤4★']].map(([k, l]) => `<button class="fpill" type="button" data-rf="${k}" aria-pressed="${S.rf === k}">${l}<span class="c">${all.filter(RF[k]).length}</span></button>`).join('');
    const list = all.filter(RF[S.rf]), cols = window.innerWidth >= 760 ? 2 : 1;
    el.innerHTML = `<div class="sec-h"><h2>Store rating</h2><span class="sub">${esc(PLAT[S.plat])}</span></div><div class="grid2${scope.length === 1 ? ' solo' : ''}">${heroes}</div>
      <div class="sec"><div class="sec-h"><h2>Written reviews</h2><span class="sub">Newest first${S.plat !== 'ios' ? ' · Google Play reviews aren\'t connected' : ''}</span></div><div class="filterbar">${pills}</div>
      ${list.length ? `<div class="grid2" style="margin-top:10px;align-items:start">${Array.from({ length: cols }, (_, c) => `<div>${list.filter((_, i) => i % cols === c).map(reviewCard).join('')}</div>`).join('')}</div>` : `<div class="empty" style="margin-top:10px">${all.length ? 'No reviews match this filter.' : 'No written reviews in this scope yet.'}</div>`}</div>`;
  }

  // ======================================================== BENCHMARKS
  function renderBench() {
    const el = $('#rv-bench'), scope = inScope();
    const src = S.bench === S.days ? views : benchViews;
    const waiting = S.bench !== S.days && !scope.every((s) => src[s]);
    if (waiting) loadBench();
    const order = [], map = {}, groups = [];
    for (const s of scope) for (const g of src[s]?.extras?.benchmarks?.groups || []) if (!groups.includes(g)) groups.push(g);
    for (const s of scope) for (const r of rowsOf(s, src)) { if (!map[r.id]) { map[r.id] = []; order.push(r.id); } map[r.id].push({ slug: s, row: r }); }
    const seg = `<div class="seg" role="group" aria-label="Benchmark range">${[7, 30].map((d) => `<button type="button" data-bench="${d}" aria-pressed="${S.bench === d}">${d}D</button>`).join('')}</div>`;
    let html = `<div class="panel"><div class="row between wrap"><div><div class="tiny faint upper">Against the average</div><div class="bm-big">${waiting ? 'Loading…' : esc(plural(order.length, 'benchmark'))}</div><div class="small muted">${esc([...new Set(scope.map((s) => (src[s] || views[s])?.extras?.benchmarks?.genre).filter(Boolean))].join(' · ') || 'games')} · ${esc(PLAT[S.plat])} · last ${S.bench} days</div></div>${seg}</div>
      <div class="legend"><span style="--c:${C.em}"><i></i>Ahead</span><span style="--c:${C.cyan}"><i></i>About typical</span><span style="--c:${C.amber}"><i></i>Behind</span><span style="--c:${C.red}"><i></i>Below the usual range</span><span style="--c:${C.slate}"><i class="dash"></i>Too early to grade</span></div>
      <div class="legend">${scope.map((s) => `<span>${gameDot(s)}${esc(nameOf(s))} ring</span>`).join('')}<span class="faint">Right is better</span></div></div>`;
    if (waiting) html += '<div class="empty" style="margin-top:12px">Loading the other range…</div>';
    else if (!order.length) html += `<div class="empty" style="margin-top:12px">${scope.some((s) => isLive(src[s])) ? 'No benchmarks for this view yet.' : 'Benchmarks start when a game is live.'}</div>`;
    for (const g of groups) {
      const ids = order.filter((id) => map[id][0].row.group === g);
      if (!ids.length) continue;
      html += `<div class="group-h">${esc(g)}</div><div class="grid2">`;
      for (const id of ids) {
        const items = map[id], r0 = items[0].row;
        html += `<article class="card bm-card" id="bm-${esc(id)}"><div class="head"><h3>${esc(r0.label)}</h3><span class="val">${items.map((x) => `<span style="color:${valueColor(x.row)}">${items.length > 1 ? `<span class="tiny" style="color:${colorOf(x.slug)}">${shortOf(x.slug)}</span> ` : ''}${esc(fmt(x.row.value, r0.format))}</span>`).join(' <span class="faint">·</span> ')}</span></div>
          <div class="small faint">${esc(r0.what)}${LOWER.has(id) ? ' · lower is better' : ''}</div>
          ${spectrumHTML(items)}
          ${items.map((x) => { const r = x.row, avgWord = r.percentiles ? 'the peer median' : 'the average'; return `<div class="small" style="margin-top:6px">${gameDot(x.slug)} ${toneChip(r) ? `<span class="chip ${chipClass(r)}" style="padding:1px 7px">${esc(toneChip(r))}</span> ` : ''}<span class="muted">${r.value == null ? `${esc(nameOf(x.slug))}: ${esc(r.need || 'No figure yet')}.` : `${esc(nameOf(x.slug))}: ${esc(fmt(r.value, r.format))}${isNum(r.average) ? ` against ${avgWord} of ${esc(fmt(r.average, r.format))}` : isNum(r.low) && isNum(r.high) ? ` against a usual ${esc(fmt(r.low, r.format))}–${esc(fmt(r.high, r.format))}` : ''}${r.early || !r.tone ? ' — too early to grade' : r.verdict ? ` — ${esc(r.verdict.charAt(0).toLowerCase() + r.verdict.slice(1))}` : ''}.`}</span></div>`; }).join('')}
          <details class="how"><summary>${ico('chev')} How it's calculated &amp; Source</summary><div class="body">
            ${items.map((x) => (x.row.how || x.row.note ? `<p>${items.length > 1 ? gameDot(x.slug) + ' ' : ''}${x.row.how ? `<b class="ink">How:</b> ${esc(x.row.how)}` : ''}${x.row.note ? ` <span class="faint">${esc(x.row.note)}</span>` : ''}</p>` : '')).join('')}
            <p><b class="ink">Benchmark:</b> ${esc(r0.where)}${r0.peer_group ? ` <span class="faint">Peer group: ${esc(r0.peer_group)}</span>` : ''}</p>
            ${r0.url ? `<p>${ico('link', 'style="width:13px;height:13px;vertical-align:-2px"')} <a href="${esc(r0.url)}" target="_blank" rel="noopener noreferrer">${esc(r0.source || r0.url)}</a></p>` : r0.source ? `<p>${esc(r0.source)}</p>` : ''}</div></details></article>`;
      }
      html += '</div>';
    }
    el.innerHTML = html;
  }

  // ======================================================== BIG PICTURE
  function renderBig() {
    const el = $('#rv-big'), scope = liveScope();
    if (!scope.length) { el.innerHTML = '<div class="empty">The big picture starts when a game is live.</div>'; return; }
    const typical = (id) => scope.map((s) => rowOf(s, id)?.average).find(isNum);
    const retCards = scope.map((s) => {
      const R = views[s].extras.retention, pts = R?.points || [];
      const k = (lbl, p, typ) => `<div class="kpi"><span>${lbl}</span><b style="color:${p?.rate == null ? 'var(--dim)' : isNum(typ) && p.rate >= typ ? '#6ee7b7' : 'var(--text)'}">${p?.rate == null ? '—' : pct(p.rate)}</b><small>${p?.n ? `${int(p.back)} of ${int(p.n)}` : 'not yet'}</small></div>`;
      return `<div class="card"><div class="row" style="margin-bottom:8px">${gameDot(s)}<b>${esc(nameOf(s))}</b><span class="grow"></span><span class="tiny faint">${R?.partial ? 'Partial · ' : ''}${R?.from ? `returns ${esc(day(R.from))}–${esc(day(R.through || R.to))}` : ''}</span></div>
        <div class="kpis">${k('Day 1', pts[0], typical('d1'))}${k('Day 7', pts[6], typical('d7'))}${k('Day 30', pts[29], typical('d30'))}${k('Came back', R?.firstWeek ? { rate: R.firstWeek.rate, back: R.firstWeek.back, n: R.firstWeek.n } : null)}</div>
        <div class="tiny faint" style="margin-top:6px">Came back: at least once in days 1–7.</div></div>`;
    }).join('');
    const typLine = ['d1', 'd7', 'd30'].map((id) => (isNum(typical(id)) ? `${id.toUpperCase()} ${pct(typical(id))}` : null)).filter(Boolean).join(' · ');
    const fw = scope.filter((s) => views[s].extras.retention?.firstWeek?.n > 0);

    // First steps: the whole FTUE funnel, then the first minutes by device class.
    const funnels = scope.map((s) => {
      const F = views[s].charts.ftue, D = views[s].extras.diagnostics?.funnel, col = colorOf(s);
      const steps = F?.steps ? F.steps.map((st, i) => { const prev = i ? F.steps[i - 1].share : null, drop = isNum(prev) && isNum(st.share) ? prev - st.share : 0; return `<div class="f"><span class="ellip" title="${esc(st.key)}">${esc(st.label)}</span><div class="fb" style="--c:${col}"><i style="width:${((st.share || 0) * 100).toFixed(1)}%"></i><em>${int(st.users)}</em></div><span style="text-align:right">${pct(st.share)}${drop > 0.1 ? ' <span class="mv-dn tiny">▼</span>' : ''}</span></div>`; }).join('') : emptyBox(F?.empty);
      let first = '';
      if (D && !D.empty) {
        const cls = D.classes.map((c) => `<div class="dev"><span class="ellip">${esc(c.label)} <span class="faint">${int(c.n)}</span></span><div class="heat" style="grid-template-columns:repeat(${c.steps.length},1fr)">${c.steps.map((st) => `<i style="--c:${col};opacity:${(0.15 + (st.share || 0) * 0.85).toFixed(2)}" title="${esc(st.label)}: ${pct(st.share)}"></i>`).join('')}</div><span style="text-align:right">${pct(c.steps.at(-1)?.share)}</span></div>`).join('');
        const vers = (D.versions || []).map((x) => `<span class="chip">${esc(PLAT_SHORT[x.platform] || x.platform)} ${esc(x.version)} · ${int(x.n)} · ${pct(x.shares.at(-1))} reach ${esc(D.labels.at(-1))}</span>`).join('');
        const help = D.stuck?.areas?.length ? D.stuck.areas.map((a) => `<span class="chip warn">${esc(a.area)} · ${int(a.n)}</span>`).join('') : '<span class="chip">None</span>';
        first = `<div class="small muted" style="margin:14px 0 6px">First ${Math.round(D.first_secs / 60)} minutes by device · ${esc(D.labels.join(' → '))}</div>${cls}
          ${vers ? `<div class="chips">${vers}</div>` : ''}
          <div class="small muted" style="margin:12px 0 0">Asked for help${D.stuck ? ` · ${plural(D.stuck.players, 'player')}` : ''}</div><div class="chips">${help}</div>`;
      } else if (D?.empty) first = `<div class="small muted" style="margin:14px 0 6px">First minutes by device</div>${emptyBox(D.empty)}`;
      return `<div class="panel" id="big-${s}-funnel"><div class="row" style="margin-bottom:10px">${gameDot(s)}<h3>${esc(nameOf(s))} first steps</h3><span class="grow"></span><span class="tiny faint">${esc(F?.source || '')}</span></div><div class="funnel">${steps}</div>${first}</div>`;
    }).join('');

    // Revenue.
    const revDates = [...new Set(scope.flatMap((s) => views[s].charts.revenue?.dates || []))].sort();
    const revGroups = scope.filter((s) => views[s].charts.revenue?.dates).map((s) => { const R = views[s].charts.revenue, m = new Map(R.dates.map((d, i) => [d, i])); return { slug: s, color: scope.length > 1 ? colorOf(s) : C.em, values: revDates.map((d) => (m.has(d) ? R.revenue[m.get(d)] : null)), tx: revDates.map((d) => (m.has(d) ? R.transactions?.[m.get(d)] : null)) }; });
    const totRev = sum(revGroups.flatMap((g) => g.values)), totTx = sum(revGroups.flatMap((g) => g.tx));
    const items = scope.flatMap((s) => (views[s].charts.products?.items || []).map((p) => ({ ...p, slug: s }))).sort((a, b) => b.revenue - a.revenue);
    const pmax = Math.max(1, ...items.map((p) => p.revenue));
    const skus = items.slice(0, 10).map((p) => `<div class="hb"><span class="ellip">${gameDot(p.slug)} ${esc(p.id)}</span><div class="hbar"><i style="width:${((p.revenue / pmax) * 100).toFixed(0)}%;--c:${colorOf(p.slug)}"></i></div><span>${usd(p.revenue)} <span class="faint tiny">×${int(p.transactions)}</span></span></div>`).join('');
    const conv = scope.map((s) => {
      const c = views[s].extras.conversion;
      if (!c) return '';
      return `<div class="row wrap small" style="margin-top:6px">${gameDot(s)}<b>${esc(nameOf(s))}</b>
        ${c.lifetime ? `<span class="chip good">${pct(c.lifetime.rate)} bought, all time <span class="faint">${int(c.lifetime.paying)}/${int(c.lifetime.size)}</span></span>` : ''}
        ${c.first7 ? `<span class="chip info">${pct(c.first7.rate)} within 7 days <span class="faint">${int(c.first7.paying)}/${int(c.first7.size)}</span></span>` : ''}
        ${c.payers != null ? `<span class="chip">${int(c.payers)} paying in ${views[s].days}d</span>` : ''}${c.complete === false ? '<span class="chip warn">Incomplete</span>' : ''}</div>`;
    }).join('');
    const proj = scope.map((s) => {
      const P = views[s].extras.projected;
      if (!P) return `<div class="small faint" style="margin-top:8px">${gameDot(s)} ${esc(nameOf(s))}: needs 7 completed days for a run-rate.</div>`;
      return `<div style="margin-top:10px"><div class="row small">${gameDot(s)}<b>${esc(nameOf(s))}</b></div><div class="kpis" style="grid-template-columns:repeat(auto-fill,minmax(110px,1fr));margin-top:6px">${P.tiles.map((t) => `<div class="kpi"><span>${esc(t.label)}</span><b style="color:${t.format === 'usd' ? '#fcd34d' : 'var(--text)'}">${esc(fmt(t.value, t.format))}</b><small>${esc(t.sub || '')}</small></div>`).join('')}</div>
        <div class="tiny faint" style="margin-top:6px">${[P.dl_basis, P.rev_basis].filter(Boolean).map(esc).join('<br>')}</div></div>`;
    }).join('');

    // Discovery.
    const aso = scope.map((s) => {
      const K = views[s].charts.ranks, col = colorOf(s);
      const kws = K?.series ? K.series.map((k) => {
        const pos = k.now == null || k.now > 100 ? null : clamp(((k.now - 1) / 99) * 100, 0, 100);
        const mv = k.move == null ? `<span class="faint tiny">${k.now == null ? '' : 'new'}</span>` : k.move > 0 ? `<span class="mv-up">▲${k.move}</span>` : k.move < 0 ? `<span class="mv-dn">▼${-k.move}</span>` : '<span class="faint">–</span>';
        return `<div class="kw"><span class="ellip" title="Best #${esc(k.best ?? '—')} · worst #${esc(k.worst ?? '—')}">${esc(k.term)}</span><div class="rankstrip" style="--c:${col}"><s style="left:9%"></s><s style="left:24%"></s><s style="left:49%"></s>${pos == null ? '' : `<i style="left:${pos.toFixed(1)}%"></i>`}</div><span style="text-align:right"><b>${k.now == null ? '—' : k.now > 100 ? '100+' : '#' + k.now}</b> ${mv}${k.best != null ? ` <span class="faint tiny">best #${k.best}</span>` : ''}</span></div>`;
      }).join('') : emptyBox(K?.empty);
      const P = views[s].extras.play;
      const conv2 = (list, t) => (list?.length ? `<div class="small muted" style="margin:12px 0 6px">${t}</div>` + list.map((x) => `<div class="hb"><span class="ellip">${esc(x.name)}</span><div class="hbar"><i style="width:${(clamp((x.rate || 0) / 0.5, 0, 1) * 100).toFixed(0)}%;--c:${C.em}"></i></div><span>${pct(x.rate)} <span class="faint tiny">${int(x.installs)}/${int(x.visitors)}</span></span></div>`).join('') : '');
      const St = views[s].extras.store, open = St?.steps?.find((x) => x.key === 'Open')?.count || Math.max(1, ...(St?.steps || []).map((x) => x.count));
      const store = St ? `<div class="small muted" style="margin:12px 0 6px">In-game store funnel · ${views[s].days}d</div>${St.steps.map((x) => `<div class="hb"><span class="ellip">${esc(x.label)}</span><div class="hbar"><i style="width:${clamp((x.count / open) * 100, 0, 100).toFixed(0)}%;--c:${/Error|NotReady|Cancel/.test(x.key) ? C.amber : col}"></i></div><span>${int(x.count)}</span></div>`).join('')}
        ${[...(St.errors || []).map((x) => `<span class="chip bad">Error · ${esc(x.key)} · ${int(x.value)}</span>`), ...(St.not_ready || []).map((x) => `<span class="chip warn">Not ready · ${esc(x.key)} · ${int(x.value)}</span>`)].join('') ? `<div class="chips">${(St.errors || []).map((x) => `<span class="chip bad">Error · ${esc(x.key)} · ${int(x.value)}</span>`).join('')}${(St.not_ready || []).map((x) => `<span class="chip warn">Not ready · ${esc(x.key)} · ${int(x.value)}</span>`).join('')}</div>` : ''}` : '';
      return `<div class="card"><div class="row between" style="margin-bottom:8px"><span class="row">${gameDot(s)}<b>${esc(nameOf(s))}</b>${K?.store ? ` <span class="chip">${esc(K.store)} ${esc(K.storefront || '')}</span>` : ''}</span><span class="tiny faint">${K?.checked_at ? 'checked ' + esc(ago(K.checked_at)) : ''}</span></div>${kws}
        ${P ? conv2(P.terms, 'Google Play search terms · installs/visitors') + conv2(P.campaigns, 'Campaigns · installs/visitors') : ''}${store}</div>`;
    }).join('');

    // Community, sessions, unique players, more numbers, graphics levels.
    const comm = scope.map((s) => {
      const v = views[s], X = v.extras, col = colorOf(s);
      const cm = X.community ? `<div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr));margin-top:8px">${X.community.tiles.map((t) => `<div class="kpi"><span>${esc(t.label)}</span><b>${esc(fmt(t.value, t.format))}</b></div>`).join('')}</div>` : '';
      const se = X.sessions ? `<div class="kpi"><span>Sessions</span><b>${int(X.sessions.sessions)}</b><small>avg ${esc(fmt(X.sessions.avg_secs, 'mins'))} · median ${esc(fmt(X.sessions.median_secs, 'mins'))}</small></div>` : '';
      const U = X.uniqueCoverage;
      const un = X.unique != null ? `<div class="kpi"><span>Unique players</span><b>${int(X.unique)}</b><small>${v.days}d · PostHog</small></div>` : '';
      const who = U ? `<details class="how"><summary>${ico('chev')} Who counts</summary><div class="body"><p>${int(U.observed)} seen ${esc(day(U.from))}–${esc(day(U.to))}; ${int(U.excluded)} left out${U.reasons ? ' (' + Object.entries(U.reasons).map(([k, n]) => `${esc(k)} ${int(n)}`).join(', ') + ')' : ''}. ${U.without_start ? `${int(U.without_start)} without a first start. ` : ''}${U.pending ? `${int(U.pending)} pending. ` : ''}${U.verified ? 'Verified.' : 'Not verified yet.'}${U.versions?.length ? ' Versions: ' + U.versions.map(esc).join(', ') + '.' : ''}</p><p class="faint">As of ${esc(ago(U.as_of))} · ${esc(U.zone)}</p></div></details>` : '';
      const more = (X.more || []).map((t) => `<div class="kpi"><span title="${esc(t.source)}">${esc(t.label)}</span><b>${esc(fmt(t.value, t.format))}</b><small>${esc(t.source)}</small></div>`).join('');
      const G = X.gfx;
      const gfx = G ? `<div class="small muted" style="margin:12px 0 6px">Graphics level · ${esc(G.unit)}</div>${G.levels.map((l) => `<div class="hb"><span>Level ${esc(l.level)}</span><div class="hbar"><i style="width:${(l.share * 100).toFixed(0)}%;--c:${l.level === '1' ? C.red : l.level === '2' ? C.amber : C.em}"></i></div><span>${pct(l.share)} <span class="faint tiny">${int(l.players)}</span></span></div>`).join('')}` : '';
      return `<div class="card" style="border-top:3px solid ${col}"><div class="row">${gameDot(s)}<b>${esc(X.community?.label || nameOf(s))}</b><span class="faint small">${esc(nameOf(s))}</span></div>
        ${cm || '<div class="tiny faint" style="margin-top:6px">No community numbers for this view.</div>'}
        ${se || un ? `<div class="kpis" style="grid-template-columns:repeat(2,minmax(0,1fr));margin-top:8px">${se}${un}</div>` : ''}${who}
        ${more ? `<div class="small muted" style="margin:12px 0 6px">More numbers · ${v.days}d</div><div class="kpis" style="grid-template-columns:repeat(auto-fill,minmax(120px,1fr))">${more}</div>` : ''}${gfx}</div>`;
    }).join('');

    el.innerHTML = `
      <div class="sec-h"><h2>Exact-day retention</h2><span class="sub">${typLine ? 'Typical: ' + esc(typLine) : 'PostHog cohorts'}</span></div>
      <div class="grid2${scope.length === 1 ? ' solo' : ''}">${retCards}</div>
      <div class="panel" style="margin-top:12px"><div class="ctl"><div class="when" id="rc-ret-when"></div>
        <div class="seg" role="group" aria-label="Cohorts">${[['all', 'All'], ['version', 'By version'], ['week', 'By start week']].map(([k, l]) => `<button type="button" data-ret="${k}" aria-pressed="${S.ret === k}">${l}</button>`).join('')}</div></div>
        <div class="chart-host" id="rc-ret-chart"></div><div class="legend" id="rc-ret-leg"></div></div>
      <div class="panel" style="margin-top:12px"><div class="sec-h"><h3>First-week days played</h3><span class="sub" id="rc-fw-when"></span></div>${fw.length ? '<div class="chart-host" id="rc-fw-chart"></div>' : '<div class="empty">No full first weeks yet.</div>'}
        <div class="legend">${scope.map((s) => `<span style="--c:${colorOf(s)}"><i></i>${esc(nameOf(s))}${fw.includes(s) ? ` · ${int(views[s].extras.retention.firstWeek.n)} players` : ' (not yet)'}</span>`).join('')}<span class="faint">Return days in days 1–7</span></div></div>

      <div class="sec"><div class="sec-h"><h2>First steps funnel</h2><span class="sub">New players, last ${S.days} days</span></div><div class="grid2${scope.length === 1 ? ' solo' : ''}" style="align-items:start">${funnels}</div></div>

      <div class="sec"><div class="sec-h"><h2>Revenue</h2><span class="sub">Last ${S.days} days · ${usd(totRev)} · ${plural(totTx, 'purchase')}</span></div>
        <div class="panel">${revDates.length ? '<div class="when" id="rc-rev-when"></div><div class="chart-host" id="rc-rev-chart"></div>' : emptyBox(scope.map((s) => views[s].charts.revenue?.empty).find(Boolean))}
          ${scope.length > 1 ? `<div class="legend">${scope.map((s) => `<span style="--c:${colorOf(s)}"><i></i>${esc(nameOf(s))}</span>`).join('')}</div>` : ''}</div>
        <div class="grid2" style="margin-top:12px"><div class="card"><div class="small muted" style="margin-bottom:8px">Revenue by product</div>${skus || emptyBox(scope.map((s) => views[s].charts.products?.empty).find(Boolean), 'No sales in this range')}
            ${conv ? `<div class="small muted" style="margin:14px 0 2px">Buyer conversion</div>${conv}` : ''}</div>
          <div class="card proj"><div class="row between"><span class="small muted">Run-rate at the current pace</span><span class="tag-proj">PROJECTED</span></div>${proj}
            <div class="tiny faint" style="margin-top:8px">A run-rate, not a forecast.</div></div></div></div>

      <div class="sec"><div class="sec-h"><h2>Discovery &amp; ASO</h2><span class="sub">Search rank #1–100, ▲ climbing</span></div><div class="grid2${scope.length === 1 ? ' solo' : ''}" style="align-items:start">${aso}</div></div>
      <div class="sec"><div class="sec-h"><h2>Community &amp; more numbers</h2><span class="sub">Game database · PostHog · stores</span></div><div class="grid2${scope.length === 1 ? ' solo' : ''}" style="align-items:start">${comm}</div></div>`;

    drawRetention();
    if (fw.length) {
      const labels = [0, 1, 2, 3, 4, 5, 6, 7];
      const share = (s, i) => { const W = views[s].extras.retention.firstWeek; return W.n ? (W.histogram[i] || 0) / W.n : null; };
      mountBars($('#rc-fw-chart'), {
        labels, xFmt: (d) => `${d}d`, yFmt: (v) => `${Math.round(v * 100)}%`, height: 170, aria: 'First-week days played', initial: 1,
        groups: fw.map((s) => ({ color: colorOf(s), values: labels.map((i) => share(s, i)) })),
        onScrub: (i) => { $('#rc-fw-when').innerHTML = `<b>${i} return day${i === 1 ? '' : 's'}</b>: ` + fw.map((s) => `<span style="color:${colorOf(s)}">${shortOf(s)} ${pct(share(s, i))} (${int(views[s].extras.retention.firstWeek.histogram[i])})</span>`).join(' · '); },
      });
    }
    if (revDates.length) {
      mountBars($('#rc-rev-chart'), {
        labels: revDates, xFmt: day, yFmt: (v) => fmt(v, 'usd').replace(/\.00$/, ''), height: 190, aria: 'Revenue by day', groups: revGroups,
        onScrub: (i) => { $('#rc-rev-when').innerHTML = `<b>${esc(day(revDates[i]))}</b> · ` + revGroups.map((g) => `<span style="color:${scope.length > 1 ? colorOf(g.slug) : '#6ee7b7'}">${scope.length > 1 ? shortOf(g.slug) + ' ' : ''}${usd(g.values[i])}</span> <span class="faint">${isNum(g.tx[i]) ? plural(g.tx[i], 'purchase') : ''}</span>`).join(' · '); },
      });
    }
  }
  function drawRetention() {
    const host = $('#rc-ret-chart');
    if (!host) return;
    const scope = liveScope(), series = [];
    const DASH = { ios: null, android: '6 4' }, WEEK_DASH = [null, '6 4', '2 4', '10 4 2 4'];
    for (const s of scope) {
      const R = views[s].charts.retention;
      if (!R?.lines) continue;
      const lines = S.ret === 'all' ? R.lines.total : S.ret === 'version' ? R.lines.version : R.lines.week.slice(0, scope.length > 1 ? 4 : 6);
      (lines || []).forEach((l, i) => series.push({ key: s + l.id, label: `${scope.length > 1 ? shortOf(s) + ' ' : ''}${l.label}`, color: colorOf(s), dash: S.ret === 'week' ? WEEK_DASH[i % 4] : DASH[l.platform] || null, line: l, area: S.ret === 'all' && i === 0, width: 2 }));
    }
    if (!series.length) {
      host.innerHTML = emptyBox(scope.map((s) => views[s].charts.retention?.empty).find(Boolean), 'No retention cohorts yet');
      $('#rc-ret-leg').innerHTML = ''; $('#rc-ret-when').innerHTML = '';
      return;
    }
    const lastDay = clamp(Math.max(7, ...series.flatMap((x) => (x.line.points || []).filter((p) => p.n > 0 && p.day > 0).map((p) => p.day))), 1, 30);
    const labels = Array.from({ length: lastDay }, (_, i) => i + 1);
    for (const x of series) { const m = new Map((x.line.points || []).map((p) => [p.day, p])); x.values = labels.map((d) => { const p = m.get(d); return p && p.n > 0 && isNum(p.rate) ? p.rate : null; }); }
    $('#rc-ret-leg').innerHTML = series.map((x) => `<span style="--c:${x.color}"><i class="${x.dash ? 'dash' : ''}"></i>${esc(x.label)} <span class="faint">${int(x.line.n)}</span></span>`).join('');
    mountLine(host, {
      labels, series, height: 210, aria: 'Retention by day since first launch', initial: 0,
      xFmt: (d) => 'D' + d, yFmt: (v) => `${Math.round(v * 100)}%`,
      onScrub: (i) => { $('#rc-ret-when').innerHTML = `<b>Day ${labels[i]}</b> · ` + series.slice(0, 6).map((x) => `<span style="color:${x.color}">${esc(x.label)} ${pct(x.values[i])}</span>`).join(' · ') + (series.length > 6 ? ' <span class="faint">…</span>' : ''); },
    });
  }

  // ======================================================== DIAGNOSTICS
  const STATUS_WORD = { ok: null, not_live: 'Not live: regressions are checked once a platform is live.', unavailable: 'The diagnostics snapshot couldn\'t be read this time: regressions weren\'t checked.', no_snapshot: 'No diagnostics snapshot yet: regressions haven\'t been checked.' };
  function renderDiag() {
    const el = $('#rv-diag'), scope = inScope();
    const alerts = scope.flatMap((s) => alertsOf(s).map((a) => ({ ...a, slug: s })));
    const status = scope.map((s) => (STATUS_WORD[views[s]?.alerts_status] ? `<div class="small faint" style="margin-top:6px">${gameDot(s)} ${esc(nameOf(s))}: ${esc(STATUS_WORD[views[s].alerts_status])}</div>` : '')).join('');
    const FOCUS = { load: 'load', gfx: 'gfx', store: 'checkout', funnel: 'funnel' }, FOCUS_WORD = { load: 'Load time', gfx: 'Graphics', store: 'Checkout', funnel: 'Funnel' };
    const unit = (a, v) => (a.unit === 'secs' ? fmt(v, 'secs') : a.unit === 'pct' || a.unit === 'pp' ? pct(v) : int(v));
    const alertHTML = alerts.map((a) => `<article class="alert ${a.severity === 'critical' ? 'critical' : 'warning'}"><div class="row between"><span class="row">${ico('alert', `style="color:${a.severity === 'critical' ? C.red : C.amber}"`)}<b>${esc(a.label || a.rule)}</b></span><span class="chip ${a.severity === 'critical' ? 'bad' : 'warn'}">${esc(a.severity)}${a.held ? ' · held' : ''}</span></div>
      <div class="small muted" style="margin-top:4px">${gameDot(a.slug)} ${esc(nameOf(a.slug))} · ${esc(PLAT[a.platform] || a.platform || 'All platforms')}${a.versions ? ` · ${esc(a.versions.new)} against ${esc(a.versions.old)}` : ''}</div>
      <p><b>${esc(a.title)}</b></p>${a.body ? `<p>${esc(a.body)}</p>` : ''}
      <div class="ba">${isNum(a.base) ? `<span class="faint">${esc(unit(a, a.base))}</span>${ico('chev')}` : ''}<b style="color:${a.severity === 'critical' ? '#fda4af' : '#fcd34d'}">${esc(unit(a, a.value))}</b>${isNum(a.n) ? `<span class="chip">n ${int(a.n)}</span>` : ''}
      <button class="link" type="button" data-panel="${FOCUS[a.focus] || 'load'}" data-slug="${a.slug}" style="margin-left:auto">Inspect ${esc(FOCUS_WORD[a.focus] || '')} →</button></div></article>`).join('')
      || `<div class="empty">${ico('ok', `style="color:${C.em};display:inline"`)} No open regressions in this scope.</div>`;

    const stat = (lbl, v, sub, col) => `<div class="kpi"><span>${lbl}</span><b${col ? ` style="color:${col}"` : ''}>${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
    const loadC = (s) => (!isNum(s) ? 'var(--dim)' : s <= 5 ? C.em : s < 15 ? C.amber : C.red);
    const blocks = scope.map((s) => {
      const v = views[s], dg = v?.extras?.diagnostics, c = colorOf(s);
      const head = `<div class="gsub">${gameDot(s)}${esc(nameOf(s))} <span class="faint small">${dg?.to ? `last ${dg.window_days} days · ${esc(day(dg.from || dg.to))}–${esc(day(dg.to))}${dg.as_of ? ' · ' + esc(ago(dg.as_of)) : ''}` : ''}</span></div>`;
      if (!dg) return head + `<div class="empty">${esc(v ? `${v.state_label} · No diagnostics snapshot` : errors[s] || 'Not loaded')}</div>`;
      const L = dg.load, G = dg.gfx, K = dg.store;
      let load;
      if (L.empty) load = emptyBox(L.empty);
      else {
        const pmax = Math.max(1, L.first?.p90 || 0, L.repeat?.p90 || 0) * 1.1;
        const pbar = (lbl, q) => (!q ? `<div class="small faint" style="margin-top:10px">${lbl}: no timed launches</div>` : `<div class="small" style="margin-top:10px"><div class="row between"><span>${lbl} <span class="faint">n=${int(q.n)}</span></span><span><b style="color:${loadC(q.p50)}">${fmt(q.p50, 'secs')}</b> · ${fmt(q.p75, 'secs')} · <span style="color:${loadC(q.p90)}">${fmt(q.p90, 'secs')}</span> ${delta(q.delta, 'p90')}</span></div>
          <div class="pctl" style="margin-top:5px"><i style="width:${((q.p90 || 0) / pmax * 100).toFixed(1)}%;background:rgba(244,63,94,.45)"></i><i style="width:${((q.p75 || 0) / pmax * 100).toFixed(1)}%;background:rgba(245,158,11,.6)"></i><i style="width:${((q.p50 || 0) / pmax * 100).toFixed(1)}%;background:${C.em};box-shadow:0 0 10px ${C.em}"></i></div></div>`);
        const D = L.startup_deaths || {}, smax = Math.max(1, ...L.slowest.map((x) => x.p50 || 0));
        const slow = L.slowest.length ? L.slowest.map((x) => `<div class="hb"><span class="ellip">${esc(device(x.device, x.form))} <span class="faint tiny">${esc(PLAT_SHORT[x.platform] || '')}</span></span><div class="hbar"><i style="width:${((x.p50 || 0) / smax * 100).toFixed(0)}%;--c:${loadC(x.p50)}"></i></div><span>${fmt(x.p50, 'secs')} <span class="faint tiny">n${int(x.n)}</span></span></div>`).join('') : '<div class="tiny faint">No device has enough launches yet.</div>';
        load = `${pbar('First launch', L.first)}${pbar('Repeat launch', L.repeat)}
          <div class="stat-grid" style="margin-top:12px">${stat('Quit while loading', int(D.n), `${pct(D.rate)} of ${int(D.launches)} launches ${delta(D.delta)}`, D.n ? C.amber : null)}${stat('Stopped', int(L.stopped?.n), plural(L.stopped?.players || 0, 'player'), L.stopped?.n ? C.amber : null)}${stat('Did not start', int(L.no_start?.n), plural(L.no_start?.players || 0, 'player'), L.no_start?.n ? C.red : null)}</div>
          <div class="small muted" style="margin:12px 0 6px">Slowest devices · p50</div>${slow}
          ${L.versions?.length ? `<div class="chips">${L.versions.map((x) => `<span class="chip">${esc(x.version)} · first p90 ${fmt(x.first?.p90, 'secs')} · repeat p90 ${fmt(x.repeat?.p90, 'secs')}</span>`).join('')}</div>` : ''}
          <div class="tiny faint" style="margin-top:8px">${esc(plural(L.launches, 'launch', 'launches'))}${L.outliers ? ` · ${esc(plural(L.outliers, 'outlier'))} left out` : ''}${L.both_platforms ? ' · quits, stops and no-starts count both platforms' : ''}</div>`;
      }
      let gfx;
      if (G.empty) gfx = emptyBox(G.empty);
      else {
        const lvl = (n) => `<span class="lvl">${[1, 2, 3, 4, 5, 6].map((k) => `<i class="${k <= n ? 'on' : ''}" style="--c:${n <= 1 ? C.red : n === 2 ? C.amber : C.em}"></i>`).join('')}</span>`;
        const flag = G.flagships_low.length ? G.flagships_low.map((f) => `<span class="chip bad">${esc(device(f.device))} · ${int(f.at_level_1)} at L1${f.lite_2 ? ` · ${int(f.lite_2)} by Lite 2` : ''}</span>`).join('') : '<span class="chip good">None</span>';
        gfx = `<div class="stat-grid" style="margin-top:10px">${stat('Front loss rate', pct(G.loss_rate), `${int(G.front)} of ${int(G.launches)} launches ${delta(G.delta_loss)}`, G.front ? C.amber : null)}${stat('Background losses', int(G.lost?.background?.n), plural(G.lost?.background?.players || 0, 'player'))}${stat('Quit in play', int(G.midplay_deaths?.n), plural(G.midplay_deaths?.players || 0, 'player'), G.midplay_deaths?.n ? C.amber : null)}</div>
          <div class="small muted" style="margin:12px 0 6px">Lite fallback</div><div class="chips" style="margin-top:0">${G.lite.length ? G.lite.map((l) => `<span class="chip warn">Lite ${esc(l.level)} · ${plural(l.players, 'player')}${l.after_loss ? ` · ${int(l.after_loss)} after a loss` : ''}${isNum(l.sticky) ? ` · ${pct(l.sticky)} sticky` : ''}</span>`).join('') : '<span class="chip good">None</span>'}</div>
          <div class="small muted" style="margin:12px 0 6px">Flagships at level 1</div><div class="chips" style="margin-top:0">${flag}</div>
          <div class="small muted" style="margin:12px 0 6px">By device · most common level</div>${G.levels.length ? G.levels.map((x) => `<div class="hb" style="grid-template-columns:minmax(0,1.4fr) auto auto"><span class="ellip">${esc(device(x.device, x.form))} <span class="faint tiny">n${int(x.players)}</span>${x.flagship ? ' <span class="chip" style="padding:0 6px">flagship</span>' : ''}</span>${lvl(parseInt(x.most, 10) || 0)}<span class="${x.lite ? 'mv-dn' : 'faint'} tiny">${x.lite ? int(x.lite) + ' lite' : 'L' + esc(x.most ?? '—')}</span></div>`).join('') : '<div class="tiny faint">No devices reported.</div>'}
          ${G.both_platforms ? '<div class="tiny faint" style="margin-top:8px">Losses, Lite and quits count both platforms.</div>' : ''}`;
      }
      let checkout, short = '';
      if (K.empty) checkout = emptyBox(K.empty);
      else {
        const bp = new Map();
        for (const r of K.error_rows) { const o = bp.get(r.sku) || bp.set(r.sku, { sku: r.sku, n: 0, players: 0 }).get(r.sku); o.n += r.n; o.players += r.players; }
        const prod = [...bp.values()].sort((a, b) => b.n - a.n), pm = Math.max(1, ...prod.map((x) => x.n));
        checkout = `<div class="stat-grid" style="margin-top:10px">${stat('Attempts', int(K.attempts))}${stat('Bought', int(K.bought), null, C.em)}${stat('Errors', int(K.errors), delta(K.delta_error), K.errors ? C.red : null)}</div>
          <div class="small muted" style="margin:12px 0 6px">Errors by product</div>${prod.length ? prod.map((x) => `<div class="hb"><span class="ellip">${esc(x.sku)}</span><div class="hbar"><i style="width:${(x.n / pm * 100).toFixed(0)}%;--c:${C.red}"></i></div><span class="tiny">${int(x.n)} <span class="faint">${plural(x.players, 'player')}</span></span></div>`).join('') : '<div class="tiny faint">No errors.</div>'}
          <div class="small muted" style="margin:12px 0 6px">Failure reasons</div><div class="chips" style="margin-top:0">${K.reasons.length ? K.reasons.map((r) => `<span class="chip ${r.kind === 'error' ? 'bad' : 'warn'}">${r.kind === 'error' ? 'Error' : 'Not ready'} · ${esc(r.code)} · ${int(r.n)}</span>`).join('') : '<span class="chip good">None</span>'}${K.not_ready_n ? `<span class="chip warn">Store not ready · ${int(K.not_ready_n)}</span>` : ''}</div>
          ${K.not_ready.length ? `<div class="chips">${K.not_ready.map((r) => `<span class="chip">${esc(r.sku)} · ${esc(r.why)} · ${int(r.n)}</span>`).join('')}</div>` : ''}
          ${K.unknown_reasons ? '<div class="tiny faint" style="margin-top:8px">The game sends no error reason yet: every error reads as unknown.</div>' : ''}${K.both_platforms ? '<div class="tiny faint" style="margin-top:4px">Totals count both platforms.</div>' : ''}`;
        const sh = K.shortage;
        if (sh) short = `<div class="panel" style="border-color:${sh.n ? 'rgba(245,158,11,.45)' : 'var(--line)'}"><div class="row wrap"><span class="chip ${sh.n ? 'warn' : ''} mono">${esc(sh.event || 'Currency:Short')}</span><span class="grow"></span><span class="tiny faint">Shop opened without enough currency</span></div>
          <div class="stat-grid" style="margin-top:10px">${stat('Times', int(sh.n), plural(sh.players, 'player'), sh.n ? C.amber : null)}${stat('Then tapped', int(sh.then_tapped))}${stat('Then bought', int(sh.then_bought), sh.players ? pct(sh.then_bought / sh.players) + ' of them' : '', C.em)}</div>
          <div class="hbar" style="margin-top:10px;height:10px"><i style="width:${sh.players ? clamp((sh.then_bought / sh.players) * 100, 0, 100).toFixed(0) : 0}%;--c:${C.em}"></i></div>
          <div class="chips">${isNum(sh.short_p50) ? `<span class="chip">Short by ${int(sh.short_p50)} (median)</span>` : ''}${sh.left_unbought?.n ? `<span class="chip warn">Left unbought · ${int(sh.left_unbought.n)}</span>` : ''}${(sh.from || []).map((x) => `<span class="chip">From ${esc(x.key)} · ${int(x.n)}</span>`).join('')}</div></div>`;
      }
      return `${head}<div class="grid2" style="align-items:start">
        <div class="panel" id="diag-${s}-load"><div class="row">${ico('gauge', `style="color:${c}"`)}<h3>Load time</h3><span class="grow"></span><span class="tiny faint">p50 · p75 · p90</span></div>${load}</div>
        <div class="panel" id="diag-${s}-gfx"><div class="row">${ico('bolt', `style="color:${c}"`)}<h3>Graphics health</h3></div>${gfx}</div>
        <div class="panel" id="diag-${s}-checkout"><div class="row">${ico('cart', `style="color:${c}"`)}<h3>Checkout</h3><span class="grow"></span>${K.empty ? '' : `<span class="chip ${K.error_rate > 0.1 ? 'bad' : K.error_rate > 0 ? 'warn' : 'good'}">${pct(K.error_rate)} errors</span>`}</div>${checkout}</div>
        ${short}</div>`;
    }).join('');
    const sync = scope.map((s) => `<div class="gsub">${gameDot(s)}${esc(nameOf(s))} <span class="faint small">sync health</span></div><div class="sync">${(views[s]?.sync || []).map((x) => {
      const col = SYNC_C[x.state] || C.slate;
      return `<div class="src" style="--c:${col}"><div class="row between"><b class="small ellip">${esc(x.label)}</b><span class="tiny" style="color:${col}">● ${esc(x.word)}</span></div><div class="tiny faint">${x.last_ok ? 'OK ' + esc(ago(x.last_ok)) : 'Never succeeded'} · ${esc(x.every)}</div>${x.message ? `<div class="msg">${esc(x.message)}</div>` : ''}</div>`;
    }).join('') || '<div class="empty">No sync status.</div>'}</div>`).join('');
    el.innerHTML = `<div id="rc-alerts"><div class="sec-h"><h2>Regression alerts</h2><span class="sub">${plural(alerts.length, 'open alert')}</span></div>${alertHTML}${status}</div>
      <div class="sec">${blocks}</div>
      <div class="sec"><div class="sec-h"><h2>${ico('sync', 'style="display:inline;vertical-align:-3px"')} Source sync health</h2><span class="sub">Each source's last pull</span></div>${sync}
        <div class="foot-acts"><button class="btn-wide" type="button" data-act="notify">${ico('bell')} Notification settings</button><button class="btn-wide quiet" type="button" data-act="signout">${ico('out')} Sign out</button></div></div>`;
  }

  // ======================================================== export (src/report.js)
  const sheet = $('#rc-sheet');
  const X = { scope: 'app', system: 'all', days: 7, records: true, pick: slugs[0], open: false, version: 0, report: null, preview: false, trigger: null };
  const SCOPES = [['section', 'Current section'], ['game', 'Selected game'], ['app', 'Both games']];
  function sheetHTML() {
    const sec = VIEWS.find((v) => v.id === S.view).label;
    const count = X.scope === 'section' ? allPlayers().length : X.scope === 'game' ? playersOf(S.game === 'both' ? X.pick : S.game).length : slugs.flatMap(playersOf).length;
    const recordsOk = X.scope !== 'section' || SECTION_PAGES[S.view].includes('people');
    const subs = { section: `${sec} · ${S.game === 'both' ? 'both games' : nameOf(S.game)}`, game: S.game === 'both' ? nameOf(X.pick) : nameOf(S.game), app: slugs.map(nameOf).join(' + ') };
    return `<div class="sheet-in">
      <div class="sheet-head"><h2 id="rcx-title">${ico('copy')} Export Markdown</h2><button class="iconbtn" type="button" data-x="close" aria-label="Close">${ico('x')}</button></div>
      <div class="sheet-body">
        <div class="opt"><div class="opt-l">Scope</div><div class="opt-grid">${SCOPES.map(([k, l]) => `<button type="button" class="optbtn" data-x-scope="${k}" aria-pressed="${X.scope === k}"><b>${l}</b><small>${esc(subs[k])}</small></button>`).join('')}</div>
          ${X.scope === 'game' && S.game === 'both' ? `<div class="seg" role="group" aria-label="Game" style="margin-top:8px">${slugs.map((s) => `<button type="button" data-x-pick="${s}" aria-pressed="${X.pick === s}">${esc(nameOf(s))}</button>`).join('')}</div>` : ''}</div>
        <div class="opt"><div class="opt-l">Platform</div><div class="seg" role="group" aria-label="Platform">${[['all', 'All'], ['ios', 'iOS'], ['android', 'Android']].map(([k, l]) => `<button type="button" data-x-system="${k}" aria-pressed="${X.system === k}">${l}</button>`).join('')}</div></div>
        <div class="opt"><div class="opt-l">Period</div><div class="seg" role="group" aria-label="Period">${[[7, '7D'], [30, '30D'], [90, '90D'], [0, 'All']].map(([k, l]) => `<button type="button" data-x-days="${k}" aria-pressed="${(X.days || 0) === k}">${l}</button>`).join('')}</div></div>
        <label class="check${recordsOk ? '' : ' off'}"><input type="checkbox" id="rcx-records"${X.records && recordsOk ? ' checked' : ''}${recordsOk ? '' : ' disabled'}> <span>Include individual player records <span class="faint">(${plural(count, 'player')} in the last day)</span>${recordsOk ? '' : '<br><small class="faint">This section has no player records. Pick Players, a game or both games.</small>'}</span></label>
        <div class="xmeta" id="rcx-meta">Preparing…</div>
        <div class="pv"${X.preview ? '' : ' hidden'}><div class="row between"><span class="small muted">Preview</span><button type="button" class="link" data-x="select">Select all</button></div><textarea id="rcx-text" readonly spellcheck="false" aria-label="Markdown preview"></textarea></div>
        <textarea id="rcx-hidden" class="vh" tabindex="-1" aria-hidden="true" readonly></textarea>
        <div class="xmsg" id="rcx-msg" role="status" aria-live="polite"></div>
      </div>
      <div class="sheet-foot">
        <button type="button" class="xbtn" data-x="preview" aria-pressed="${X.preview}">${ico('eye')} ${X.preview ? 'Hide preview' : 'Preview Markdown'}</button>
        <button type="button" class="xbtn primary-x" data-x="copy" disabled>${ico('copy')} <span>Copy Markdown</span></button>
        <button type="button" class="xbtn" data-x="save" disabled>${ico('save')} Save .md</button>
      </div></div>`;
  }
  function paintSheet() {
    // Keep focus on the same control across a repaint.
    const a = sheet.contains(document.activeElement) ? document.activeElement : null;
    const key = a && Object.entries(a.dataset || {})[0], id = a?.id;
    sheet.innerHTML = sheetHTML();
    paintReport();
    const back = key ? sheet.querySelector(`[data-${key[0].replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}="${CSS.escape(key[1])}"]`) : id ? sheet.querySelector('#' + CSS.escape(id)) : null;
    back?.focus({ preventScroll: true });
  }
  function paintReport() {
    const r = X.report, meta = $('#rcx-meta', sheet);
    if (!meta) return;
    for (const k of ['copy', 'save']) $(`[data-x="${k}"]`, sheet).disabled = !r;
    if (r) {
      const lines = r.body.split('\n').length;
      meta.innerHTML = `<b>${fmt(r.bytes / 1024, 'num')} KB</b> · ${int(lines)} lines${r.count ? ` · ${plural(r.count, 'player')} · ${int(r.events)} events` : ''}<br><span class="faint mono">${esc(r.name)}</span>`;
      const t = $('#rcx-text', sheet);
      if (t && t.value !== r.body) t.value = r.body;
    }
  }
  async function generate() {
    const gen = ++X.version;
    X.report = null;
    paintSheet();
    $('#rcx-meta', sheet).textContent = 'Preparing…';
    const cancelled = () => gen !== X.version || !X.open;
    const recordsOk = X.scope !== 'section' || SECTION_PAGES[S.view].includes('people');
    const opts = { system: X.system, days: X.days || null, records: X.records && recordsOk };
    try {
      let out;
      if (X.scope === 'section') {
        const parts = [];
        for (const s of S.game === 'both' ? slugs : [S.game]) {
          if (!views[s]) continue;
          for (const page of SECTION_PAGES[S.view]) {
            const r = await exportReport({ scope: 'page', ...opts }, { page, n: S.days, g: slugs.indexOf(s), v: 'all' }, views[s], slugs, cancelled);
            if (!r || cancelled()) return;
            parts.push(r);
          }
        }
        if (!parts.length) throw new Error('Nothing to export');
        const sec = VIEWS.find((v) => v.id === S.view).label, games = S.game === 'both' ? 'both-games' : S.game;
        const intro = parts[0].body.split('\n\n')[1];
        const body = (parts.length === 1 ? parts[0].body : [`# Abyssol · ${sec} · ${S.game === 'both' ? 'Both games' : nameOf(S.game)}`, intro, ...parts.map((p) => p.body.split('\n\n').slice(2).join('\n\n'))].join('\n\n') + '\n');
        out = {
          body, count: sum(parts.map((p) => p.count)), events: sum(parts.map((p) => p.events)), bytes: new TextEncoder().encode(body).length,
          name: parts.length === 1 ? parts[0].name : ['abyssol', games, S.view === 'now' ? 'now-24h' : S.view === 'big' ? 'big-picture' : S.view, X.system, X.days ? X.days + 'd' : 'all-periods', views[slugs.find((s) => views[s])].to].join('-') + '.md',
        };
      } else {
        const g = X.scope === 'game' ? (S.game === 'both' ? X.pick : S.game) : S.game === 'both' ? slugs.find((s) => views[s]) : S.game;
        out = await exportReport({ scope: X.scope, ...opts }, { page: null, n: S.days, g: slugs.indexOf(g), v: 'all' }, views[g], slugs, cancelled);
      }
      if (!out || cancelled()) return;
      X.report = out;
      paintReport();
    } catch (e) {
      if (cancelled()) return;
      if (e instanceof Unauthorized) { closeSheet(); return expired(); }
      console.error(e);
      $('#rcx-meta', sheet).textContent = 'Report unavailable.';
      $('#rcx-msg', sheet).textContent = e?.message === 'The Central date changed. Refresh and try again.' ? e.message : e?.code ? explain(e) : 'Report unavailable. Try another selection.';
    }
  }
  function openSheet(trigger) {
    if (!loaded || !Object.keys(views).length) return toast('Nothing loaded yet');
    X.trigger = trigger;
    X.scope = S.game === 'both' ? 'app' : 'game';
    X.system = S.plat; X.days = S.days; X.records = true; X.preview = false; X.open = true;
    X.pick = S.game === 'both' ? slugs[0] : S.game;
    paintSheet();
    if (!sheet.open) sheet.showModal();
    generate();
  }
  function closeSheet() {
    X.open = false; X.version++; X.report = null;
    if (sheet.open) sheet.close();
    sheet.innerHTML = '';
    if (X.trigger?.isConnected) X.trigger.focus({ preventScroll: true });
  }
  function selectAll(t) { t.focus({ preventScroll: true }); t.select(); t.setSelectionRange(0, t.value.length); }
  async function copyReport() {
    const r = X.report, msg = $('#rcx-msg', sheet), btn = $('[data-x="copy"]', sheet);
    if (!r) return;
    let ok = false;
    try { if (navigator.clipboard?.writeText && window.isSecureContext) { await navigator.clipboard.writeText(r.body); ok = true; } } catch { /* blocked: fall back */ }
    if (!ok) {
      // Inside the dialog: a modal dialog makes everything outside it inert, and an inert textarea can't be selected.
      const t = $('#rcx-hidden', sheet);
      t.value = r.body;
      t.removeAttribute('aria-hidden');
      t.focus({ preventScroll: true }); t.select(); t.setSelectionRange(0, t.value.length);
      try { ok = document.execCommand('copy') === true; } catch { ok = false; }
      t.value = ''; t.setAttribute('aria-hidden', 'true');
    }
    if (!X.open) return;
    if (ok) {
      btn.classList.add('done'); btn.querySelector('span').textContent = 'Copied';
      msg.textContent = 'Copied Markdown. Ready to paste.';
      toast('Copied Markdown');
      setTimeout(() => { if (btn.isConnected) { btn.classList.remove('done'); btn.querySelector('span').textContent = 'Copy Markdown'; } }, 2600);
    } else {
      X.preview = true; paintSheet(); paintReport();
      selectAll($('#rcx-text', sheet));
      $('#rcx-msg', sheet).textContent = 'The browser blocked the clipboard. The Markdown is selected: use Copy.';
    }
  }
  function saveReport() {
    const r = X.report;
    if (!r) return;
    const url = URL.createObjectURL(new Blob([r.body], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = r.name; a.hidden = true;
    sheet.append(a);
    try { a.click(); $('#rcx-msg', sheet).textContent = `Saved ${r.name}`; }
    catch { $('#rcx-msg', sheet).textContent = 'Saving is blocked here. Use Copy Markdown.'; }
    finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
  }
  sheet.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target === sheet) return closeSheet();
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.xScope) { X.scope = d.xScope; return generate(); }
    if (d.xPick) { X.pick = d.xPick; return generate(); }
    if (d.xSystem) { X.system = d.xSystem; return generate(); }
    if (d.xDays != null) { X.days = +d.xDays || 0; return generate(); }
    if (d.x === 'close') return closeSheet();
    if (d.x === 'copy') return copyReport();
    if (d.x === 'save') return saveReport();
    if (d.x === 'select') return selectAll($('#rcx-text', sheet));
    if (d.x === 'preview') {
      X.preview = !X.preview;
      $('.pv', sheet).hidden = !X.preview;
      b.setAttribute('aria-pressed', String(X.preview));
      b.innerHTML = `${ico('eye')} ${X.preview ? 'Hide preview' : 'Preview Markdown'}`;
      paintReport();
    }
  });
  sheet.addEventListener('change', (e) => { if (e.target.id === 'rcx-records') { X.records = e.target.checked; generate(); } });
  sheet.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });

  // ======================================================== events
  app.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !app.contains(b) || sheet.contains(b)) return;
    const d = b.dataset;
    if (d.act === 'refresh' || d.act === 'retry') return busy ? null : load({ quiet: loaded && !!Object.keys(views).length });
    if (d.act === 'notify') return notify();
    if (d.act === 'signout') return signOut();
    if (d.act === 'export') return openSheet(b);
    if (d.game && b.closest('.filters')) { S.game = d.game; return render(); }
    if (d.plat) { if (S.plat !== d.plat) { S.plat = d.plat; load({ quiet: true }); renderChrome(); } return; }
    if (d.view) return show(d.view);
    if (d.go) return focusPanel(d.panel || 'alerts', d.slug || null);
    if (d.panel) return focusPanel(d.panel, d.slug || null);
    if (d.range) {
      if (d.range === '48h') { S.h48 = true; $$('[data-range]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.range === '48h'))); return drawCockpit(); }
      S.h48 = false;
      const n = +d.range;
      if (n !== S.days) { S.days = n; S.bench = n === 7 ? 7 : 30; return load({ quiet: true }); }
      $$('[data-range]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.range === String(n))));
      return drawCockpit();
    }
    if (d.series) { S.on[d.series] = !S.on[d.series]; if (!Object.values(S.on).some(Boolean)) S.on[d.series] = true; return drawCockpit(); }
    if (d.pf) { S.pf = d.pf; return renderPlayers(); }
    if (d.rf) { S.rf = d.rf; return renderReviews(); }
    if (d.ret) { S.ret = d.ret; $$('[data-ret]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.ret === d.ret))); return drawRetention(); }
    if (d.bench) { S.bench = +d.bench; return renderBench(); }
    if (d.tl) {
      const card = b.closest('.pcard'), open = card.classList.toggle('open');
      if (open) S.open.add(d.tl); else S.open.delete(d.tl);
      b.setAttribute('aria-expanded', String(open));
    }
  });
  // Arrow keys move between section tabs.
  $('#rc-rail').addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const i = VIEWS.findIndex((v) => v.id === S.view), next = VIEWS[(i + (e.key === 'ArrowRight' ? 1 : VIEWS.length - 1)) % VIEWS.length];
    show(next.id); $('#rt-' + next.id)?.focus();
  });
  let rz, lastW = window.innerWidth;
  const onResize = () => { clearTimeout(rz); rz = setTimeout(() => { if (Math.abs(window.innerWidth - lastW) < 8 || !loaded || !Object.keys(views).length) return; lastW = window.innerWidth; render(); }, 160); };
  window.addEventListener('resize', onResize);
  const stopCalendar = watchCalendar(() => { if (!closed) load({ quiet: true }); });

  load();
  return {
    // Another saved link or push while the page is open: switch in place when it needs no new data.
    restore(route) {
      if (busy || !loaded || X.open || route.days !== S.days || route.platform !== S.plat) return false;
      const deep = /^#\/game\//.test(location.hash);
      S.game = deep && slugs.includes(route.slug) ? route.slug : 'both';
      S.view = ROUTE_VIEW[route.page] || 'now';
      render({ keepScroll: false });
      window.scrollTo(0, 0);
      if (ROUTE_FOCUS[route.page]) requestAnimationFrame(() => focusPanel(ROUTE_FOCUS[route.page], deep ? route.slug : null));
      return true;
    },
    refresh() { if (!X.open && !busy && loaded) load({ quiet: true }); },
    close() {
      closed = true; seqNo++;
      stopCalendar();
      clearTimeout(retryTimer); clearTimeout(toastTimer); clearTimeout(rz);
      window.removeEventListener('resize', onResize);
      if (sheet.open) sheet.close();
      document.documentElement.classList.remove('radar');
      document.documentElement.style.scrollPaddingTop = '';
    },
  };
}
