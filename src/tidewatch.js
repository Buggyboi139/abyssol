// Tidewatch: the signed-in dashboard. Both games load side by side from /api/game, and every number on the page is a
// field of that answer (server/metrics.js buildGame). Nothing is invented here: a missing field reads as a dash or as
// the reason the server gives for it. Three modes: Today (the default), Big Picture and Diagnostics.
import './tidewatch.css';
import { watchCalendar } from './calendar.js';
import { dayStart, REPORT_ZONE } from '../server/zone.js';
import { slugs } from './routes.js';
import { api, explain, Unauthorized } from './api.js';
import { exportReport } from './report.js';
import { fmt, ago, day, hour, dateOf, deltaText } from './format.js';

const C = { teal: '#2dd4bf', sky: '#60a5fa', amber: '#f59e0b', coral: '#fb7185', em: '#10b981', violet: '#a78bfa', orchid: '#f0abfc', ink: '#e6edf7', dim: '#62748e' };
const GAME_COLOR = { 'pearl-tide': C.teal, 'chillwater-lake': C.sky, silvermoss: C.em };
const GAME_ABBR = { 'pearl-tide': 'PT', 'chillwater-lake': 'CW', silvermoss: 'SM' };
const GAME_NAME = { 'pearl-tide': 'Pearl Tide', 'chillwater-lake': 'Chillwater Lake', silvermoss: 'Silvermoss' };
const GAME_SHORT = { 'pearl-tide': 'Pearl Tide', 'chillwater-lake': 'Chillwater', silvermoss: 'Silvermoss' };
const PLAT = { all: 'All platforms', ios: 'iOS', android: 'Google Play' };
const PLAT_SHORT = { all: 'All', ios: 'iOS', android: 'Android' };
const SERIES = [
  { key: 'active', label: 'Active', color: C.ink },
  { key: 'returning', label: 'Returning', color: C.teal },
  { key: 'new', label: 'New', color: C.violet },
  { key: 'downloads', label: 'Downloads', color: C.orchid },
];
const MODES = [{ id: 'today', label: 'Today' }, { id: 'big', label: 'Big Picture' }, { id: 'diag', label: 'Diagnostics' }];
// Rows where less is better (config/benchmarks.json marks them "lower": true).
const LOWER = new Set(['user_loss']);
const PALETTE = ['#2dd4bf', '#60a5fa', '#a78bfa', '#f0abfc', '#fbbf24', '#34d399', '#f472b6', '#93c5fd'];
const SYNC_C = { ok: C.em, stale: C.amber, waiting: C.sky, error: C.coral, off: C.dim, never: C.dim };
// Report pages (src/report.js reportPart) behind each mode's "Current section" export.
const SECTION_PAGES = { today: ['home', 'people', 'listing', 'bench'], big: ['bench', 'ret', 'funnel', 'money', 'listing', 'channel'], diag: ['diagnostics', 'sync'] };
// Saved links and pushes (src/routes.js) land on a mode and a panel in it.
const ROUTE_MODE = { home: 'today', portfolio: 'today', diagnostics: 'diag', checkout: 'diag', loads: 'diag', graphics: 'diag', breakdown: 'big' };
const ROUTE_FOCUS = { diagnostics: 'alerts', checkout: 'checkout', loads: 'load', graphics: 'gfx', breakdown: 'funnel' };
// An alert's focus (server/alerts.js) and the panel that explains it.
const ALERT_PANEL = { load: 'load', gfx: 'gfx', store: 'checkout', funnel: 'funnel' };
const PANEL_WORD = { load: 'load time', gfx: 'graphics', checkout: 'checkout', funnel: 'funnel', alerts: 'alerts', sync: 'sync' };

const ICON = {
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  chev: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  link: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  trophy: '<path d="M6 9H4a2 2 0 0 1 0-4h2M18 9h2a2 2 0 0 0 0-4h-2M6 3h12v6a6 6 0 0 1-12 0zM9 21h6M12 15v6"/>',
  flag: '<path d="M4 22V4a1 1 0 0 1 1-1h12l-2 4 2 4H5"/>',
  sync: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M3 21v-5h5M21 3v5h-5"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  save: '<path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};
const ico = (k, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sum = (xs) => xs.reduce((a, b) => a + (b || 0), 0);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const int = (v) => fmt(v, 'int');
const usd = (v) => fmt(v, 'usd');
const pct = (v) => fmt(v, 'pct');
const plural = (n, one, many = one + 's') => `${int(n)} ${n === 1 ? one : many}`;
const abbrOf = (slug) => GAME_ABBR[slug] || String(slug).slice(0, 2).toUpperCase();
const colorOf = (slug) => GAME_COLOR[slug] || C.teal;
const shortOf = (slug) => GAME_SHORT[slug] || GAME_NAME[slug] || slug;
const acc = (slug) => `style="--acc:${colorOf(slug)}"`;
const gamePill = (slug) => `<span class="pill game" ${acc(slug)}>${esc(shortOf(slug))}</span>`;
const hourTick = new Intl.DateTimeFormat('en-US', { timeZone: REPORT_ZONE, hour: 'numeric' });
const longDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const stamp = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? dateOf(iso) : '—');
const ftueNumber = (key) => parseInt(String(key), 10) || 0;
const dur = (secs) => (!isNum(secs) ? '—' : secs < 90 ? `${Math.round(secs)} s` : fmt(secs, 'mins'));
const flagOf = (cc) => (cc && /^[a-z]{2}$/i.test(cc) ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '');
const stars = (r) => { const n = clamp(Math.round(r || 0), 0, 5); return `<span class="stars" aria-label="${esc(r ?? 0)} stars">${'★'.repeat(n)}<span class="off">${'★'.repeat(5 - n)}</span></span>`; };
// A compact axis number: 1.2k, 35, 0.4.
const tickNum = (v) => { const a = Math.abs(v); return a >= 1000 ? (v / 1000).toFixed(a >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(Math.round(v * 10) / 10); };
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
  const cls = d.good === true ? 'good' : d.good === false ? 'bad' : 'dim';
  return ` <span class="${cls} dl" title="Against the period before">${arrow}${esc(text)}${label ? ' ' + esc(label) : ''}</span>`;
}
const emptyBox = (e, fallback = 'No data yet') => `<p class="empty">${esc(e?.badge || fallback)}${e?.text ? `<br><span class="dim">${esc(e.text)}</span>` : ''}</p>`;
const tile = (k, v, s, cls = '') => `<div class="tile"><div class="k">${k}</div><div class="v ${cls}">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
const hbars = (items, max) => `<div class="hbars">${items.map((it) => `<div class="hb" style="--c:${it.color || C.teal}"><div class="hb-l"><span class="lbl">${it.label}</span><span class="n">${it.value}</span></div><div class="hb-t"><i style="width:${clamp(((it.n || 0) / (max || 1)) * 100, 0, 100).toFixed(1)}%"></i></div></div>`).join('')}</div>`;

// ======================================================== charts
let uid = 0;
// Each of these splits into four readable gridline steps.
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
function pathFor(vals, x, y, from, to) {
  let d = '', pen = false;
  for (let i = from; i <= to; i++) {
    const v = vals[i];
    if (!isNum(v)) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    pen = true;
  }
  return d;
}
/**
 * A scrubbable line or bar chart. spec: { type, labels, height, aria, yFmt, rFmt, floor, xTick(i), readout(i), defaultIdx,
 * series: [{ name, color, values, area, dash, estFrom, width, hidden, axis: 'right', kind: 'dot' }] }.
 */
function drawChart(el, spec) {
  const W = Math.max(240, Math.round(el.clientWidth || 340)), H = spec.height || 200;
  const bar = spec.type === 'bar', vis = spec.series.filter((s) => !s.hidden), right = vis.some((s) => s.axis === 'right');
  const L = 40, R = right ? 34 : 10, T = 10, B = 22, n = spec.labels.length, iw = W - L - R, ih = H - T - B;
  const maxOf = (arr) => Math.max(0, ...arr.flatMap((s) => s.values.filter(isNum)));
  const ym = niceMax(Math.max(spec.floor || 0, maxOf(vis.filter((s) => s.axis !== 'right')) * 1.04));
  const yr = niceMax(Math.max(4, maxOf(vis.filter((s) => s.axis === 'right')) * 1.04));
  const step = iw / (bar ? Math.max(1, n) : Math.max(1, n - 1));
  const x = (i) => (bar ? L + (i + 0.5) * step : L + (n <= 1 ? iw / 2 : i * step));
  const yOf = (s) => (v) => T + ih * (1 - v / (s.axis === 'right' ? yr : ym));
  const id = 'tw' + ++uid;
  let g = '', defs = '';
  for (let k = 0; k <= 4; k++) {
    const yy = (T + ih * (1 - k / 4)).toFixed(1);
    g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"${k ? ' stroke-dasharray="2 4"' : ''}/><text class="ylab" x="${L - 6}" y="${+yy + 3.5}" text-anchor="end">${esc(spec.yFmt((ym * k) / 4))}</text>`;
    if (right) g += `<text class="ylab" x="${W - R + 6}" y="${+yy + 3.5}" text-anchor="start">${esc((spec.rFmt || tickNum)((yr * k) / 4))}</text>`;
  }
  // Evenly spaced x labels that end on the latest point: every point when they fit, else every s-th.
  const lw = Math.max(0, ...spec.labels.map((_, i) => String(spec.xTick(i)).length)) * 6.6 + 10, cap = bar ? n : W < 420 ? 4 : 8;
  let st = 1;
  while (st < n && (Math.ceil(n / st) > cap || Math.ceil(n / st) * lw > iw)) st++;
  const ticks = Array.from({ length: n }, (_, i) => i).filter((i) => (n - 1 - i) % st === 0);
  ticks.forEach((i) => {
    const a = bar || n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    g += `<text class="xlab" x="${x(i).toFixed(1)}" y="${H - 5}" text-anchor="${a}">${esc(spec.xTick(i))}</text>`;
  });
  if (bar) {
    const groups = vis.filter((s) => !s.kind), gw = step * 0.74, bw = gw / Math.max(1, groups.length);
    groups.forEach((s, si) => {
      const y = yOf(s);
      s.values.forEach((v, i) => {
        if (!isNum(v) || v <= 0) return;
        const h = Math.max(1, T + ih - y(v)), bx = x(i) - gw / 2 + si * bw;
        g += `<rect x="${bx.toFixed(1)}" y="${(T + ih - h).toFixed(1)}" width="${Math.max(0.8, bw - (groups.length > 1 ? 1.2 : 0.6)).toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(3, bw / 3).toFixed(1)}" fill="${s.color}" opacity=".88"/>`;
      });
    });
    vis.filter((s) => s.kind === 'dot').forEach((s) => {
      const y = yOf(s);
      s.values.forEach((v, i) => { if (isNum(v) && v > 0) g += `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${n > 45 ? 1.6 : 2.6}" fill="${s.color}"/>`; });
    });
  } else {
    vis.forEach((s, si) => {
      const y = yOf(s), idx = s.values.map((v, i) => (isNum(v) ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) return;
      const first = idx[0], last = idx.at(-1);
      if (s.area) {
        const gid = `${id}a${si}`;
        defs += `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".22"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient>`;
        const line = pathFor(s.values.map((v, i) => (i >= first && i <= last && !isNum(v) ? 0 : v)), x, y, first, last);
        g += `<path d="${line}L${x(last).toFixed(1)} ${T + ih}L${x(first).toFixed(1)} ${T + ih}Z" fill="url(#${gid})"/>`;
      }
      const est = s.estFrom != null && s.estFrom > first ? s.estFrom : null, solidTo = est != null ? est - 1 : last, w = s.width || 2;
      g += `<path d="${pathFor(s.values, x, y, first, solidTo)}" fill="none" stroke="${s.color}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`;
      if (est != null) g += `<path d="${pathFor(s.values, x, y, est - 1, last)}" fill="none" stroke="${s.color}" stroke-width="${w}" stroke-dasharray="4 4" stroke-linecap="round"/>`;
      if (n <= 16) idx.forEach((i) => { g += `<circle cx="${x(i).toFixed(1)}" cy="${y(s.values[i]).toFixed(1)}" r="2.2" fill="${s.color}"/>`; });
    });
  }
  g += `<g class="xh"></g><rect x="${L}" y="${T}" width="${iw}" height="${ih}" fill="transparent"/>`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${esc(spec.aria || 'Chart')}">${defs ? `<defs>${defs}</defs>` : ''}${g}</svg>`;
  const svg = el.firstElementChild, xh = svg.querySelector('.xh'), ro = el.parentElement.querySelector(`[data-ro="${el.dataset.chart}"]`);
  let defIdx = n - 1;
  if (vis[0]) while (defIdx > 0 && !isNum(vis[0].values[defIdx])) defIdx--;
  if (spec.defaultIdx != null) defIdx = spec.defaultIdx;
  const show = (i) => {
    if (!n) return;
    i = clamp(i, 0, n - 1);
    let h = bar
      ? `<rect class="band" x="${(x(i) - step / 2).toFixed(1)}" y="${T}" width="${step.toFixed(1)}" height="${ih}" rx="3"/>`
      : `<line class="xhl" x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${T}" y2="${T + ih}"/>`;
    vis.forEach((s) => {
      const v = s.values[i];
      if (!isNum(v) || (bar && !s.kind)) return;
      h += `<circle cx="${x(i).toFixed(1)}" cy="${yOf(s)(v).toFixed(1)}" r="4.5" fill="${s.color}" stroke="#070c14" stroke-width="2"/>`;
    });
    xh.innerHTML = h;
    if (ro && spec.readout) ro.innerHTML = spec.readout(i);
  };
  const idxAt = (ev) => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) * (W / r.width);
    return bar ? Math.floor((px - L) / step) : Math.round((px - L) / step);
  };
  svg.addEventListener('pointermove', (e) => show(idxAt(e)));
  svg.addEventListener('pointerdown', (e) => show(idxAt(e)));
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') show(defIdx); });
  show(defIdx);
}
function sparkline(vals, color) {
  const v = vals.map((q) => (isNum(q) ? q : null)), nn = v.filter((q) => q != null);
  if (nn.length < 2) return `<svg class="spark" viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true"><line x1="0" x2="120" y1="27" y2="27" stroke="${color}" stroke-dasharray="3 4" opacity=".4" vector-effect="non-scaling-stroke"/></svg>`;
  const max = Math.max(...nn), min = Math.min(...nn), W = 120, H = 30;
  const x = (i) => (i * W) / (v.length - 1), y = (q) => H - 3 - ((H - 6) * (q - min)) / (max - min || 1);
  const first = v.findIndex((q) => q != null), last = v.map((q, i) => (q == null ? -1 : i)).filter((i) => i >= 0).pop();
  const d = pathFor(v, x, y, first, v.length - 1), gid = 'sp' + ++uid;
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".35"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${d}L${x(last).toFixed(1)} ${H}L${x(first).toFixed(1)} ${H}Z" fill="url(#${gid})"/><path d="${d}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
}

// ======================================================== benchmark thermometers
// The three zones follow the server's own grading (server/metrics.js beside / placed): behind, about typical, ahead.
function zonesOf(r) {
  const inv = LOWER.has(r.id), avg = r.average, lo = r.low, hi = r.high;
  let a, b;
  if (r.percentiles) { a = inv ? avg : lo; b = inv ? hi : avg; }
  else if (isNum(avg)) { a = isNum(lo) ? lo : avg * 0.87; b = avg * 1.15; }
  else { a = lo; b = hi; }
  if (!isNum(a) || !isNum(b) || b < a) return null;
  const top = Math.max(b * 1.6, isNum(r.top) ? r.top * 1.1 : 0, b + 1e-9);
  return { inv, a, b, max: top };
}
function thermoBar(items) {
  const ref = items.find((x) => zonesOf(x.row)) || items[0], z = zonesOf(ref.row);
  if (!z) {
    const marks = items.filter((x) => x.row.value != null).map((x) => `<span class="mk early" style="left:50%;--acc:${items.length > 1 ? colorOf(x.slug) : '#fff'}"></span>`).join('');
    return `<span class="thermo bare" aria-hidden="true">${marks}</span>`;
  }
  const pc = (v) => clamp((v / z.max) * 100, 0, 100), a = pc(z.a), b = pc(z.b);
  const segs = z.inv
    ? `<i class="z green" style="left:0;width:${a}%"></i><i class="z amber" style="left:${a}%;width:${b - a}%"></i><i class="z red" style="left:${b}%;right:0"></i>`
    : `<i class="z red" style="left:0;width:${a}%"></i><i class="z amber" style="left:${a}%;width:${b - a}%"></i><i class="z green" style="left:${b}%;right:0"></i>`;
  const ticks = isNum(ref.row.average) ? `<i class="tick" style="left:${pc(ref.row.average).toFixed(1)}%"></i>` : '';
  const mks = items.map((x) => {
    const v = x.row.value;
    if (!isNum(v)) return '';
    return `<span class="mk${v > z.max ? ' over' : ''}${x.row.early || !x.row.tone ? ' early' : ''}" style="left:${clamp(pc(v), 2, v > z.max ? 92 : 96).toFixed(1)}%;--acc:${items.length > 1 ? colorOf(x.slug) : '#fff'}" title="${esc(GAME_NAME[x.slug] || x.slug)}: ${esc(fmt(v, x.row.format))}"></span>`;
  }).join('');
  return `<span class="thermo${z.inv ? ' inv' : ''}" aria-hidden="true">${segs}${ticks}${mks}</span>`;
}
function gradeOf(r) {
  if (r.value == null) return { cls: '', text: '—' };
  if (r.early || !r.tone) return { cls: 'early', text: 'Early' };
  if (r.tone === 'good') return { cls: 'good', text: r.short || 'Ahead' };
  if (r.tone === 'flat') return { cls: 'typical', text: r.short || 'Typical' };
  return { cls: 'watch', text: r.short || 'Behind' };
}
function plainOf(r) {
  if (r.value == null) return r.need || 'No figure yet';
  const typ = isNum(r.average) ? ` against ${r.percentiles ? 'a peer median' : 'a typical'} ${fmt(r.average, r.format)}` : isNum(r.low) && isNum(r.high) ? ` against a usual ${fmt(r.low, r.format)}–${fmt(r.high, r.format)}` : '';
  if (r.early || !r.tone) return `Early read: ${fmt(r.value, r.format)} so far${typ}. Too early to grade.`;
  return `${r.verdict || r.short || ''}${r.verdict ? ':' : ''} ${fmt(r.value, r.format)}${typ}.`.trim();
}

// ======================================================== the dashboard
export function tidewatch(root, { slug, platform = 'all', days = 7, page = 'home', notify, signOut, expired }) {
  const deepGame = /^#\/game\//.test(location.hash || '');
  let stored = null;
  try { stored = JSON.parse(sessionStorage.getItem('abyssol.nav') || 'null'); } catch { /* private mode */ }
  const S = {
    game: deepGame && slugs.includes(slug) ? slug : 'both',
    plat: platform, days, h48: false,
    mode: page !== 'home' && page !== 'portfolio' ? ROUTE_MODE[page] || 'today' : (MODES.some((m) => m.id === stored?.mode) ? stored.mode : 'today'),
    on: { active: true, returning: true, new: true, downloads: true },
    pf: 'all', ret: 'all', bench: days === 7 ? 7 : 30, open: new Set(), reviewsAll: false, playersAll: false,
  };
  let pendingFocus = ROUTE_FOCUS[page] ? { slug: deepGame ? slug : null, panel: ROUTE_FOCUS[page] } : null;
  let views = {}, errors = {}, benchViews = {}, benchKey = '', loaded = false, busy = false, seqNo = 0, closed = false, retryTimer, toastTimer;
  const CH = {};

  document.documentElement.classList.add('tidewatch');
  root.innerHTML = `<div class="tw" id="tw">
    <header class="top" id="tw-top"><div class="wrap">
      <div class="bar">
        <h1 class="brand"><svg class="logo" viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="tw-lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2dd4bf"/><stop offset="1" stop-color="#60a5fa"/></linearGradient></defs><circle cx="12" cy="12" r="10.5" fill="none" stroke="url(#tw-lg)" stroke-width="1.6"/><path d="M4 13.5c2.2-2 4.4-2 6.6 0s4.4 2 6.6 0c.9-.8 1.8-1.3 2.8-1.5M5.5 17.5c1.8-1.4 3.7-1.4 5.5 0s3.7 1.4 5.5 0" fill="none" stroke="url(#tw-lg)" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="7.5" r="1.6" fill="#2dd4bf"/></svg><span class="idn"><span class="name"><span>Abyssol</span><span class="sep">·</span><span class="sub">Tidewatch</span></span>
        <button type="button" class="sync" id="tw-sync" data-panel="sync" title="Last data sync"><span class="dot"></span><span id="tw-sync-ago">—</span></button></span></h1>
        <div class="acts">
          <button class="iconbtn" type="button" data-act="refresh" aria-label="Refresh" title="Refresh">${ico('sync')}</button>
          <button class="iconbtn bell" type="button" data-act="notify" aria-label="Notifications" title="Notifications">${ico('bell')}<i class="bell-dot" id="tw-bell-dot" hidden></i></button>
          <button type="button" class="btn-copy" data-act="export" aria-haspopup="dialog" aria-label="Copy Markdown report">${ico('copy')}<span><span class="cw">Copy </span>MD</span></button>
          <button class="iconbtn" type="button" data-act="signout" aria-label="Sign out" title="Sign out">${ico('out')}</button>
        </div>
      </div>
      <nav class="modes" id="tw-modes" role="tablist" aria-label="View" data-i="0"><span class="thumb" aria-hidden="true"></span>${MODES.map((m) => `<button type="button" role="tab" id="tw-tab-${m.id}" data-mode="${m.id}" aria-controls="tw-main" aria-selected="false">${m.label}</button>`).join('')}</nav>
    </div></header>
    <div class="wrap">
      <section class="filters" id="tw-filters" aria-label="Filters"></section>
      <main id="tw-main" role="tabpanel"></main>
      <footer id="tw-foot"></footer>
    </div>
    <div class="toast" id="tw-toast" role="status" aria-live="polite"></div>
    <dialog class="sheet info" id="tw-info" aria-labelledby="tw-info-title"></dialog>
    <dialog class="sheet xsheet" id="tw-sheet" aria-labelledby="twx-title"></dialog>
  </div>`;
  const app = root.querySelector('#tw'), main = app.querySelector('#tw-main');
  const $ = (q, el = app) => el.querySelector(q), $$ = (q, el = app) => [...el.querySelectorAll(q)];

  // ------------------------------------------------ data
  const inScope = () => (S.game === 'both' ? slugs : [S.game]).filter((s) => views[s]);
  const isLive = (v) => !!(v && v.state === 'live' && v.extras?.analysis);
  const liveScope = () => inScope().filter((s) => isLive(views[s]));
  const multi = () => inScope().length > 1;
  const nameOf = (s) => views[s]?.game?.name || GAME_NAME[s] || s;
  const rowsOf = (s, src = views) => src[s]?.extras?.benchmarks?.rows || [];
  const rowOf = (s, id, src = views) => rowsOf(s, src).find((r) => r.id === id) || null;
  const playersOf = (s) => (views[s]?.extras?.stories?.players || []).map((p) => ({ ...p, slug: s }));
  const reviewsOf = (s) => (views[s]?.extras?.listing?.reviews || []).map((r) => ({ ...r, slug: s }));
  const allPlayers = () => inScope().flatMap(playersOf).sort((a, b) => Date.parse(b.last_seen) - Date.parse(a.last_seen));
  const allReviews = () => inScope().flatMap(reviewsOf).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
  const alertsOf = (s) => views[s]?.alerts || [];
  const scopeAlerts = () => inScope().flatMap((s) => alertsOf(s).map((a) => ({ ...a, slug: s }))).sort((a, b) => (b.severity === 'critical') - (a.severity === 'critical'));
  const itemsFor = (id, src = views, scope = inScope()) => scope.map((s) => ({ slug: s, row: rowOf(s, id, src) })).filter((x) => x.row);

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
    renderChrome();
    main.innerHTML = `<div class="strip">${slugs.map((s) => `<div class="gcard skel" ${acc(s)}><span class="gc-head"><span class="gdot"></span><span class="gc-name">${esc(shortOf(s))}</span></span><span class="gc-cap" style="margin-top:10px">Loading…</span></div>`).join('')}</div>`;
  }
  function paintError() {
    renderChrome();
    const msg = Object.entries(errors).map(([s, m]) => `${GAME_NAME[s] || s}: ${m}`).join(' · ') || 'Something went wrong.';
    main.innerHTML = `<section class="card" role="alert"><div class="card-h"><h2>Couldn't load the dashboard</h2></div><p class="muted">${esc(msg)}</p><button class="full-btn" type="button" data-act="retry">Try again</button></section>`;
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
    if (S.mode === 'big') { const el = $('#bp-bench'); if (el) el.outerHTML = benchSection(); }
  }

  // ------------------------------------------------ shell
  function saveNav() {
    const q = new URLSearchParams({ range: S.days + 'd', platform: S.plat });
    const next = (S.game === 'both' ? '#/overview?' : `#/game/${S.game}?`) + q;
    if (location.hash !== next) history.replaceState(history.state, '', next);
    try { sessionStorage.setItem('abyssol.nav', JSON.stringify({ mode: S.mode })); } catch { /* private mode */ }
  }
  function seg(name, opts, cur, cls = '') {
    return `<div class="seg ${cls}" role="group" aria-label="${esc(name)}">${opts.map(([v, l, title]) => `<button type="button" data-${name}="${v}" data-v="${v}" aria-pressed="${String(v) === String(cur)}"${title ? ` title="${esc(title)}"` : ''}>${l}</button>`).join('')}</div>`;
  }
  function renderChrome() {
    const i = MODES.findIndex((m) => m.id === S.mode), nav = $('#tw-modes');
    nav.dataset.i = i;
    const n = loaded ? inScope().reduce((a, s) => a + alertsOf(s).length, 0) : 0;
    for (const m of MODES) {
      const b = $(`#tw-tab-${m.id}`);
      b.setAttribute('aria-selected', String(m.id === S.mode));
      b.tabIndex = m.id === S.mode ? 0 : -1;
      b.innerHTML = m.id === 'diag' && n ? `${m.label}<span class="alert-count" aria-label="${plural(n, 'open alert')}">${n}</span>` : m.label;
    }
    const game = seg('game', [['both', 'All'], ...slugs.map((s) => [s, esc(shortOf(s)), GAME_NAME[s]])], S.game);
    const plat = seg('plat', [['all', 'All'], ['ios', 'iOS'], ['android', 'Android']], S.plat);
    const range = S.mode === 'big' ? seg('range', [[7, '7D'], [30, '30D'], [90, '90D']], S.h48 ? '' : S.days, 'range') : '';
    $('#tw-filters').innerHTML = `<div class="frow">${game}</div><div class="frow">${plat}${range}</div>`;
    // Sync health across both games' sources: red on an error, amber when one runs late, teal when all are fresh.
    const all = Object.values(views).flatMap((v) => v.sync || []);
    const state = all.some((x) => x.state === 'error') ? 'bad' : all.some((x) => x.state === 'stale') ? 'warn' : 'ok';
    const last = all.map((x) => x.last_ok).filter(Boolean).sort().at(-1);
    const sync = $('#tw-sync');
    sync.className = `sync ${loaded ? state : ''}`;
    $('#tw-sync-ago').textContent = last ? ago(last) : loaded ? 'No sync yet' : '—';
    sync.title = !loaded ? 'Loading' : state === 'bad' ? 'A source failed its last sync. Open Diagnostics.' : state === 'warn' ? 'A source is running late. Open Diagnostics.' : `Last sync ${last ? ago(last) : '—'}`;
    sync.setAttribute('aria-label', sync.title);
    const anyAlert = Object.values(views).some((v) => v.alerts?.length);
    $('#tw-bell-dot').hidden = !anyAlert;
    $('[data-act="notify"]').setAttribute('aria-label', anyAlert ? 'Notifications · open regression alerts' : 'Notifications');
    const gen = Object.values(views).map((v) => v.generated_at).filter(Boolean).sort().at(-1);
    $('#tw-foot').textContent = gen ? `Read ${stamp(gen)} · ${ago(gen)} · days reset at midnight Central` : '';
    const top = $('#tw-top');
    if (top) document.documentElement.style.scrollPaddingTop = top.offsetHeight + 12 + 'px';
  }
  function render({ keepScroll = true, animate = false } = {}) {
    const y = window.scrollY;
    for (const k in CH) delete CH[k];
    renderChrome();
    const missing = Object.keys(errors).map((s) => `<p class="empty bad" role="alert">${esc(GAME_NAME[s] || s)}: ${esc(errors[s])}</p>`).join('');
    main.innerHTML = missing + (S.mode === 'today' ? viewToday() : S.mode === 'big' ? viewBig() : viewDiag());
    main.classList.remove('enter');
    if (animate) { void main.offsetWidth; main.classList.add('enter'); }
    mountCharts();
    saveNav();
    if (keepScroll) window.scrollTo(0, y);
  }
  function setMode(mode, { scroll = true } = {}) {
    if (S.mode === mode) { if (scroll) window.scrollTo({ top: 0 }); return; }
    S.mode = mode;
    render({ keepScroll: !scroll, animate: true });
    if (scroll) window.scrollTo({ top: 0 });
  }
  function toast(msg, err = false) {
    const t = $('#tw-toast');
    t.className = 'toast' + (err ? ' err' : '');
    t.innerHTML = ico(err ? 'alert' : 'check') + esc(msg);
    void t.offsetWidth;
    t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
  }
  function flashEl(id) {
    const t = document.getElementById(id);
    if (!t) return false;
    t.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash');
    setTimeout(() => t.classList.remove('flash'), 1700);
    return true;
  }
  // A panel: alerts, load, gfx, checkout, sync (Diagnostics), funnel or bench:<id> (Big Picture), for one game or the first that has it.
  function focusPanel(panel, slug) {
    const big = panel === 'funnel' || panel.startsWith('bench');
    setMode(big ? 'big' : 'diag', { scroll: false });
    const order = slug ? [slug, ...inScope()] : inScope();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (panel === 'alerts') return flashEl('dg-alerts');
      if (panel === 'sync') return flashEl('dg-sync');
      if (panel.startsWith('bench')) { const id = panel.split(':')[1]; return (id && flashEl('bm-' + id)) || flashEl('bp-bench'); }
      for (const s of order) if (flashEl(panel === 'funnel' ? `bp-ftue-${s}` : `dg-${panel}-${s}`)) return;
      flashEl(panel === 'funnel' ? 'bp-ftue' : `dg-${panel}`);
    }));
  }

  // ------------------------------------------------ charts registry: drawn after insertion so each sizes to its box
  function chartBox(id, spec, readoutCls = '') {
    CH[id] = spec;
    return `<div class="readout ${readoutCls}" data-ro="${id}"></div><div class="chart" data-chart="${id}" style="height:${spec.height || 200}px"></div>`;
  }
  function mountCharts() { $$('[data-chart]', main).forEach((el) => { const s = CH[el.dataset.chart]; if (s) drawChart(el, s); }); }

  // ======================================================== TODAY
  function viewToday() {
    if (!inScope().length) return '<p class="empty">No game loaded.</p>';
    return verdictCard() + liveStrip() + playersChartCard() + thermoCard() + reviewsCard() + playersCard();
  }
  // The morning verdict: a grade from how many graded benchmarks sit ahead of, about at, or behind typical.
  function verdictModel() {
    const scope = liveScope();
    const graded = scope.flatMap((s) => rowsOf(s).filter((r) => r.value != null && !r.early && r.tone).map((r) => ({ ...r, slug: s })));
    const good = graded.filter((r) => r.tone === 'good'), flat = graded.filter((r) => r.tone === 'flat'), bad = graded.filter((r) => r.tone === 'bad');
    const early = scope.reduce((a, s) => a + rowsOf(s).filter((r) => r.value != null && (r.early || !r.tone)).length, 0);
    const score = graded.length ? (good.length + flat.length * 0.5) / graded.length : null;
    const grade = score == null ? '—' : score >= 0.85 ? 'A' : score >= 0.72 ? 'A−' : score >= 0.6 ? 'B+' : score >= 0.48 ? 'B' : score >= 0.35 ? 'C' : 'D';
    const alerts = scopeAlerts(), crit = alerts.some((a) => a.severity === 'critical');
    const tone = crit || grade === 'C' || grade === 'D' ? 'bad' : alerts.length || grade === 'B' ? 'warn' : grade === '—' ? 'calm' : 'good';
    const headline = graded.length
      ? `${good.length} of ${graded.length} graded benchmarks ahead of typical, ${flat.length} about typical, ${bad.length} behind${early ? ` · ${early} too early to grade` : ''}${alerts.length ? ` · ${plural(alerts.length, 'open alert')}` : ''}.`
      : `No benchmark has enough data to grade yet${early ? ` (${early} early reads)` : ''}${alerts.length ? ` · ${plural(alerts.length, 'open alert')}` : ''}.`;
    return { grade, tone, headline, good, bad, alerts };
  }
  function verdictCard() {
    const M = verdictModel(), scope = liveScope();
    const glow = { good: C.teal, warn: C.amber, bad: C.coral, calm: C.sky }[M.tone];
    const title = { good: "You're doing well today", warn: 'Attention needed', bad: 'Attention needed', calm: "It's early. Here's what we know" }[M.tone];
    const tday = scope.map((s) => views[s].today).filter(Boolean);
    const playing = tday.map((t) => t.now?.active).filter(isNum), rev = tday.map((t) => t.last24h?.revenue).filter(isNum);
    const dls = scope.map((s) => dl24(s)).filter((d) => isNum(d.value)), dlEst = dls.some((d) => d.est);
    const who = (s) => (multi() ? `<b>${esc(shortOf(s))}:</b> ` : '');
    const wins = M.good.slice().sort((a, b) => (b.ratio ?? 1) - (a.ratio ?? 1)).slice(0, 3)
      .map((r) => `<button type="button" class="vchip win" data-panel="bench:${esc(r.id)}">${ico('trophy')}<span class="t">${who(r.slug)}${esc(r.label)} · ${esc(r.verdict || r.short || '')}</span>${ico('right', 'go')}</button>`).join('');
    const checks = [
      ...M.alerts.map((a) => `<button type="button" class="vchip ${a.severity === 'critical' ? 'critical' : 'warning'}" data-panel="${ALERT_PANEL[a.focus] || 'alerts'}" data-slug="${a.slug}">${ico('alert')}<span class="t">${who(a.slug)}${esc(a.title || a.label || a.rule)}</span>${ico('right', 'go')}</button>`),
      ...M.bad.map((r) => `<button type="button" class="vchip warning" data-panel="bench:${esc(r.id)}">${ico('alert')}<span class="t">${who(r.slug)}${esc(r.label)} · ${esc(r.verdict || r.short || 'behind typical')}</span>${ico('right', 'go')}</button>`),
      ...inScope().flatMap((s) => (views[s].sync || []).filter((x) => x.state === 'error').map((x) => `<button type="button" class="vchip critical" data-panel="sync">${ico('alert')}<span class="t">${who(s)}${esc(x.label)} sync failed</span>${ico('right', 'go')}</button>`)),
    ].slice(0, 4).join('');
    return `<section class="card verdict" style="--glow:${glow}" aria-label="Morning verdict">
      <div class="v-top"><div class="orb" role="img" aria-label="Overall grade ${esc(M.grade)}">${esc(M.grade)}</div>
        <div><div class="v-eyebrow">${esc(scope[0] ? longDay.format(new Date(views[scope[0]].to + 'T00:00:00Z')) : '')} · Morning verdict</div><h2 class="v-title">${title}</h2></div></div>
      <p class="v-head">${esc(M.headline)}</p>
      <div class="v-stats"><span><b>${playing.length ? int(sum(playing)) : '—'}</b> playing today</span><span><b>${dls.length ? (dlEst ? '≈' : '') + int(sum(dls.map((d) => d.value))) : '—'}</b> downloads · 24h</span><span><b>${rev.length ? usd(sum(rev)) : '—'}</b> revenue · 24h</span></div>
      <div class="v-chips cols">
        <div class="v-chips" style="margin-top:0"><div class="v-label">Winning</div>${wins || '<p class="empty">Nothing graded ahead of typical yet.</p>'}</div>
        <div class="v-chips" style="margin-top:0"><div class="v-label">Check this</div>${checks || '<p class="empty">Nothing needs you right now.</p>'}</div>
      </div>
    </section>`;
  }
  // Today's downloads: the store's figure when it has posted, else the server's install estimate (first launches).
  function dl24(s) {
    const v = views[s], a = v?.extras?.analysis?.today || {};
    const store = v?.charts?.downloads?.today;
    return { value: store ?? a.i ?? null, est: store == null && a.i != null };
  }
  function liveStrip() {
    const cards = slugs.filter((s) => views[s] || errors[s]).map((s) => {
      const v = views[s], sel = S.game === s, dim = S.game !== 'both' && !sel;
      const head = (badge) => `<span class="gc-head"><span class="gdot"></span><span class="gc-name">${esc(shortOf(s))}</span>${badge}</span>`;
      if (!isLive(v)) {
        return `<button type="button" class="gcard${sel ? ' sel' : ''}${dim ? ' faded' : ''}" ${acc(s)} data-gcard="${s}" aria-pressed="${sel}">${head('')}
          <span class="gc-big dim">—</span><span class="gc-cap">${esc(errors[s] || v?.state_label || 'Unavailable')}</span><span class="gc-tap">${sel ? 'Tap to show both' : 'Tap to focus'}</span></button>`;
      }
      const t = v.today, d = t?.last24h || {}, a = v.extras.analysis.today || {}, L = v.extras.listing;
      const nw = d.new, rt = d.returning, nr = (nw || 0) + (rt || 0), newPct = nr ? ((nw || 0) / nr) * 100 : 0;
      const dl = dl24(s), revenue = d.revenue ?? a.r ?? null;
      const rating = L?.rating ?? t?.rating?.value ?? null, ratingN = L?.rating_count ?? t?.rating?.count ?? null;
      const n = alertsOf(s).length, unchecked = v.alerts_status && !['ok', 'not_live'].includes(v.alerts_status);
      const active = v.charts.players?.series?.find((x) => x.id === 'active')?.values || [];
      const badge = n ? `<span class="abadge" title="${plural(n, 'open alert')}">${ico('alert')}${n}</span>` : unchecked ? `<span class="abadge warn" title="Regressions not checked">${ico('alert')}?</span>` : `<span class="okbadge" title="No alerts">${ico('check')}</span>`;
      return `<button type="button" class="gcard${sel ? ' sel' : ''}${dim ? ' faded' : ''}" ${acc(s)} data-gcard="${s}" aria-pressed="${sel}" aria-label="${esc(nameOf(s))}: ${int(d.active)} active in 24 hours. ${sel ? 'Tap to show both games' : 'Tap to filter to this game'}">
        ${head(badge)}
        <span class="gc-big">${int(d.active)}</span><span class="gc-cap">Active · 24h</span>
        <span class="gc-split"><span><b>${int(nw)}</b> new</span><span><b>${int(rt)}</b> ret</span></span>
        <span class="nr-bar"><i style="width:${newPct.toFixed(1)}%"></i></span>
        ${sparkline(active.slice(-14), colorOf(s))}
        <span class="gc-kv">
          <span><span class="kk">Downloads</span><span class="vv">${dl.est ? '≈' : ''}${int(dl.value)}</span></span>
          <span><span class="kk">Revenue</span><span class="vv">${usd(revenue)}</span></span>
          <span><span class="kk">Rating</span><span class="vv"><span class="star">★</span> ${rating == null ? '—' : fmt(rating, 'num')} <span class="dim">(${int(ratingN)})</span></span></span>
        </span>
        <span class="gc-tap">${sel ? 'Tap to show both' : 'Tap to focus'}</span>
      </button>`;
    }).join('');
    return `<section aria-label="Both games live"><div class="sec-title" style="margin:0 2px 8px">Both games · live${S.plat !== 'all' ? ' · ' + esc(PLAT[S.plat]) : ''}</div><div class="strip">${cards}</div></section>`;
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
        const vals = s.values.slice(), est = vals.map(() => false);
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
  function playersChartCard() {
    const h48 = S.h48, D = h48 ? combineHourly() : combineDaily(), labels = h48 ? D.hours : D.dates;
    const avail = (k) => !!D.has[k];
    const pills = SERIES.map((s) => {
      const dis = !avail(s.key);
      return `<button type="button" class="chip sm" style="--c:${s.color}" data-series="${s.key}" aria-pressed="${S.on[s.key] && !dis}"${dis ? ` disabled title="${h48 ? 'Not counted by the hour' : 'Not reported for this view'}"` : ''}><span class="sw"></span>${s.label}</button>`;
    }).join('');
    const rng = `<div class="seg range" role="group" aria-label="Chart range">${[7, 30, 90].map((r) => `<button type="button" data-range="${r}" aria-pressed="${!h48 && S.days === r}">${r}D</button>`).join('')}<button type="button" data-range="48h" aria-pressed="${h48}">48h</button></div>`;
    let body;
    if (!labels.length) {
      body = `<p class="empty">${h48 ? 'No hourly counts for the last 48 hours yet.' : esc(liveScope().map((s) => views[s].charts.players?.empty?.badge).find(Boolean) || 'No players by day yet.')}</p>`;
    } else {
      const firstEst = h48 ? -1 : D.est.indexOf(true);
      const series = SERIES.map((s) => ({
        name: s.label, key: s.key, color: s.color, values: avail(s.key) ? D[s.key] : labels.map(() => null), hidden: !S.on[s.key] || !avail(s.key),
        area: s.key === 'active', estFrom: s.key === 'downloads' && firstEst >= 0 ? firstEst : null, width: s.key === 'active' ? 2.4 : 2,
      }));
      const spec = {
        labels, series, height: 220, floor: 4, aria: h48 ? 'Players by hour, last 48 hours' : `Players by day, last ${S.days} days`,
        yFmt: tickNum, xTick: (i) => (h48 ? hourTick.format(new Date(labels[i])) : day(labels[i])),
        readout: (i) => {
          const est = !h48 && D.est[i];
          const when = h48 ? hour(labels[i]) : longDay.format(new Date(labels[i] + 'T00:00:00Z'));
          const rev = !h48 && isNum(D.revenue[i]) ? ` · <span class="good">${usd(D.revenue[i])}</span>${isNum(D.tx[i]) ? ` <span class="dim">· ${plural(D.tx[i], 'purchase')}</span>` : ''}` : '';
          return `<div class="ro-d">${esc(when)}${rev}${est ? ' <span class="pill warn">downloads est.</span>' : ''}</div><div class="ro-grid">${series.map((s) => {
            const v = s.values[i], off = s.hidden;
            return `<div class="ro-t${off ? ' off' : ''}" style="--c:${s.color}"><span class="ro-k"><i></i>${s.name}</span><b>${!avail(s.key) || !isNum(v) ? '—' : (s.estFrom != null && i >= s.estFrom ? '≈' : '') + int(v)}</b></div>`;
          }).join('')}</div>`;
        },
      };
      const notes = h48 ? ['Hourly, Central time. Returning and downloads are daily only.', ...D.notes]
        : [...(firstEst >= 0 ? ['<span class="dash-key"></span> Downloads: first launches stand in until the store reports land (RevenueCat real-time estimate).'] : []), ...liveScope().flatMap((s) => (views[s].charts.players?.notes || []).map((n) => `${multi() ? abbrOf(s) + ': ' : ''}${n}`))];
      body = chartBox('players', spec, 'ro-players') + (notes.length ? `<p class="chart-note">${notes.map((n) => (n.startsWith('<span') ? n : esc(n))).join('<br>')}</p>` : '');
    }
    return `<section class="card" aria-label="Players by ${h48 ? 'hour' : 'day'}">
      <div class="card-h"><h2>Players by ${h48 ? 'hour' : 'day'}</h2><span class="hint">${S.game === 'both' ? 'Both games added together · ' : ''}${esc(PLAT[S.plat])} · tap or drag the chart</span></div>
      <div class="chart-ctrl"><div class="chips">${pills}</div>${rng}</div>
      ${body}
    </section>`;
  }
  function thermoRow(id, full, src = views) {
    const items = itemsFor(id, src);
    if (!items.length) return '';
    const r0 = items[0].row, m = items.length > 1;
    const vals = m ? items.map((x) => `<span class="gv" ${acc(x.slug)}>${abbrOf(x.slug)} ${esc(fmt(x.row.value, r0.format))}</span>`).join('') : `<span>${esc(fmt(r0.value, r0.format))}</span>`;
    const grades = items.map((x) => { const g = gradeOf(x.row); return `<span class="grade ${g.cls}" title="${esc(nameOf(x.slug))}">${esc(g.text)}</span>`; }).join('');
    let plain;
    if (full || !m) plain = items.map((x) => `<span class="pg">${m ? `<b style="color:${colorOf(x.slug)}">${esc(shortOf(x.slug))}.</b> ` : ''}${esc(plainOf(x.row))}</span>`).join('');
    else plain = items.map((x) => `<b style="color:${colorOf(x.slug)}">${esc(shortOf(x.slug))}</b> ${esc(x.row.value == null ? (x.row.need || 'no figure yet').toLowerCase() : x.row.early || !x.row.tone ? 'too early to grade' : (x.row.verdict || x.row.short || '').toLowerCase())}`).join(' · ') + (isNum(r0.average) ? `. Typical is ${esc(fmt(r0.average, r0.format))}.` : '.');
    return `<button type="button" class="trow"${full ? ` id="bm-${esc(id)}"` : ''} data-bench="${esc(id)}" data-src="${src === views ? 'main' : 'alt'}" aria-label="${esc(r0.label)}: details">
      <span class="t-top"><span class="t-label">${esc(r0.label)}${LOWER.has(id) ? ' <span class="dim">· lower is better</span>' : ''}</span><span class="t-side"><span class="t-vals">${vals}</span><span class="t-grades">${grades}</span></span></span>
      ${thermoBar(items)}
      <span class="t-plain">${plain}</span>
      ${full ? `<span class="t-src">${ico('info')}How it's measured · ${esc(r0.source || 'Source')}</span>` : ''}
    </button>`;
  }
  function thermoCard() {
    const scope = inScope();
    const QUICK = ['d1', 'playtime', 'session_length', 'store_conversion', 'page_to_download', 'downloads_month', 'd7', 'paying_players'];
    const has = (id) => scope.some((s) => rowOf(s, id));
    const avail = (id) => scope.some((s) => rowOf(s, id)?.value != null);
    const ids = [...QUICK.filter(avail), ...QUICK.filter((id) => !avail(id) && has(id))].slice(0, 5);
    const total = new Set(scope.flatMap((s) => rowsOf(s).map((r) => r.id))).size;
    return `<section class="card" aria-label="Benchmarks">
      <div class="card-h"><h2>How you compare</h2><span class="hint">vs. typical games · last ${S.days} days</span></div>
      <div class="pills" style="margin:-4px 0 8px"><span class="pill bad">Behind</span><span class="pill warn">About typical</span><span class="pill good">Ahead</span>${multi() ? scope.map((s) => `<span class="pill game" ${acc(s)}>${abbrOf(s)} marker</span>`).join('') : ''}</div>
      <div class="thermo-list">${ids.map((id) => thermoRow(id, false)).join('') || `<p class="empty">${liveScope().length ? 'No benchmarks for this view yet.' : 'Benchmarks start when a game is live.'}</p>`}</div>
      <button type="button" class="full-btn" data-panel="bench">See all ${total || ''} benchmarks ${ico('right')}</button>
    </section>`;
  }
  function playTiles(v) {
    return (v.extras?.more || []).filter((t) => t.source === 'Google Play' && /^(Rating|Reviews, last 7 days)$/.test(t.label));
  }
  function ratingBlock(s) {
    const v = views[s], L = v?.extras?.listing, play = isLive(v) ? playTiles(v) : [];
    let ios = '';
    if (!isLive(v)) ios = `<p class="empty">${esc(v?.state_label || errors[s] || 'Unavailable')} · No listing yet</p>`;
    else if (L) {
      const pend = (L.pending || []).map((p) => `<span class="pill warn">${ico('clock')}${esc(p.version)} · ${esc(p.label)}${p.created ? ' since ' + esc(stamp(p.created)) : ''}${p.release ? ' · ' + esc(p.release) + ' release' : ''}</span>`).join('');
      const rated = new Set((L.by_storefront || []).map((x) => x.cc));
      const sfs = [...(L.by_storefront || []).map((x) => `<span class="sf">${flagOf(x.cc)} ${esc(x.cc)} <b>${x.rating == null ? '—' : fmt(x.rating, 'num')}</b> <span class="dim">${int(x.count)}</span></span>`),
        ...(L.storefronts || []).filter((c) => !rated.has(c)).map((c) => `<span class="sf">${flagOf(c)} ${esc(c)} <span class="dim">—</span></span>`)].join('');
      const change = v.today?.rating?.change;
      ios = `<div class="rating-row"><span class="plat">App Store</span><span class="big">${L.rating == null ? '—' : fmt(L.rating, 'num')}</span>${stars(L.rating)}<span class="muted" style="font-size:12px">${int(L.rating_count)} ratings · ${int(L.reviews_total)} written${isNum(change) && change > 0 ? ` · <span class="good">+${int(change)} today</span>` : ''}</span>
        <span class="pills" style="width:100%"><span class="pill good">${esc(L.version || '—')} on sale${L.version_released ? ' since ' + esc(stamp(L.version_released)) : ''}</span>${pend}${L.released ? `<span class="pill">First released ${esc(stamp(L.released))}</span>` : ''}</span>
        ${sfs ? `<span class="pills" style="width:100%">${sfs}</span>` : ''}
        <span class="dim" style="font-size:11px;width:100%">${esc(L.store || 'App Store')} · checked ${esc(ago(L.checked_at))}</span></div>`;
    } else if (S.plat !== 'android') ios = '<p class="empty">No App Store listing snapshot yet.</p>';
    const pl = play.length ? `<div class="rating-row"><span class="plat">Google Play</span>${play.map((t) => `<span class="pill">${esc(t.label)} <b>${esc(fmt(t.value, t.format))}</b></span>`).join('')}${S.plat === 'android' ? '<span class="dim" style="font-size:11px;width:100%">Google Play written reviews aren\'t connected.</span>' : ''}</div>`
      : S.plat === 'android' && isLive(v) ? '<p class="empty">Google Play written reviews aren\'t connected. The App Store listing shows on All and iOS.</p>' : '';
    return `<div class="panel" ${acc(s)}><div class="gname-h"><span class="gdot"></span>${esc(nameOf(s))}</div>${ios}${pl}</div>`;
  }
  function reviewItem(r) {
    return `<article class="review">
      <div class="rv-top"><span class="rv-stars${r.rating <= 2 ? ' low' : ''}">★ ${esc(r.rating)}</span>${gamePill(r.slug)}<span class="pill">App Store${r.version ? ' ' + esc(r.version) : ''}</span>${r.territory ? `<span class="pill">${flagOf(r.territory)} ${esc(String(r.territory).toUpperCase())}</span>` : ''}</div>
      ${r.title ? `<h3 class="rv-title">${esc(r.title)}</h3>` : ''}${r.body ? `<p class="rv-body">${esc(r.body)}</p>` : ''}
      <p class="rv-meta">${r.author ? esc(r.author) + ' · ' : ''}${esc(stamp(r.at))}${r.at ? ' · ' + esc(ago(r.at)) : ''}</p>
    </article>`;
  }
  function reviewsCard() {
    const rv = allReviews(), shown = S.reviewsAll ? rv : rv.slice(0, 3);
    return `<section class="card" aria-label="Reviews">
      <div class="card-h"><h2>Reviews spotlight</h2><span class="hint">${plural(rv.length, 'written review')}${S.plat === 'android' ? '' : ' · App Store'}</span></div>
      <div class="grid2">${inScope().map(ratingBlock).join('')}</div>
      <div class="sub-h">Latest reviews</div>
      <div>${shown.map(reviewItem).join('') || `<p class="empty">${S.plat === 'android' ? 'Google Play written reviews aren\'t connected.' : 'No written reviews in this scope yet.'}</p>`}</div>
      ${rv.length > 3 ? `<button type="button" class="full-btn" data-act="reviews" aria-expanded="${S.reviewsAll}">${S.reviewsAll ? 'Show fewer' : `Show all ${rv.length} reviews`} ${ico('chev')}</button>` : ''}
    </section>`;
  }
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
  function playerCard(p) {
    const f = p.facts || {}, s = p.slug, key = s + p.tag, open = S.open.has(key);
    const total = views[s]?.extras?.stories?.ftue_steps || 0, step = f.ftue?.step || 0, names = stepNames(s);
    const areas = (f.areas || []).filter((a) => a.secs > 0);
    const estimated = (p.estimated_secs || 0) > 0 || areas.some((a) => a.estimated_secs > 0);
    const load = f.load_secs, loadCls = load == null ? 'dim' : load <= 5 ? 'good' : load < 15 ? 'warn' : 'bad';
    const ftue = f.ftue && total > 0 ? `<div class="ftue"><div class="ftue-l"><span>First steps · ${esc(f.ftue.name || names[step] || '')}</span><b class="${step >= total ? 'good' : ''}">${step}/${total}</b></div><div class="ftue-bar" style="grid-template-columns:repeat(${total},1fr)">${Array.from({ length: total }, (_, i) => `<i class="${i < step ? 'on' : ''}" title="${i + 1}. ${esc(names[i + 1] || '')}"></i>`).join('')}</div></div>` : '';
    const areaToks = areas.map((a) => `<span class="tok area">${esc(a.name)} <b>${a.estimated_secs ? '≈' : ''}${esc(dur(a.secs))}</b></span>`).join('');
    const toks = [];
    if (f.quests) toks.push(`<span class="tok" title="Offered ${f.quests.offered} · accepted ${f.quests.accepted} · finished ${f.quests.done} · given up ${f.quests.left}">Quests <b>${int(f.quests.done)}/${int(f.quests.accepted || f.quests.offered)}</b>${f.quests.left ? ` · ${int(f.quests.left)} left` : ''}</span>`);
    if (f.chapters && (f.chapters.finished?.length || f.chapters.begun?.length)) toks.push(`<span class="tok">Chapters ${f.chapters.finished?.length ? `<b>${esc(f.chapters.finished.join(', '))}</b> done` : ''}${f.chapters.begun?.length ? `${f.chapters.finished?.length ? ' · ' : ''}${esc(f.chapters.begun.join(', '))} started` : ''}</span>`);
    if (f.runway) toks.push(`<span class="tok" title="Opened ${f.runway.opened} · rated ${f.runway.rated} · submitted ${f.runway.sent} · entered ${f.runway.entered}">${esc(views[s]?.extras?.community?.label || 'Community')} <b>${f.runway.sent ? 'submitted' : f.runway.rated ? `rated ${int(f.runway.rated)}` : 'opened'}</b></span>`);
    if (f.shop) toks.push(`<span class="tok">Shop <b>${int(f.shop.opens)}</b> open${f.shop.opens === 1 ? '' : 's'} · ${int(f.shop.taps)} tap${f.shop.taps === 1 ? '' : 's'}${f.shop.bought?.length ? ` · bought <b>${esc(f.shop.bought.join(', '))}</b>` : ''}${f.shop.cancels ? ` · ${int(f.shop.cancels)} cancel` : ''}</span>`);
    if (f.gfx) toks.push(`<span class="tok">Graphics <b>L${esc(f.gfx)}</b></span>`);
    for (const o of f.other || []) toks.push(`<span class="tok">${esc(o.name)} <b>×${int(o.n)}</b></span>`);
    const marks = [...(f.marks || []).map((m) => `<span class="mark ${esc(m.tone || 'neutral')}">${ico(m.tone === 'good' ? 'check' : m.tone === 'bad' || m.tone === 'warn' ? 'alert' : 'flag')}${esc(m.label)}</span>`),
      ...(p.flags || []).map((x) => `<span class="mark warn">${ico('alert')}${esc(x)}</span>`)].join('');
    const meta = [nameOf(s), `${PLAT_SHORT[p.platform] || p.platform || '?'}${p.version ? ' ' + p.version : ''}`, p.country ? `${flagOf(p.country)} ${String(p.country).toUpperCase()}` : null, f.screen ? f.screen + ' screen' : null].filter(Boolean).map(esc).join(' · ');
    const events = (p.events || []).map(([name, n]) => `<li><code>${esc(name)}</code><b>×${int(n)}</b></li>`).join('');
    const story = (p.lines || []).map((l) => `<li style="--tc:${colorOf(s)}"><div class="td">${esc(l)}</div></li>`).join('');
    return `<article class="pcard${open ? ' open' : ''}" ${acc(s)} data-player="${esc(key)}" role="button" tabindex="0" aria-expanded="${open}">
      <div class="p-top"><span class="p-tag">#${esc(p.tag)}</span><span class="nr ${p.new ? 'new' : 'ret'}">${p.new ? 'NEW' : 'RET'}</span><span class="p-seen" title="${esc(p.last_seen)}">${esc(ago(p.last_seen))}</span><span class="p-chev">${ico('chev')}</span></div>
      <div class="p-meta">${meta}</div>
      <div class="p-stats">
        <div><div class="k">Played</div><div class="v">${p.played_secs != null ? `${estimated ? '≈' : ''}${esc(dur(p.played_secs))}` : '—'}</div></div>
        <div><div class="k">Load</div><div class="v ${loadCls}">${load == null ? '—' : esc(fmt(load, 'secs'))}</div></div>
        <div><div class="k">Launches</div><div class="v">${int(p.launches)}</div></div>
      </div>
      ${ftue}
      ${areaToks ? `<div class="p-row">${areaToks}</div>` : ''}
      ${toks.length ? `<div class="p-row">${toks.join('')}</div>` : ''}
      ${marks ? `<div class="p-row">${marks}</div>` : ''}
      <div class="p-more"><div>
        <div class="tl-head">${esc(p.head || '')}${p.first_seen ? ` · first seen ${esc(ago(p.first_seen))}` : ''}</div>
        ${story ? `<ol class="tl" aria-label="Story">${story}</ol>` : ''}
        <div class="sub-h" style="margin:10px 0 4px">Every PostHog event it triggered · event × count</div>
        <ul class="evts">${events || '<li class="dim">No events recorded</li>'}</ul>
      </div></div>
    </article>`;
  }
  function playersCard() {
    const ps = allPlayers(), list = ps.filter(PF[S.pf]), cap = 12, shown = S.playersAll ? list : list.slice(0, cap);
    const since = liveScope().map((s) => views[s].extras.stories).filter(Boolean)[0];
    const chips = [['all', 'All'], ['new', 'New'], ['returning', 'Returning'], ['bought', 'Bought'], ['issues', 'Issues']]
      .map(([k, l]) => `<button type="button" class="chip sm" data-pf="${k}" aria-pressed="${S.pf === k}">${l}<span class="n">${ps.filter(PF[k]).length}</span></button>`).join('');
    return `<section class="card" aria-label="Individual players">
      <div class="card-h"><h2>Individual players</h2><span class="hint">Last 24h${since ? ` · since ${esc(ago(since.since))}` : ''} · tap a player for their story</span></div>
      <div class="chips" style="margin-bottom:12px">${chips}</div>
      <div>${shown.map(playerCard).join('') || `<p class="empty">${ps.length ? 'No players match this filter.' : 'No player stories in the last day for this scope.'}</p>`}</div>
      ${list.length > cap ? `<button type="button" class="full-btn" data-act="players-all" aria-expanded="${S.playersAll}">${S.playersAll ? 'Show fewer' : `Show all ${list.length} players`} ${ico('chev')}</button>` : ''}
    </section>`;
  }

  // ======================================================== BIG PICTURE
  const jumpNav = (items) => `<nav class="jump" aria-label="Sections">${items.map(([id, l]) => `<button type="button" class="chip" data-jump="${id}">${l}</button>`).join('')}</nav>`;
  function viewBig() {
    if (!liveScope().length) return '<p class="empty">The big picture starts when a game is live.</p>';
    return jumpNav([['bp-bench', 'Benchmarks'], ['bp-ret', 'Retention'], ['bp-rev', 'Revenue'], ['bp-ftue', 'First-time funnel'], ['bp-aso', 'Discovery'], ['bp-comm', 'Community']])
      + benchSection() + retentionSection() + revenueSection() + ftueSection() + asoSection() + communitySection();
  }
  function benchSection() {
    const scope = inScope(), src = S.bench === S.days ? views : benchViews;
    const waiting = S.bench !== S.days && !scope.every((s) => src[s]);
    if (waiting) loadBench();
    const order = [], groups = [];
    for (const s of scope) for (const g of src[s]?.extras?.benchmarks?.groups || []) if (!groups.includes(g)) groups.push(g);
    for (const s of scope) for (const r of rowsOf(s, src)) if (!order.includes(r.id)) order.push(r.id);
    const segB = `<div class="seg range" role="group" aria-label="Benchmark range">${[7, 30].map((d) => `<button type="button" data-bench-range="${d}" aria-pressed="${S.bench === d}">${d}D</button>`).join('')}</div>`;
    const genre = [...new Set(scope.map((s) => (src[s] || views[s])?.extras?.benchmarks?.genre).filter(Boolean))].join(' · ') || 'games';
    let body = '';
    if (waiting) body = '<p class="empty">Loading the other range…</p>';
    else if (!order.length) body = `<p class="empty">${scope.some((s) => isLive(src[s])) ? 'No benchmarks for this view yet.' : 'Benchmarks start when a game is live.'}</p>`;
    else body = groups.map((g) => {
      const ids = order.filter((id) => itemsFor(id, src)[0]?.row.group === g);
      return ids.length ? `<div class="bench-group"><h3>${esc(g)}</h3><div class="thermo-list">${ids.map((id) => thermoRow(id, true, src)).join('')}</div></div>` : '';
    }).join('');
    const M = verdictModel();
    return `<section class="card" id="bp-bench" aria-label="All benchmarks">
      <div class="card-h"><h2>All benchmarks</h2><span class="hint">${esc(genre)} · ${esc(PLAT[S.plat])} · last ${S.bench} days</span><span class="right">${segB}</span></div>
      <p class="muted" style="font-size:13px;margin:-4px 0 6px">${esc(M.headline)} Tap any measure for how it's calculated and where "typical" comes from.</p>
      <div class="pills" style="margin:0 0 10px"><span class="pill bad">Behind</span><span class="pill warn">About typical</span><span class="pill good">Ahead</span><span class="pill">Grey marker · too early to grade</span>${multi() ? scope.map((s) => `<span class="pill game" ${acc(s)}>${abbrOf(s)} marker</span>`).join('') : ''}</div>
      ${body}
    </section>`;
  }
  function retentionSection() {
    const scope = liveScope();
    const typical = (id) => scope.map((s) => rowOf(s, id)?.average).find(isNum);
    const tiles = scope.map((s) => {
      const R = views[s].extras.retention, pts = R?.points || [];
      const t = (lbl, p, typ) => tile(lbl, p?.rate == null ? '—' : pct(p.rate), p?.n ? `${int(p.back)} of ${int(p.n)}${isNum(typ) ? ` · typical ${pct(typ)}` : ''}` : 'Not enough players yet', p?.rate == null ? 'dim' : isNum(typ) ? (p.rate >= typ ? 'good' : 'warn') : '');
      const fw = R?.firstWeek;
      return `<div class="panel" ${acc(s)}><div class="gname-h"><span class="gdot"></span>${esc(nameOf(s))}<span class="dim" style="font-weight:400;font-size:11.5px;margin-left:auto">${R?.partial ? 'Partial · ' : ''}${R?.from ? `returns ${esc(day(R.from))}–${esc(day(R.through || R.to))}` : ''}</span></div><div class="tiles t4">
        ${t('Day 1', pts[0], typical('d1'))}${t('Day 7', pts[6], typical('d7'))}${t('Day 30', pts[29], typical('d30'))}${t('Came back once', fw ? { rate: fw.rate, back: fw.back, n: fw.n } : null)}
      </div><p class="dim" style="font-size:11.5px;margin-top:6px">Came back once: at least once in days 1–7.</p></div>`;
    }).join('');
    // The return curve.
    const series = [], DASH = { ios: null, android: '6 4' }, WEEK_DASH = [null, '6 4', '2 4', '10 4 2 4'];
    let ci = 0;
    for (const s of scope) {
      const R = views[s].charts.retention;
      if (!R?.lines) continue;
      const lines = S.ret === 'all' ? R.lines.total : S.ret === 'version' ? R.lines.version : (R.lines.week || []).slice(0, scope.length > 1 ? 4 : 6);
      (lines || []).forEach((l, i) => series.push({
        name: `${scope.length > 1 ? abbrOf(s) + ' ' : ''}${l.label}`, line: l, width: 2.2, area: S.ret === 'all' && i === 0,
        color: S.ret === 'all' ? colorOf(s) : scope.length > 1 ? colorOf(s) : PALETTE[ci++ % PALETTE.length],
        dash: S.ret === 'week' ? (scope.length > 1 ? WEEK_DASH[i % 4] : null) : DASH[l.platform] || null,
      }));
    }
    let curve;
    if (!series.length) curve = emptyBox(scope.map((s) => views[s].charts.retention?.empty).find(Boolean), 'No retention cohorts yet');
    else {
      const lastDay = clamp(Math.max(7, ...series.flatMap((x) => (x.line.points || []).filter((p) => p.n > 0 && p.day > 0).map((p) => p.day))), 1, 30);
      const labels = Array.from({ length: lastDay }, (_, i) => i + 1);
      for (const x of series) { const m = new Map((x.line.points || []).map((p) => [p.day, p])); x.values = labels.map((d) => { const p = m.get(d); return p && p.n > 0 && isNum(p.rate) ? p.rate : null; }); }
      curve = chartBox('ret', {
        labels, series, height: 220, defaultIdx: 0, aria: 'Retention by day since first launch',
        yFmt: (v) => `${Math.round(v * 100)}%`, xTick: (i) => 'D' + labels[i],
        readout: (i) => `<div class="ro-d">Day ${labels[i]} after first launch</div>` + series.slice(0, 8).map((x) => `<span class="ro-i"><i style="background:${x.color}"></i>${esc(x.name)} <b>${pct(x.values[i])}</b> <span class="dim">${int(x.line.n)}</span></span>`).join('') + (series.length > 8 ? ' <span class="dim">…</span>' : ''),
      });
    }
    // First-week days played.
    const fw = scope.filter((s) => views[s].extras.retention?.firstWeek?.n > 0);
    let fwBox = '<p class="empty">No full first weeks yet.</p>';
    if (fw.length) {
      const labels = [0, 1, 2, 3, 4, 5, 6, 7];
      const share = (s, i) => { const W = views[s].extras.retention.firstWeek; return W.n ? (W.histogram[i] || 0) / W.n : null; };
      const fs = fw.map((s) => ({ name: nameOf(s), slug: s, color: colorOf(s), values: labels.map((i) => share(s, i)) }));
      fwBox = chartBox('fw', {
        type: 'bar', labels, series: fs, height: 170, defaultIdx: 1, aria: 'First-week days played',
        yFmt: (v) => `${Math.round(v * 100)}%`, xTick: (i) => `${labels[i]}d`,
        readout: (i) => `<div class="ro-d">Came back on ${plural(labels[i], 'day')} of their first 7</div>` + fs.map((x) => `<span class="ro-i"><i style="background:${x.color}"></i>${esc(x.name)} <b>${pct(x.values[i])}</b> <span class="dim">${plural(views[x.slug].extras.retention.firstWeek.histogram[i] || 0, 'player')}</span></span>`).join(''),
      });
    }
    const typLine = ['d1', 'd7', 'd30'].map((id) => (isNum(typical(id)) ? `${id.toUpperCase()} ${pct(typical(id))}` : null)).filter(Boolean).join(' · ');
    return `<section class="card" id="bp-ret" aria-label="Retention">
      <div class="card-h"><h2>Exact-day retention</h2><span class="hint">${typLine ? 'Typical: ' + esc(typLine) : 'Share back on exactly that day · PostHog cohorts'}</span></div>
      <div class="grid2">${tiles}</div>
      <div class="chart-ctrl" style="margin-top:14px"><div class="sub-h" style="margin:0">Return curve</div>${seg('ret', [['all', 'All'], ['version', 'By version'], ['week', 'By start week']], S.ret, 'wide')}</div>
      ${curve}
      ${series.length ? `<p class="chart-note">${series.map((x) => `<span class="lk" style="--c:${x.color}"><i class="${x.dash ? 'dash' : ''}"></i>${esc(x.name)} <span class="dim">${int(x.line.n)}</span></span>`).join('')}</p>` : ''}
      <div class="sub-h">First-week days played</div>
      ${fwBox}
    </section>`;
  }
  function revenueSection() {
    const scope = liveScope();
    const dates = [...new Set(scope.flatMap((s) => views[s].charts.revenue?.dates || []))].sort();
    const groups = scope.filter((s) => views[s].charts.revenue?.dates).map((s) => { const R = views[s].charts.revenue, m = new Map(R.dates.map((d, i) => [d, i])); return { slug: s, values: dates.map((d) => (m.has(d) ? R.revenue?.[m.get(d)] ?? null : null)), tx: dates.map((d) => (m.has(d) ? R.transactions?.[m.get(d)] ?? null : null)) }; });
    const totRev = sum(groups.flatMap((g) => g.values)), totTx = sum(groups.flatMap((g) => g.tx));
    let chart = emptyBox(scope.map((s) => views[s].charts.revenue?.empty).find(Boolean), 'No revenue in this range');
    if (dates.length) {
      const txAll = dates.map((_, i) => { const xs = groups.map((g) => g.tx[i]).filter(isNum); return xs.length ? sum(xs) : null; });
      const series = [...groups.map((g) => ({ name: nameOf(g.slug), color: scope.length > 1 ? colorOf(g.slug) : colorOf(S.game), values: g.values })), { name: 'Purchases', color: C.orchid, values: txAll, kind: 'dot', axis: 'right' }];
      chart = chartBox('rev', {
        type: 'bar', labels: dates, series, height: 200, aria: `Revenue by day, last ${S.days} days`, rFmt: tickNum,
        yFmt: (v) => '$' + tickNum(v), xTick: (i) => day(dates[i]),
        readout: (i) => `<div class="ro-d">${esc(longDay.format(new Date(dates[i] + 'T00:00:00Z')))}</div>` + groups.map((g) => `<span class="ro-i"><i style="background:${scope.length > 1 ? colorOf(g.slug) : C.teal}"></i>${scope.length > 1 ? abbrOf(g.slug) + ' ' : ''}<b>${usd(g.values[i])}</b> <span class="dim">${isNum(g.tx[i]) ? plural(g.tx[i], 'purchase') : ''}</span></span>`).join(''),
      }) + `<p class="chart-note"><span class="lk" style="--c:${C.orchid}"><i class="dot"></i>Dots: purchases per day, on their own scale (right).</span></p>`;
    }
    const items = scope.flatMap((s) => (views[s].charts.products?.items || []).map((p) => ({ ...p, slug: s }))).sort((a, b) => b.revenue - a.revenue);
    const pmax = Math.max(1, ...items.map((p) => p.revenue));
    const skus = items.length ? hbars(items.slice(0, 10).map((p) => ({ label: `<span class="gdot sm" ${acc(p.slug)}></span>${esc(p.id)}`, value: `<b>${usd(p.revenue)}</b> · ${int(p.transactions)} sold`, n: p.revenue, color: colorOf(p.slug) })), pmax)
      : emptyBox(scope.map((s) => views[s].charts.products?.empty).find(Boolean), 'No sales in this range');
    const conv = scope.map((s) => {
      const c = views[s].extras.conversion;
      if (!c) return '';
      return `<div class="pills" style="margin-top:6px">${gamePill(s)}
        ${c.lifetime ? `<span class="pill good">${pct(c.lifetime.rate)} bought, all time · ${int(c.lifetime.paying)}/${int(c.lifetime.size)}</span>` : ''}
        ${c.first7 ? `<span class="pill sky">${pct(c.first7.rate)} within 7 days · ${int(c.first7.paying)}/${int(c.first7.size)}</span>` : ''}
        ${c.payers != null ? `<span class="pill">${int(c.payers)} paying in ${views[s].days}d</span>` : ''}${c.complete === false ? '<span class="pill warn">Incomplete</span>' : ''}</div>`;
    }).join('');
    const proj = scope.map((s) => {
      const P = views[s].extras.projected;
      if (!P) return `<p class="dim" style="font-size:12px;margin-top:8px">${esc(nameOf(s))}: needs 7 completed days for a run-rate.</p>`;
      return `<div style="margin-top:8px"><div class="gname-h" ${acc(s)} style="margin-bottom:6px"><span class="gdot"></span>${esc(nameOf(s))}</div><div class="tiles">${P.tiles.map((t) => tile(esc(t.label), esc(fmt(t.value, t.format)), esc(t.sub || ''), t.format === 'usd' ? 'gold' : '')).join('')}</div>
        <p class="dim" style="font-size:11.5px;margin-top:6px">${[P.dl_basis, P.rev_basis].filter(Boolean).map(esc).join('<br>')}</p></div>`;
    }).join('');
    return `<section class="card" id="bp-rev" aria-label="Revenue">
      <div class="card-h"><h2>Revenue, products and projections</h2></div>
      <div class="tiles" style="margin-bottom:12px">${tile(`Revenue · ${S.days}d`, usd(totRev), 'before the store cut')}${tile(`Purchases · ${S.days}d`, int(totTx), totTx ? usd(totRev / totTx) + ' average' : '—')}</div>
      ${chart}
      <div class="sub-h">Revenue by product</div>${skus}
      ${conv ? `<div class="sub-h">Buyer conversion</div>${conv}` : ''}
      <div class="panel proj" style="margin-top:22px"><span class="proj-badge">PROJECTED</span>
        <div class="sub-h" style="margin-top:4px">30-day run-rate at the current pace</div>${proj}
        <p class="dim" style="font-size:11.5px;margin-top:8px">A straight-line run-rate from recent pace, not a forecast.</p>
      </div>
    </section>`;
  }
  function ftueSection() {
    const body = liveScope().map((s) => {
      const F = views[s].charts.ftue, D = views[s].extras.diagnostics?.funnel;
      const steps = F?.steps?.length ? F.steps.map((st, i) => {
        const prev = i ? F.steps[i - 1].share : null, drop = isNum(prev) && isNum(st.share) ? prev - st.share : 0;
        return `<div class="step"><span class="lbl" title="${esc(st.key)}">${i + 1}. ${esc(st.label)}</span><span class="bar"><i style="width:${((st.share || 0) * 100).toFixed(1)}%"></i><em>${int(st.users)}</em></span><span class="n">${pct(st.share)}${drop > 0.1 ? ` <small class="bad">−${Math.round(drop * 100)}</small>` : ''}</span></div>`;
      }).join('') : emptyBox(F?.empty);
      let dev = '';
      if (D && !D.empty) {
        const k = Math.max(1, ...D.classes.map((c) => c.steps.length));
        const head = `<div class="heat dim" style="grid-template-columns:84px repeat(${k},minmax(0,1fr)) 44px"><span>Device</span>${Array.from({ length: k }, (_, i) => `<span style="text-align:center" title="${esc(D.labels[i] || '')}">${i + 1}</span>`).join('')}<span class="r">End</span></div>`;
        const rows = D.classes.map((c) => `<div class="heat" style="grid-template-columns:84px repeat(${k},minmax(0,1fr)) 44px"><span class="muted">${esc(c.label)} <span class="dim">${int(c.n)}</span></span>${c.steps.map((st) => `<i style="opacity:${(0.12 + (st.share || 0) * 0.88).toFixed(2)}" title="${esc(st.label)}: ${pct(st.share)}"></i>`).join('')}<span class="r">${pct(c.steps.at(-1)?.share)}</span></div>`).join('');
        const vers = (D.versions || []).map((x) => `<span class="pill">${esc(PLAT_SHORT[x.platform] || x.platform)} ${esc(x.version)} · ${int(x.n)} · ${pct(x.shares.at(-1))} reach ${esc(D.labels.at(-1))}</span>`).join('');
        const help = D.stuck?.areas?.length ? D.stuck.areas.map((a) => `<span class="pill warn">${esc(a.area)} · ${int(a.n)}</span>`).join('') : '<span class="dim" style="font-size:12px">Nobody asked for help.</span>';
        dev = `<div class="sub-h">First ${Math.round(D.first_secs / 60)} minutes by device <span class="dim" style="font-weight:400">· ${esc(D.labels.join(' → '))}</span></div>${head}${rows}
          ${vers ? `<div class="pills" style="margin-top:8px">${vers}</div>` : ''}
          <div class="sub-h">Asked for help${D.stuck ? ` <span class="dim" style="font-weight:400">· ${plural(D.stuck.players, 'player')}</span>` : ''}</div><div class="pills">${help}</div>`;
      } else if (D?.empty) dev = `<div class="sub-h">First minutes by device</div>${emptyBox(D.empty)}`;
      return `<div class="panel" id="bp-ftue-${s}" ${acc(s)}><div class="gname-h"><span class="gdot"></span>${esc(nameOf(s))}<span class="dim" style="font-weight:400;font-size:11.5px;margin-left:auto">${esc(F?.source || '')}</span></div><div class="funnel">${steps}</div>${dev}</div>`;
    }).join('');
    return `<section class="card" id="bp-ftue" aria-label="First-time funnel"><div class="card-h"><h2>First-time funnel</h2><span class="hint">New players, last ${S.days} days · share reaching each step</span></div><div class="grid2">${body}</div></section>`;
  }
  function convTable(rows, label) {
    if (!rows?.length) return '';
    return `<table class="tbl"><thead><tr><th style="width:34%">${label}</th><th class="num">Visitors</th><th class="num">Installs</th><th class="num">Rate</th></tr></thead><tbody>${rows.map((r) => `<tr><td title="${esc(r.name)}">${esc(r.name)}</td><td class="num">${int(r.visitors)}</td><td class="num">${int(r.installs)}</td><td class="num">${pct(r.rate)}</td></tr>`).join('')}</tbody></table>`;
  }
  function asoSection() {
    const body = liveScope().map((s) => {
      const K = views[s].charts.ranks, P = views[s].extras.play, St = views[s].extras.store;
      const kws = K?.series?.length ? K.series.slice().sort((a, b) => (a.now ?? 999) - (b.now ?? 999)).slice(0, 10).map((k) => {
        const mv = k.move == null ? `<span class="mv flat">${k.now == null ? '' : 'new'}</span>` : k.move > 0 ? `<span class="mv up">▲${k.move}</span>` : k.move < 0 ? `<span class="mv down">▼${-k.move}</span>` : '<span class="mv flat">—</span>';
        return `<div class="kw"><span class="rk">${k.now == null ? '—' : k.now > 100 ? '100+' : '#' + k.now}</span><span class="term" title="Best #${esc(k.best ?? '—')} · worst #${esc(k.worst ?? '—')}">${esc(k.term)} <span class="dim" style="font-size:11px">best #${esc(k.best ?? '—')}</span></span>${mv}</div>`;
      }).join('') : emptyBox(K?.empty);
      let store = '';
      if (St?.steps?.length) {
        const open = St.steps.find((x) => x.key === 'Open')?.count || Math.max(1, ...St.steps.map((x) => x.count));
        store = `<div class="sub-h">In-game store funnel · ${views[s].days}d</div>${hbars(St.steps.map((x) => ({ label: esc(x.label), value: `<b>${int(x.count)}</b>`, n: x.count, color: /Error|NotReady|Cancel/.test(x.key) ? C.amber : colorOf(s) })), open)}
          ${(St.errors?.length || St.not_ready?.length) ? `<div class="pills" style="margin-top:8px">${(St.errors || []).map((x) => `<span class="pill bad">Error · ${esc(x.key)} · ${int(x.value)}</span>`).join('')}${(St.not_ready || []).map((x) => `<span class="pill warn">Not ready · ${esc(x.key)} · ${int(x.value)}</span>`).join('')}</div>` : ''}`;
      }
      return `<div class="panel" ${acc(s)}><div class="gname-h"><span class="gdot"></span>${esc(nameOf(s))}${K?.store ? ` <span class="pill">${esc(K.store)} ${esc(K.storefront || '')}</span>` : ''}<span class="dim" style="font-weight:400;font-size:11.5px;margin-left:auto">${K?.checked_at ? 'checked ' + esc(ago(K.checked_at)) : ''}</span></div>
        <div class="sub-h" style="margin-top:0">Top 10 search keywords · rank now, move since last check</div>${kws}
        ${P?.terms?.length ? `<div class="sub-h">Google Play search terms</div>${convTable(P.terms, 'Term')}` : ''}
        ${P?.campaigns?.length ? `<div class="sub-h">Google Play campaigns</div>${convTable(P.campaigns, 'Campaign')}` : ''}
        ${store}</div>`;
    }).join('');
    return `<section class="card" id="bp-aso" aria-label="Discovery and ASO"><div class="card-h"><h2>Discovery and ASO</h2><span class="hint">Search rank #1–100 · ▲ climbing</span></div><div class="grid2">${body}</div></section>`;
  }
  function communitySection() {
    const body = liveScope().map((s) => {
      const v = views[s], X = v.extras;
      const cm = X.community ? `<div class="tiles" style="grid-template-columns:repeat(3,minmax(0,1fr))">${X.community.tiles.map((t) => tile(esc(t.label), esc(fmt(t.value, t.format)))).join('')}</div>` : '<p class="empty">No community numbers for this view.</p>';
      const se = X.sessions ? tile('Sessions', int(X.sessions.sessions), `avg ${esc(fmt(X.sessions.avg_secs, 'mins'))} · median ${esc(fmt(X.sessions.median_secs, 'mins'))}`) : '';
      const un = X.unique != null ? tile('Unique players', int(X.unique), `${v.days}d · PostHog`) : '';
      const U = X.uniqueCoverage;
      const who = U ? `<details class="how"><summary>${ico('chev')} Who counts</summary><div class="body"><p>${int(U.observed)} seen ${esc(day(U.from))}–${esc(day(U.to))}; ${int(U.excluded)} left out${U.reasons ? ' (' + Object.entries(U.reasons).map(([k, n]) => `${esc(k)} ${int(n)}`).join(', ') + ')' : ''}. ${U.without_start ? `${int(U.without_start)} without a first start. ` : ''}${U.pending ? `${int(U.pending)} pending. ` : ''}${U.verified ? 'Verified.' : 'Not verified yet.'}${U.versions?.length ? ' Versions: ' + U.versions.map(esc).join(', ') + '.' : ''}</p><p class="dim">As of ${esc(ago(U.as_of))} · ${esc(U.zone)}</p></div></details>` : '';
      const more = (X.more || []).map((t) => tile(`<span title="${esc(t.source)}">${esc(t.label)}</span>`, esc(fmt(t.value, t.format)), esc(t.source))).join('');
      const G = X.gfx;
      const gfx = G ? `<div class="sub-h">Graphics level <span class="dim" style="font-weight:400">· ${esc(G.unit)}</span></div>${hbars(G.levels.map((l) => ({ label: `Level ${esc(l.level)}`, value: `<b>${pct(l.share)}</b> · ${int(l.players)}`, n: l.share, color: l.level === '1' ? C.coral : l.level === '2' ? C.amber : C.em })), 1)}` : '';
      return `<div class="panel" ${acc(s)}><div class="gname-h"><span class="gdot"></span>${esc(X.community?.label || nameOf(s))} <span class="dim" style="font-weight:400">· ${esc(nameOf(s))}</span></div>
        ${cm}${se || un ? `<div class="tiles" style="margin-top:8px">${se}${un}</div>` : ''}${who}
        ${more ? `<div class="sub-h">More numbers · ${v.days}d</div><div class="tiles">${more}</div>` : ''}${gfx}</div>`;
    }).join('');
    return `<section class="card" id="bp-comm" aria-label="Community and more"><div class="card-h"><h2>Community and more numbers</h2><span class="hint">Game database · PostHog · stores</span></div><div class="grid2">${body}</div></section>`;
  }

  // ======================================================== DIAGNOSTICS
  const STATUS_WORD = { not_live: 'Not live: regressions are checked once a platform is live.', unavailable: 'The diagnostics snapshot couldn\'t be read this time: regressions weren\'t checked.', no_snapshot: 'No diagnostics snapshot yet: regressions haven\'t been checked.' };
  function viewDiag() {
    const win = inScope().map((s) => views[s]?.extras?.diagnostics?.window_days).find(isNum);
    const hint = win ? `Last ${win} days` : 'Diagnostics snapshot';
    return jumpNav([['dg-alerts', 'Alerts'], ['dg-load', 'Load time'], ['dg-gfx', 'Graphics'], ['dg-checkout', 'Checkout'], ['dg-sync', 'Sync health']])
      + alertsSection() + diagSection('load', 'Load time', hint, loadPanel) + diagSection('gfx', 'Graphics health', hint, gfxPanel) + diagSection('checkout', 'Checkout and store friction', hint, checkoutPanel) + syncSection();
  }
  function alertsSection() {
    const alerts = scopeAlerts();
    const unit = (a, v) => (a.unit === 'secs' ? fmt(v, 'secs') : a.unit === 'pct' || a.unit === 'pp' ? pct(v) : int(v));
    const cards = alerts.map((a) => {
      const sev = a.severity === 'critical' ? C.coral : C.amber, panel = ALERT_PANEL[a.focus] || 'load';
      return `<article class="panel alert-card" style="--sev:${sev}">
        <div class="a-top"><span class="pill ${a.severity === 'critical' ? 'bad' : 'warn'}">${ico('alert')}${esc(a.severity)}${a.held ? ' · held' : ''}</span>${gamePill(a.slug)}<span class="pill">${esc(PLAT[a.platform] || a.platform || 'All platforms')}</span>${a.versions ? `<span class="pill">${esc(a.versions.new)} vs ${esc(a.versions.old)}</span>` : ''}</div>
        <h3>${esc(a.title || a.label || a.rule)}</h3>${a.label && a.title ? `<p class="dim" style="font-size:12px">${esc(a.label)}</p>` : ''}${a.body ? `<p>${esc(a.body)}</p>` : ''}
        <div class="delta">${isNum(a.base) ? `<span class="from">${esc(unit(a, a.base))}</span>` : ''}<span class="to">${esc(unit(a, a.value))}</span>${isNum(a.n) ? `<span class="d">n&nbsp;${int(a.n)}</span>` : ''}</div>
        <button type="button" class="link-btn" data-panel="${panel}" data-slug="${a.slug}">Open ${esc(PANEL_WORD[panel])} details ${ico('right')}</button>
      </article>`;
    }).join('');
    const status = inScope().map((s) => (STATUS_WORD[views[s]?.alerts_status] ? `<p class="dim" style="font-size:12px;margin-top:8px">${esc(nameOf(s))}: ${esc(STATUS_WORD[views[s].alerts_status])}</p>` : '')).join('');
    return `<section class="card" id="dg-alerts" aria-label="Regression alerts"><div class="card-h"><h2>Regressions and alerts</h2><span class="right pill ${alerts.length ? 'bad' : 'good'}">${alerts.length} open</span></div>
      ${cards ? `<div class="alerts">${cards}</div>` : `<p class="empty good">${ico('check')} No open regressions in this scope.</p>`}${status}</section>`;
  }
  function diagSection(key, title, hint, fn) {
    const panels = inScope().map((s) => {
      const v = views[s], dg = v?.extras?.diagnostics;
      const when = dg?.to ? `<span class="dim" style="font-weight:400;font-size:11.5px;margin-left:auto">${esc(day(dg.from || dg.to))}–${esc(day(dg.to))}${dg.as_of ? ' · ' + esc(ago(dg.as_of)) : ''}</span>` : '';
      const inner = dg ? fn(dg, s) : `<p class="empty">${esc(v ? `${v.state_label} · No diagnostics snapshot` : errors[s] || 'Not loaded')}</p>`;
      return `<div class="panel" id="dg-${key}-${s}" ${acc(s)}><div class="gname-h"><span class="gdot"></span>${esc(nameOf(s))}${when}</div>${inner}</div>`;
    }).join('');
    return `<section class="card" id="dg-${key}" aria-label="${esc(title)}"><div class="card-h"><h2>${esc(title)}</h2><span class="hint">${esc(hint)}</span></div><div class="grid2">${panels}</div></section>`;
  }
  const loadTone = (s) => (!isNum(s) ? 'dim' : s <= 5 ? 'good' : s < 15 ? 'warn' : 'bad');
  const loadColor = (s) => (!isNum(s) ? C.dim : s <= 5 ? C.em : s < 15 ? C.amber : C.coral);
  function loadPanel(dg) {
    const L = dg.load;
    if (L.empty) return emptyBox(L.empty);
    const q = (lbl, x) => (!x ? tile(lbl, '—', 'No timed launches', 'dim')
      : tile(`${lbl} · p50`, fmt(x.p50, 'secs'), `p75 ${fmt(x.p75, 'secs')} · p90 <b class="${loadTone(x.p90)}">${fmt(x.p90, 'secs')}</b> · n&nbsp;${int(x.n)}${delta(x.delta, 'p90')}`, loadTone(x.p50)));
    const D = L.startup_deaths || {}, smax = Math.max(1, ...L.slowest.map((x) => x.p50 || 0));
    const slow = L.slowest.length ? hbars(L.slowest.map((x) => ({ label: `${esc(device(x.device, x.form))} <span class="dim">${esc(PLAT_SHORT[x.platform] || '')} · n${int(x.n)}</span>`, value: `<b class="${loadTone(x.p50)}">${fmt(x.p50, 'secs')}</b>`, n: x.p50, color: loadColor(x.p50) })), smax) : '<p class="empty">No device has enough launches yet.</p>';
    return `<div class="tiles">${q('First launch', L.first)}${q('Repeat launch', L.repeat)}
      ${tile('Quit while loading', int(D.n), `${pct(D.rate)} of ${int(D.launches)} launches${delta(D.delta)}`, D.n ? 'warn' : '')}
      ${tile('Stopped · did not start', `${int(L.stopped?.n)} · ${int(L.no_start?.n)}`, `${plural(L.stopped?.players || 0, 'player')} · ${plural(L.no_start?.players || 0, 'player')}`, L.no_start?.n ? 'bad' : L.stopped?.n ? 'warn' : '')}</div>
      <div class="sub-h">Slowest devices · p50</div>${slow}
      ${L.versions?.length ? `<div class="pills" style="margin-top:8px">${L.versions.map((x) => `<span class="pill">${esc(x.version)} · first p90 ${fmt(x.first?.p90, 'secs')} · repeat p90 ${fmt(x.repeat?.p90, 'secs')}</span>`).join('')}</div>` : ''}
      <p class="dim" style="font-size:11.5px;margin-top:8px">${esc(plural(L.launches, 'launch', 'launches'))}${L.outliers ? ` · ${esc(plural(L.outliers, 'outlier'))} left out` : ''}${L.both_platforms ? ' · quits, stops and no-starts count both platforms' : ''}</p>`;
  }
  function gfxPanel(dg) {
    const G = dg.gfx;
    if (G.empty) return emptyBox(G.empty);
    const lite = G.lite.length ? G.lite.map((l) => `<span class="pill warn">Lite ${esc(l.level)} · ${plural(l.players, 'player')}${l.after_loss ? ` · ${int(l.after_loss)} after a loss` : ''}${isNum(l.sticky) ? ` · ${pct(l.sticky)} sticky` : ''}</span>`).join('') : `<span class="pill good">${ico('check')}None</span>`;
    const flags = G.flagships_low.length ? G.flagships_low.map((f) => `<span class="pill bad">${ico('alert')}${esc(device(f.device))} · ${int(f.at_level_1)} at L1${f.lite_2 ? ` · ${int(f.lite_2)} by Lite 2` : ''}</span>`).join('') : `<span class="pill good">${ico('check')}None</span>`;
    const rows = G.levels.map((x) => `<tr><td title="${esc(device(x.device, x.form))}">${esc(device(x.device, x.form))}${x.flagship ? ' <span class="pill" style="padding:0 5px">flagship</span>' : ''}</td><td class="num ${parseInt(x.most, 10) <= 1 ? 'hot' : ''}">L${esc(x.most ?? '—')}</td><td class="num">${int(x.players)}</td><td class="num ${x.lite ? 'hot' : ''}">${x.lite ? int(x.lite) : '—'}</td></tr>`).join('');
    return `<div class="tiles">
      ${tile('Front loss rate', pct(G.loss_rate), `${int(G.front)} of ${int(G.launches)} launches${delta(G.delta_loss)}`, G.front ? 'warn' : '')}
      ${tile('Background losses', int(G.lost?.background?.n), `${plural(G.lost?.background?.players || 0, 'player')} · app sent away`)}
      ${tile('Quit in play', int(G.midplay_deaths?.n), plural(G.midplay_deaths?.players || 0, 'player'), G.midplay_deaths?.n ? 'warn' : '')}
      ${tile('Lite fallback', int(sum(G.lite.map((l) => l.players))), 'players on reduced graphics')}</div>
      <div class="sub-h">Lite 1 / Lite 2 and sticky</div><div class="pills">${lite}</div>
      <div class="sub-h">Flagships at level 1</div><div class="pills">${flags}</div>
      <div class="sub-h">By device · most common level</div>
      ${rows ? `<table class="tbl"><thead><tr><th style="width:42%">Device</th><th class="num">Lvl</th><th class="num">Players</th><th class="num">Lite</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="empty">No devices reported.</p>'}
      ${G.both_platforms ? '<p class="dim" style="font-size:11.5px;margin-top:8px">Losses, Lite and quits count both platforms.</p>' : ''}`;
  }
  function checkoutPanel(dg, s) {
    const K = dg.store;
    if (K.empty) return emptyBox(K.empty);
    const bp = new Map();
    for (const r of K.error_rows) { const o = bp.get(r.sku) || bp.set(r.sku, { sku: r.sku, n: 0, players: 0 }).get(r.sku); o.n += r.n; o.players += r.players; }
    const prod = [...bp.values()].sort((a, b) => b.n - a.n), pm = Math.max(1, ...prod.map((x) => x.n));
    const rmax = Math.max(1, ...K.reasons.map((r) => r.n));
    const er = K.error_rate;
    let short = '';
    const sh = K.shortage;
    if (sh) {
      const smax = Math.max(1, sh.n);
      short = `<div class="sub-h"><span class="mono">${esc(sh.event || 'Currency:Short')}</span> · opened the shop without enough</div>
        ${hbars([
          { label: 'Times short', value: `<b>${int(sh.n)}</b>`, n: sh.n, color: C.amber },
          { label: 'Players short', value: `<b>${int(sh.players)}</b>`, n: sh.players, color: C.amber },
          { label: 'Then tapped a product', value: `<b>${int(sh.then_tapped)}</b>`, n: sh.then_tapped, color: C.sky },
          { label: 'Then bought', value: `<b>${int(sh.then_bought)}</b> · ${sh.players ? pct(sh.then_bought / sh.players) : '—'}`, n: sh.then_bought, color: C.em },
        ], smax)}
        <div class="pills" style="margin-top:8px">${isNum(sh.short_p50) ? `<span class="pill">Short by ${int(sh.short_p50)} (median)</span>` : ''}${sh.left_unbought?.n ? `<span class="pill warn">Left unbought · ${int(sh.left_unbought.n)}</span>` : ''}${(sh.from || []).map((x) => `<span class="pill">From ${esc(x.key)} · ${int(x.n)}</span>`).join('')}</div>`;
    }
    return `<div class="tiles">
      ${tile('Error rate', pct(er), delta(K.delta_error) || 'of purchase attempts', er > 0.1 ? 'bad' : er > 0 ? 'warn' : 'good')}
      ${tile('Errors · attempts · bought', `${int(K.errors)} · ${int(K.attempts)} · ${int(K.bought)}`, K.not_ready_n ? `${int(K.not_ready_n)} store not ready` : 'store was ready')}</div>
      <div class="sub-h">Failure reasons</div>
      ${K.reasons.length ? hbars(K.reasons.map((r) => ({ label: `${r.kind === 'error' ? 'Error' : 'Not ready'} · ${esc(r.code)}`, value: `<b>${int(r.n)}</b>`, n: r.n, color: r.kind === 'error' ? C.coral : C.amber })), rmax) : `<span class="pill good">${ico('check')}None</span>`}
      <div class="sub-h">Errors by product</div>
      ${prod.length ? hbars(prod.map((x) => ({ label: `<span class="mono">${esc(x.sku)}</span>`, value: `<b>${int(x.n)}</b> · ${plural(x.players, 'player')}`, n: x.n, color: C.coral })), pm) : '<p class="empty">No errors.</p>'}
      ${K.not_ready.length ? `<div class="sub-h">Not ready</div><div class="pills">${K.not_ready.map((r) => `<span class="pill">${esc(r.sku)} · ${esc(r.why)} · ${int(r.n)}</span>`).join('')}</div>` : ''}
      ${short}
      ${K.unknown_reasons ? '<p class="dim" style="font-size:11.5px;margin-top:8px">The game sends no error reason yet: every error reads as unknown.</p>' : ''}${K.both_platforms ? '<p class="dim" style="font-size:11.5px;margin-top:4px">Totals count both platforms.</p>' : ''}`;
  }
  function syncSection() {
    const scope = inScope();
    const body = scope.map((s) => `<div class="panel" id="dg-sync-${s}" ${acc(s)}><div class="gname-h"><span class="gdot"></span>${esc(nameOf(s))}</div>${(views[s]?.sync || []).map((x) => `<div class="src" style="--c:${SYNC_C[x.state] || C.dim}"><span class="sdot"></span><span class="nm">${esc(x.label)}</span><span class="st">${esc(x.word)}</span><span class="sch">${x.last_ok ? 'OK ' + esc(ago(x.last_ok)) : 'Never succeeded'} · ${esc(x.every)}</span>${x.message ? `<span class="msg">${esc(x.message)}</span>` : ''}</div>`).join('') || '<p class="empty">No sync status.</p>'}</div>`).join('');
    const counts = scope.flatMap((s) => views[s]?.sync || []).reduce((a, x) => { a[x.state] = (a[x.state] || 0) + 1; return a; }, {});
    const pills = Object.entries(counts).map(([k, n]) => `<span class="pill ${k === 'ok' ? 'good' : k === 'waiting' ? 'sky' : k === 'stale' ? 'warn' : k === 'error' ? 'bad' : ''}">${n} ${esc(k)}</span>`).join('');
    return `<section class="card" id="dg-sync" aria-label="Source sync health"><div class="card-h"><h2>Source sync health</h2><span class="right pills">${pills}</span></div><div class="grid2">${body}</div>
      <div class="foot-acts"><button class="full-btn solid" type="button" data-act="notify">${ico('bell')} Notification settings</button><button class="full-btn" type="button" data-act="signout">${ico('out')} Sign out</button></div></section>`;
  }

  // ======================================================== benchmark info sheet
  const info = $('#tw-info');
  function openInfo(id, alt) {
    const items = itemsFor(id, alt ? benchViews : views);
    if (!items.length) return;
    const r0 = items[0].row;
    const per = items.map((x) => { const r = x.row, g = gradeOf(r); return `<div class="panel" ${acc(x.slug)}><div class="gname-h"><span class="gdot"></span>${esc(nameOf(x.slug))}<span style="margin-left:auto"><span class="grade ${g.cls}">${esc(g.text)}</span></span></div>
      <div class="big-v">${esc(fmt(r.value, r.format))} <span class="dim">${isNum(r.average) ? `${r.percentiles ? 'peer median' : 'typical'} ${esc(fmt(r.average, r.format))}` : isNum(r.low) && isNum(r.high) ? `usual ${esc(fmt(r.low, r.format))}–${esc(fmt(r.high, r.format))}` : ''}</span></div>
      ${thermoBar([x])}<p class="muted" style="font-size:13px">${esc(plainOf(r))}</p>
      ${r.how ? `<p class="dim" style="font-size:12px;margin-top:6px"><b class="muted">How:</b> ${esc(r.how)}</p>` : ''}${r.note ? `<p class="dim" style="font-size:12px;margin-top:4px">${esc(r.note)}</p>` : ''}</div>`; }).join('');
    info.innerHTML = `<div class="sheet-in"><div class="grab" aria-hidden="true"></div>
      <div class="sheet-h"><h2 id="tw-info-title">${esc(r0.label)}</h2><button type="button" class="x-btn" data-info="close" aria-label="Close">${ico('x')}</button></div>
      <p class="muted" style="font-size:13.5px;margin-top:4px">${esc(r0.what || '')}${LOWER.has(id) ? ' Lower is better.' : ''}</p>
      <div style="display:grid;gap:10px;margin-top:14px">${per}</div>
      <dl><div><dt>Where "typical" comes from</dt><dd>${esc(r0.where || '—')}${r0.peer_group ? `<br><span class="dim">Peer group: ${esc(r0.peer_group)}</span>` : ''}</dd></div>
      <div><dt>Source</dt><dd>${r0.url ? `<a class="src-link" href="${esc(r0.url)}" target="_blank" rel="noopener noreferrer">${ico('link')}${esc(r0.source || r0.url)}</a>` : esc(r0.source || '—')}</dd></div></dl></div>`;
    if (!info.open) info.showModal();
  }
  const closeInfo = () => { if (info.open) info.close(); };
  info.addEventListener('click', (e) => { if (e.target === info || e.target.closest('[data-info="close"]')) closeInfo(); });

  // ======================================================== export (src/report.js)
  const sheet = $('#tw-sheet');
  const X = { scope: 'app', system: 'all', days: 7, records: true, pick: slugs[0], open: false, version: 0, report: null, preview: false, trigger: null };
  const SCOPES = [['section', 'Current section'], ['game', 'Selected game'], ['app', 'All games']];
  const modeLabel = () => MODES.find((m) => m.id === S.mode).label;
  const recordsOk = () => X.scope !== 'section' || SECTION_PAGES[S.mode].includes('people');
  function sheetHTML() {
    const count = X.scope === 'section' ? allPlayers().length : X.scope === 'game' ? playersOf(S.game === 'both' ? X.pick : S.game).length : slugs.flatMap(playersOf).length;
    const ok = recordsOk();
    const subs = { section: `${modeLabel()} · ${S.game === 'both' ? 'all games' : nameOf(S.game)}`, game: S.game === 'both' ? nameOf(X.pick) : nameOf(S.game), app: slugs.map(nameOf).join(' + ') };
    return `<div class="sheet-in x">
      <div class="sheet-head"><h2 id="twx-title">${ico('copy')} Export Markdown</h2><button class="x-btn" type="button" data-x="close" aria-label="Close">${ico('x')}</button></div>
      <div class="sheet-body">
        <div class="opt"><div class="opt-l">Scope</div><div class="opt-grid">${SCOPES.map(([k, l]) => `<button type="button" class="optbtn" data-x-scope="${k}" aria-pressed="${X.scope === k}"><b>${l}</b><small>${esc(subs[k])}</small></button>`).join('')}</div>
          ${X.scope === 'game' && S.game === 'both' ? `<div class="seg" role="group" aria-label="Game" style="margin-top:8px">${slugs.map((s) => `<button type="button" data-x-pick="${s}" aria-pressed="${X.pick === s}">${esc(nameOf(s))}</button>`).join('')}</div>` : ''}</div>
        <div class="opt"><div class="opt-l">Platform</div><div class="seg" role="group" aria-label="Platform">${[['all', 'All'], ['ios', 'iOS'], ['android', 'Android']].map(([k, l]) => `<button type="button" data-x-system="${k}" aria-pressed="${X.system === k}">${l}</button>`).join('')}</div></div>
        <div class="opt"><div class="opt-l">Period</div><div class="seg" role="group" aria-label="Period">${[[7, '7D'], [30, '30D'], [90, '90D'], [0, 'All']].map(([k, l]) => `<button type="button" data-x-days="${k}" aria-pressed="${(X.days || 0) === k}">${l}</button>`).join('')}</div></div>
        <label class="check${ok ? '' : ' off'}"><input type="checkbox" id="twx-records"${X.records && ok ? ' checked' : ''}${ok ? '' : ' disabled'}> <span>Include individual player records <span class="dim">(${plural(count, 'player')} in the last day)</span>${ok ? '' : '<br><small class="dim">This section has no player records. Pick Today, a game or both games.</small>'}</span></label>
        <div class="xmeta" id="twx-meta">Preparing…</div>
        <div class="pv"${X.preview ? '' : ' hidden'}><div class="pv-h"><span class="muted">Preview</span><button type="button" class="link-btn" data-x="select">Select all</button></div><textarea id="twx-text" readonly spellcheck="false" aria-label="Markdown preview"></textarea></div>
        <textarea id="twx-hidden" class="vh" tabindex="-1" aria-hidden="true" readonly></textarea>
        <div class="xmsg" id="twx-msg" role="status" aria-live="polite"></div>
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
    const r = X.report, meta = $('#twx-meta', sheet);
    if (!meta) return;
    for (const k of ['copy', 'save']) $(`[data-x="${k}"]`, sheet).disabled = !r;
    if (r) {
      meta.innerHTML = `<b>${fmt(r.bytes / 1024, 'num')} KB</b> · ${int(r.body.split('\n').length)} lines${r.count ? ` · ${plural(r.count, 'player')} · ${int(r.events)} events` : ''}<br><span class="dim mono">${esc(r.name)}</span>`;
      const t = $('#twx-text', sheet);
      if (t && t.value !== r.body) t.value = r.body;
    }
  }
  async function generate() {
    const gen = ++X.version;
    X.report = null;
    paintSheet();
    $('#twx-meta', sheet).textContent = 'Preparing…';
    const cancelled = () => gen !== X.version || !X.open;
    const opts = { system: X.system, days: X.days || null, records: X.records && recordsOk() };
    try {
      let out;
      if (X.scope === 'section') {
        const parts = [];
        for (const s of S.game === 'both' ? slugs : [S.game]) {
          if (!views[s]) continue;
          for (const pg of SECTION_PAGES[S.mode]) {
            const r = await exportReport({ scope: 'page', ...opts }, { page: pg, n: S.days, g: slugs.indexOf(s), v: 'all' }, views[s], slugs, cancelled);
            if (!r || cancelled()) return;
            parts.push(r);
          }
        }
        if (!parts.length) throw new Error('Nothing to export');
        const games = S.game === 'both' ? 'both-games' : S.game, intro = parts[0].body.split('\n\n')[1];
        const body = parts.length === 1 ? parts[0].body : [`# Abyssol · ${modeLabel()} · ${S.game === 'both' ? 'Both games' : nameOf(S.game)}`, intro, ...parts.map((p) => p.body.split('\n\n').slice(2).join('\n\n'))].join('\n\n') + '\n';
        out = {
          body, count: sum(parts.map((p) => p.count)), events: sum(parts.map((p) => p.events)), bytes: new TextEncoder().encode(body).length,
          name: parts.length === 1 ? parts[0].name : ['abyssol', games, S.mode === 'big' ? 'big-picture' : S.mode === 'diag' ? 'diagnostics' : 'today', X.system, X.days ? X.days + 'd' : 'all-periods', views[slugs.find((s) => views[s])].to].join('-') + '.md',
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
      $('#twx-meta', sheet).textContent = 'Report unavailable.';
      $('#twx-msg', sheet).textContent = e?.message === 'The Central date changed. Refresh and try again.' ? e.message : e?.code ? explain(e) : 'Report unavailable. Try another selection.';
    }
  }
  function openSheet(trigger) {
    if (!loaded || !Object.keys(views).length) return toast('Nothing loaded yet', true);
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
    const r = X.report, btn = $('[data-x="copy"]', sheet);
    if (!r) return;
    let ok = false;
    try { if (navigator.clipboard?.writeText && window.isSecureContext) { await navigator.clipboard.writeText(r.body); ok = true; } } catch { /* blocked: fall back */ }
    if (!ok) {
      // Inside the dialog: a modal dialog makes everything outside it inert, and an inert textarea can't be selected.
      const t = $('#twx-hidden', sheet);
      t.value = r.body;
      t.removeAttribute('aria-hidden');
      t.focus({ preventScroll: true }); t.select(); t.setSelectionRange(0, t.value.length);
      try { ok = document.execCommand('copy') === true; } catch { ok = false; }
      t.value = ''; t.setAttribute('aria-hidden', 'true');
    }
    if (!X.open) return;
    if (ok) {
      btn.classList.add('done'); btn.querySelector('span').textContent = 'Copied';
      $('#twx-msg', sheet).textContent = 'Copied Markdown. Ready to paste.';
      toast(`Copied Markdown · ${int(r.body.split('\n').length)} lines`);
      setTimeout(() => { if (btn.isConnected) { btn.classList.remove('done'); btn.querySelector('span').textContent = 'Copy Markdown'; } }, 2600);
    } else {
      X.preview = true; paintSheet(); paintReport();
      selectAll($('#twx-text', sheet));
      $('#twx-msg', sheet).textContent = 'The browser blocked the clipboard. The Markdown is selected: use Copy.';
    }
  }
  function saveReport() {
    const r = X.report;
    if (!r) return;
    const url = URL.createObjectURL(new Blob([r.body], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = r.name; a.hidden = true;
    sheet.append(a);
    try { a.click(); $('#twx-msg', sheet).textContent = `Saved ${r.name}`; }
    catch { $('#twx-msg', sheet).textContent = 'Saving is blocked here. Use Copy Markdown.'; }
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
    if (d.x === 'select') return selectAll($('#twx-text', sheet));
    if (d.x === 'preview') {
      X.preview = !X.preview;
      $('.pv', sheet).hidden = !X.preview;
      b.setAttribute('aria-pressed', String(X.preview));
      b.innerHTML = `${ico('eye')} ${X.preview ? 'Hide preview' : 'Preview Markdown'}`;
      paintReport();
      if (X.preview) $('.pv', sheet).scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  });
  sheet.addEventListener('change', (e) => { if (e.target.id === 'twx-records') { X.records = e.target.checked; generate(); } });
  sheet.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });

  // ======================================================== events
  function togglePlayer(card) {
    const key = card.dataset.player, open = !S.open.has(key);
    if (open) S.open.add(key); else S.open.delete(key);
    card.classList.toggle('open', open);
    card.setAttribute('aria-expanded', String(open));
  }
  app.addEventListener('click', (e) => {
    if (sheet.contains(e.target) || info.contains(e.target)) return;
    const card = e.target.closest('[data-player]');
    if (card && !e.target.closest('a, button, code, .evts')) return togglePlayer(card);
    const b = e.target.closest('button');
    if (!b || !app.contains(b) || b.disabled) return;
    const d = b.dataset;
    if (d.act === 'refresh' || d.act === 'retry') return busy ? null : load({ quiet: loaded && !!Object.keys(views).length });
    if (d.act === 'notify') return notify();
    if (d.act === 'signout') return signOut();
    if (d.act === 'export') return openSheet(b);
    if (d.act === 'reviews') { S.reviewsAll = !S.reviewsAll; return render(); }
    if (d.act === 'players-all') { S.playersAll = !S.playersAll; return render(); }
    if (d.mode) return setMode(d.mode);
    if (d.game) { S.game = d.game; S.open.clear(); return render(); }
    if (d.gcard) { S.game = S.game === d.gcard ? 'both' : d.gcard; S.open.clear(); return render(); }
    if (d.plat) { if (S.plat !== d.plat) { S.plat = d.plat; S.open.clear(); load({ quiet: true }); renderChrome(); } return; }
    if (d.range) {
      if (d.range === '48h') { S.h48 = !S.h48; return render(); }
      S.h48 = false;
      const n = +d.range;
      if (n !== S.days) { S.days = n; S.bench = n === 7 ? 7 : 30; return load({ quiet: true }); }
      return render();
    }
    if (d.series) {
      const on = Object.keys(S.on).filter((k) => S.on[k] && !$(`[data-series="${k}"]`)?.disabled);
      if (S.on[d.series] && on.length === 1 && on[0] === d.series) return toast('Keep at least one line on');
      S.on[d.series] = !S.on[d.series];
      return render();
    }
    if (d.pf) { S.pf = d.pf; S.playersAll = false; return render(); }
    if (d.ret) { S.ret = d.ret; return render(); }
    if (d.benchRange) { S.bench = +d.benchRange; const el = $('#bp-bench'); if (el) el.outerHTML = benchSection(); return; }
    if (d.bench) return openInfo(d.bench, d.src === 'alt');
    if (d.jump) return flashEl(d.jump);
    if (d.panel) return focusPanel(d.panel, d.slug || null);
  });
  app.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-player]')) { e.preventDefault(); togglePlayer(e.target); }
  });
  // Arrow keys move between modes.
  $('#tw-modes').addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const i = MODES.findIndex((m) => m.id === S.mode), next = MODES[(i + (e.key === 'ArrowRight' ? 1 : MODES.length - 1)) % MODES.length];
    setMode(next.id); $('#tw-tab-' + next.id)?.focus();
  });
  let rz, lastW = window.innerWidth;
  const onResize = () => { clearTimeout(rz); rz = setTimeout(() => { if (Math.abs(window.innerWidth - lastW) < 8 || !loaded || !Object.keys(views).length) return; lastW = window.innerWidth; mountCharts(); renderChrome(); }, 140); };
  window.addEventListener('resize', onResize);
  const stopCalendar = watchCalendar(() => { if (!closed) load({ quiet: true }); });

  load();
  return {
    // Another saved link or push while the page is open: switch in place when it needs no new data.
    restore(route) {
      if (busy || !loaded || X.open || route.days !== S.days || route.platform !== S.plat) return false;
      const deep = /^#\/game\//.test(location.hash);
      S.game = deep && slugs.includes(route.slug) ? route.slug : 'both';
      closeInfo();
      S.mode = ROUTE_MODE[route.page] || 'today';
      render({ keepScroll: false, animate: true });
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
      closeInfo();
      document.documentElement.classList.remove('tidewatch');
      document.documentElement.style.scrollPaddingTop = '';
    },
  };
}
