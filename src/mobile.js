import './mobile.css';
import { watchCalendar } from './calendar.js';
import { dayStart } from '../server/zone.js';
import shell from './mobile.html?raw';
import { slugs, reportPages } from './routes.js';
import { mobileReports } from './mobile-reports.js';
import glyphs from './icons.js';
import { api, explain, Unauthorized } from './api.js';
import { exportReport } from './report.js';

const escape = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
// Only render escaped telemetry. Keep the original response intact for Markdown.
const safe = (body) => JSON.parse(JSON.stringify(body, (_, value) => (typeof value === 'string' ? escape(value) : value)));

export function mobile(root, { slug, platform, days, page = 'home', notify, signOut, expired }) {
  root.innerHTML = shell;
  document.documentElement.classList.add('portable');
  let data,
    X,
    R,
    C,
    P,
    END,
    rawBody,
    seqNo = 0,
    compareBody;
  const DAY = 86400000,
    view = root.querySelector('#ab-view'),
    nav = root.querySelector('#ab-nav');
  const app = document.getElementById('abyssol'),
    $ = (q) => app.querySelector(q),
    $$ = (q) => [...app.querySelectorAll(q)];
  const GAMES = ['Pearl Tide', 'Chillwater Lake'],
    STORES = { all: 'All platforms', ios: 'iOS', android: 'Android' };
  const NAV = [
    ['home', 'Home', 'house'],
    ['people', 'Players', 'users-round'],
    ['ret', 'Retention', 'rotate-ccw'],
    ['money', 'Revenue', 'wallet'],
    ['bench', 'Compare', 'scale'],
  ];
  const names = {
    ...Object.fromEntries(NAV.map((x) => x.slice(0, 2))),
    today: 'Activity',
    quality: 'Game health',
    sync: 'Alerts & sources',
    shop: 'Store discovery',
    both: 'Both games',
    launch: 'Launch & pace',
    first: 'First week',
    weeks: 'Start weeks',
    history: 'Archive',
    spend: 'Buyer metrics',
    funnel: 'First five minutes',
    products: 'In-game store',
    checkout: 'Checkout details',
    breakdown: 'Device & version',
    diagnostics: 'Diagnostics',
    loads: 'Load time',
    graphics: 'Graphics health',
    portfolio: 'Portfolio report',
    listing: 'Ratings & search',
    play: 'Sessions',
    channel: 'Traffic sources',
  };
  const parents = {
    today: 'people',
    quality: 'home',
    sync: 'home',
    shop: 'people',
    launch: 'home',
    first: 'ret',
    weeks: 'ret',
    history: 'ret',
    spend: 'money',
    funnel: 'people',
    products: 'money',
    checkout: 'money',
    breakdown: 'funnel',
    diagnostics: 'sync',
    loads: 'diagnostics',
    graphics: 'diagnostics',
    portfolio: 'sync',
    listing: 'shop',
    play: 'people',
    channel: 'shop',
  };
  const S = {
    g: Math.max(0, slugs.indexOf(slug)),
    p: platform,
    n: days,
    page,
    slice: 'all',
    order: 'last',
    card: '',
    mode: 'a',
    d: 1,
    v: 'all',
    full: false,
    prior: true,
    bench: 'prior',
    group: 'play',
    money: 'r',
    store: 'ios',
    tab: 'now',
    read: false,
    inspected: -1,
  };
  const pct = (x, dec = 1) => (x == null ? '—' : (100 * x).toFixed(dec) + '%'),
    num = (x, dec = 0) =>
      x == null ? '—' : x.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }),
    usd = (v) => (v == null ? '—' : '$' + num(v, 2));
  const time = (s) =>
    s == null
      ? '—'
      : s < 60
        ? num(s, 1) + 's'
        : Math.floor(Math.round(s) / 60) + 'm ' + String(Math.round(s) % 60).padStart(2, '0') + 's';
  const date = (n = 0) =>
    n == null
      ? '—'
      : new Date(typeof n === 'string' ? Date.parse(n) : END + DAY * n).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC',
        });
  const span = (lo, hi) => (lo == null || hi == null || lo > hi ? '—' : date(lo) + (lo !== hi ? ' – ' + date(hi) : ''));
  const sum = (xs, f = (x) => x) => xs.reduce((t, x) => t + f(x), 0),
    avg = (xs) => (xs.length ? sum(xs) / xs.length : null),
    div = (x, y) => (y ? x / y : null),
    uniq = (xs) => new Set(xs).size;
  const med = (xs) => {
    const x = xs.slice().sort((a, b) => a - b);
    return x.length ? (x[Math.floor(x.length / 2)] + x[Math.floor((x.length - 1) / 2)]) / 2 : null;
  };
  const seq = (len, f) => Array.from({ length: Math.max(0, len) }, (_, i) => f(i));
  const range = (lo, hi) => seq(hi - lo + 1, (i) => i + lo);
  const offset = (d) => (!d ? null : Math.round((Date.parse(d) - END) / DAY));
  const icon = (name) => `<i data-lucide="${name}" aria-hidden="true"></i>`;
  const right = icon('chevron-right'),
    down = icon('chevron-down');
  const surface = (content, extra = '') => `<section class="surface ${extra}">${content}</section>`;
  const muted = (t) => `<span class="caption">${t}</span>`;
  const badge = (t) => `<span class="softlabel">${t}</span>`;
  const barhead = (name, tag = '', go = '') =>
    go
      ? `<button class="barhead" data-go="${go}"><span class="headline">${name}</span><span class="trail">${tag} ${right}</span></button>`
      : `<div class="barhead"><h2>${name}</h2><span class="trail">${tag}</span></div>`;
  const entry = (title, val = '', sub = '', go = '', ico = '') =>
    `<${go ? 'button' : 'div'} class="entry" ${go ? 'data-go="' + go + '"' : ''}>${ico ? '<span class="prefix">' + icon(ico) + '</span>' : ''}<span class="ebox"><b>${title}</b>${sub ? muted(sub) : ''}</span>${val !== '' ? '<span class="val">' + val + '</span>' : ''}${go ? right : ''}</${go ? 'button' : 'div'}>`;
  const detail = (title, inside, tag = '') =>
    `<details class="detail"><summary>${title} <span class="smallkey">${tag}</span>${down}</summary><div class="inset">${inside}</div></details>`;
  const foot = (l, r = '') => `<div class="footline lined"><span>${l}</span><span>${r}</span></div>`;
  const figs = (values, tight = false) =>
    `<div class="figs ${tight ? 'tight' : ''}">${values.map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join('')}</div>`;
  const pick = (k, choices, v, label) =>
    `<label class="picker"><span>${choices.find((x) => x[0] === v)?.[1] || label}</span>${down}<select data-pick="${k}" aria-label="${label}">${choices.map(([key, t]) => `<option value="${key}" ${key === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;
  const tabs = (k, opts, label) =>
    `<div role="group" aria-label="${label}" class="switch">${opts.map(([v, l]) => `<button data-change="${k}" data-value="${v}" aria-pressed="${S[k] === v}">${l}</button>`).join('')}</div>`;
  const meter = (x) =>
    `<div class="meter" aria-hidden="true"><i style="--w:${pct(Math.max(0, Math.min(1, x || 0)), 3)}"></i></div>`;
  const product = (label, val, rate) =>
    `<div class="product"><div class="spread"><span>${label}</span><b>${val}</b></div>${meter(rate)}</div>`;
  const wait = (line, sub) => `<div class="wait">${icon('calendar-days')}<b>${line}</b><span>${sub}</span></div>`;
  const delta = (a, b, pp = false, low = false) => {
    if (a == null || b == null) return '';
    if (!pp && !b && a) return badge('New');
    const d = pp ? (a - b) * 100 : b ? ((a - b) * 100) / b : 0;
    const flat = Math.abs(d) < 0.05;
    return `<span class="delta ${flat ? '' : d > 0 !== low ? 'pos' : 'neg'}">${flat ? '' : d > 0 ? '+' : '−'}${num(Math.abs(d), 1)}${pp ? ' pp' : '%'}</span>`;
  };
  function backHeader(title, extra = '') {
    return `<div class="subhead backlink"><button data-back="1" aria-label="Back">${icon('arrow-left')}<span class="title">${title}</span></button>${extra}</div>`;
  }
  function heading(title, extra = '') {
    return `<div class="subhead"><h1 class="title">${title}</h1>${extra}</div>`;
  }
  function ring(d) {
    const k = current(d),
      r = 20,
      gap = 2 * Math.PI * r;
    return `<button data-ret="${d}" aria-label="Day ${d} retention, ${k.n ? pct(k.rate) : 'pending'}"><svg class="ring" viewBox="0 0 48 48" role="img" aria-label="${k.n ? k.back + ' of ' + k.n : 'No eligible players'}"><circle r="20" cx="24" cy="24" fill="none" stroke="var(--track)" stroke-width="5.2"/><circle r="20" cx="24" cy="24" fill="none" stroke="var(--mark)" stroke-width="5.2" stroke-dasharray="${(k.rate || 0) * gap} ${gap}"/></svg><span><span class="word">Day ${d}</span>${k.n ? `<b>${pct(k.rate)}</b><span class="word">${k.back} of ${k.n}</span>` : `<b class="soon">${k.ready > 0 ? date(k.ready) : '—'}</b><span class="word">${k.ready > 0 ? 'First result' : 'No starts'}</span>`}</span></button>`;
  }
  const chartNames = { a: 'Daily active players', i: 'Installs', r: 'Revenue', net: 'Proceeds', tx: 'Purchases' };
  function headline(stats, k) {
    return stats.stats[k].value;
  }
  function show(k, v, single = false) {
    return k === 'r' || k === 'net' ? usd(v) : num(v, k === 'a' && !single ? 1 : 0);
  }
  let livePlot = null;
  function hero(earn = false) {
    const k = earn ? S.money : S.mode,
      opts = earn
        ? [
            ['r', 'Revenue'],
            ['net', 'Proceeds'],
            ['tx', 'Purchases'],
          ]
        : [
            ['a', 'Players'],
            ['i', 'Installs'],
            ['r', 'Revenue'],
          ];
    if (!C.days) return surface(wait('No completed days yet', 'Today’s numbers are below.'));
    const y = C.vals.map((x) => x[k]),
      z = C.stats[k].comparable ? P.vals.map((x) => x[k]) : null,
      now = headline(C, k),
      prior = z ? headline(P, k) : null;
    livePlot = { y, z, k, now, prior, earn };
    return `<section class="hero"><div class="topstat">
 <div class="spread"><span id="atitle" class="title">${chartNames[k]}</span>${z ? `<button class="prevbtn" data-prior="1" aria-label="Show prior ${S.n} days" aria-pressed="${S.prior}">Prior ${S.n} days</button>` : muted(C.stats[k].days + ' of ' + S.n + ' days')}</div>
 <div class="lineup"><div class="big" id="aval">${show(k, now)}</div><span id="adelta">${delta(now, prior)}</span></div>
 <div class="caption" id="anote">${C.range} · ${k === 'a' ? 'Daily average' : 'Total'}${z ? ' · was ' + show(k, prior) : ''}</div>
 </div><div class="chart">
 <svg class="plot" role="img" aria-label="${chartNames[k]} for ${C.range}"></svg>
 <input class="graph-touch" aria-label="Inspect ${chartNames[k]} by date" type="range" min="0" max="${Math.max(1, C.days - 1)}" value="${C.days - 1}" step="1">
 </div><div class="modes" role="group" aria-label="Trend metric">${opts.map(([id, l]) => `<button data-change="${earn ? 'money' : 'mode'}" data-value="${id}" aria-pressed="${k === id}"><small>${l}</small><b>${show(id, headline(C, id))}</b></button>`).join('')}</div>
 </section>`;
  }
  const flowTitle = (t, sub = '') => `<div class="flowTitle"><h2>${t}</h2>${muted(sub)}</div>`;
  const mini = (l, v, sub = '', hint = '') =>
    `<div class="mini-row"><div><b>${l}</b>${sub ? muted(sub) : ''}</div><div class="align"><b>${v}</b>${hint ? muted(hint) : ''}</div></div>`;
  function drawPlot(from) {
    if (!livePlot || !$('.plot')) return;
    const { y, z, k } = livePlot,
      el = $('.plot'),
      w = el.getBoundingClientRect().width,
      h = el.getBoundingClientRect().height;
    if (w < 1 || h < 1) return;
    const start = 18,
      end = w - 18,
      bot = h - 26,
      top = 16,
      len = y.length;
    const values = y.concat(z || []).filter(Number.isFinite),
      rawMax = Math.max(...values, 0.01),
      rawMin = Math.min(...values, rawMax),
      step = k === 'a' ? 5 : k === 'i' ? 2 : k === 'tx' ? 1 : 2;
    const ceiling = Math.max(step, Math.ceil(rawMax / step) * step),
      base = Math.max(0, Math.min(ceiling - step, Math.floor((rawMin - (ceiling - rawMin) * 0.38) / step) * step));
    function px(i) {
      return len === 1 ? w / 2 : start + (i * (end - start)) / (len - 1);
    }
    function py(v) {
      return bot - ((v - base) / (ceiling - base)) * (bot - top);
    }
    const pos = (arr) => arr.map((v, i) => [px(i), py(v)]);
    const path = (pts) => {
      let d = 'M' + pts[0].join(' ');
      for (let i = 1; i < pts.length; i++) {
        const [x, y] = pts[i - 1],
          [a, b] = pts[i],
          dx = (a - x) * 0.36;
        d += ` C${x + dx} ${y} ${a - dx} ${b} ${a} ${b}`;
      }
      return d;
    };
    const active = pos(y),
      gaps = y.includes(null);
    const groups = [];
    active.forEach((p, i) => {
      if (y[i] != null) {
        if (!i || y[i - 1] == null) groups.push([]);
        groups.at(-1).push(p);
      }
    });
    const front = groups.map(path).join(' '),
      cost = k === 'r' || k === 'net';
    const pastLine = z && S.prior ? pos(z) : null;
    livePlot.coords = { active, gaps, pastLine, earn: livePlot.earn, w, h };
    const labels = len <= 3 ? range(0, len - 1) : [0, Math.floor((len - 1) / 2), len - 1];
    const lane = (v, iy) =>
      `<text x="${start}" y="${iy - 4}" style="fill:#f0f7ff;stroke:#0a39a7;paint-order:stroke;stroke-width:2.8;stroke-linejoin:round">${cost ? '$' : ''}${v}</text><line x1="${start}" x2="${end}" y1="${iy}" y2="${iy}" stroke="#e3f1ff" stroke-opacity=".14" />`;
    el.innerHTML = `<title>${chartNames[k]} by day</title><desc>${C.ds.map((d, i) => date(d) + ' ' + show(k, y[i], true)).join(', ')}</desc>
 <defs><linearGradient id="ab-paint" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#82deff" stop-opacity=".59"/><stop offset="1" stop-color="#4587ff" stop-opacity=".04"/></linearGradient><pattern id="ab-lines" width="4" height="6" patternUnits="userSpaceOnUse"><rect width="1" height="6" fill="#fff" opacity=".18"/></pattern></defs>
 ${lane(ceiling, top)}${lane(base, bot)}<line x1="${start}" x2="${end}" y1="${(top + bot) / 2}" y2="${(top + bot) / 2}" stroke="#fff" stroke-opacity=".10"/>
 ${len > 1 && !gaps ? `<path d="${front} L${end} ${bot} H${start} Z" fill="url(#ab-paint)"/><path d="${front} L${end} ${bot} H${start} Z" fill="url(#ab-lines)" />` : ''}
 ${z && S.prior ? `<path d="${path(pos(z))}" fill="none" stroke="#daecff" stroke-width="1.6" stroke-opacity=".75" stroke-dasharray="4 5" stroke-linecap="round"/>` : ''}
 <path d="${front}" fill="none" stroke="#f6fcff" stroke-width="2.7" stroke-linejoin="round" stroke-linecap="round"/>
 ${len <= 8 || gaps ? active.map(([x, v], i) => (y[i] == null ? '' : `<circle cx="${x}" cy="${v}" r="2.5" fill="#fff"/>`)).join('') : ''}
 ${labels.map((i) => `<text x="${px(i)}" y="${h - 7}" text-anchor="${len === 1 ? 'middle' : i === 0 ? 'start' : i === len - 1 ? 'end' : 'middle'}">${date(C.ds[i])}</text>`).join('')}
 <g id="ab-pointer"></g>`;
    function inspect(i) {
      S.inspected = i;
      const ix = i === -1 ? len - 1 : i,
        [x, v] = active[ix];
      $('#ab-pointer').innerHTML =
        y[ix] == null
          ? ''
          : `${i >= 0 ? `<line x1="${x}" x2="${x}" y1="${top}" y2="${bot}" stroke="#ffffff" opacity=".8"/>` : ''}<circle cx="${x}" cy="${v}" r="9.5" fill="#a3dfff" opacity=".30"/><circle cx="${x}" cy="${v}" r="4.3" stroke="white" stroke-width="2.6" fill="#3369f1"/>`;
      const now = i >= 0 ? y[i] : livePlot.now,
        prev = i >= 0 ? z?.[i] : livePlot.prior;
      $('#atitle').textContent = chartNames[k] + (i >= 0 ? ' · ' + date(C.ds[i]) : '');
      $('#aval').textContent = show(k, now, i >= 0);
      $('#adelta').innerHTML = delta(now, prev);
      $('#anote').textContent =
        i >= 0
          ? (z ? date(P.ds[i]) + ' · ' + show(k, prev, true) : 'Daily total') + '   ·   Tap again for summary'
          : C.range + ' · ' + (k === 'a' ? 'Daily average' : 'Total') + (z ? ' · was ' + show(k, prev) : '');
      input.value = ix;
      input.setAttribute('aria-valuetext', date(C.ds[ix]) + ' · ' + show(k, y[ix], true));
    }
    const input = $('.graph-touch');
    inspect(S.inspected < len ? S.inspected : -1);
    const nearest = (x) =>
      len === 1
        ? 0
        : Math.max(
            0,
            Math.min(len - 1, Math.round(((x - input.getBoundingClientRect().left - start) / (end - start)) * (len - 1))),
          );
    let dragging = false,
      orig = -1,
      dragX = 0;
    input.onpointerdown = (e) => {
      dragging = true;
      orig = S.inspected;
      dragX = e.clientX;
      input.setPointerCapture(e.pointerId);
      e.preventDefault();
      inspect(nearest(dragX));
    };
    input.onpointermove = (e) => {
      if (dragging) inspect(nearest(e.clientX));
    };
    input.onpointerup = (e) => {
      dragging = false;
      const i = nearest(e.clientX);
      inspect(orig === i && Math.abs(dragX - e.clientX) < 5 ? -1 : i);
    };
    input.onpointercancel = () => {
      dragging = false;
      inspect(orig);
    };
    input.oninput = () => inspect(Math.min(len - 1, +input.value));
    input.onkeydown = (e) => {
      if (e.key === 'Escape' || e.key === 'Enter') inspect(-1);
    };
    if (
      !gaps &&
      from &&
      !from.gaps &&
      from.w === w &&
      from.h === h &&
      from.earn === livePlot.earn &&
      from.active.length > 1 &&
      len > 1 &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      const paths = [...el.querySelectorAll('path')],
        dots = [...el.querySelectorAll(':scope>circle')],
        pointer = el.querySelector('#ab-pointer');
      const elapsedStart = performance.now(),
        source = from.active;
      const sample = (a, f) => {
        const i = f * (a.length - 1),
          j = Math.floor(i),
          k = Math.min(j + 1, a.length - 1);
        return a[j][1] + (a[k][1] - a[j][1]) * (i - j);
      };
      const motion = (now) => {
        if (!el.isConnected || !pointer.isConnected) return;
        const t = Math.pow(Math.max(0, 1 - (now - elapsedStart) / 240), 3);
        const interpolate = (a, b) => {
          if (!t) return b;
          const n = Math.max(a.length, b.length);
          return seq(n, (i) => {
            const x = i / (n - 1);
            return [start + x * (end - start), sample(a, x) * t + sample(b, x) * (1 - t)];
          });
        };
        const curve = path(interpolate(source, active));
        paths[0].setAttribute('d', curve + ' L' + end + ' ' + bot + ' H' + start + ' Z');
        paths[1].setAttribute('d', paths[0].getAttribute('d'));
        paths.at(-1).setAttribute('d', curve);
        if (pastLine && from.pastLine) paths[2].setAttribute('d', path(interpolate(from.pastLine, pastLine)));
        dots.forEach((dot, i) => dot.setAttribute('cy', t * sample(source, i / (len - 1)) + (1 - t) * active[i][1]));
        pointer.setAttribute(
          'transform',
          'translate(0 ' + (S.inspected < 0 ? t * (source.at(-1)[1] - active.at(-1)[1]) : 0) + ')',
        );
        if (t) requestAnimationFrame(motion);
      };
      motion(elapsedStart);
    }
  }
  const versionPick = () =>
    versions().length > 1
      ? pick('v', [['all', 'All versions'], ...versions().map((v) => [v, 'v' + v])], escape(S.v), 'Starting version')
      : badge(versions().length ? 'v' + versions()[0] : 'All versions');
  function dotField(n, b) {
    if (n > 500) return meter(b / n);
    const cols = n <= 20 ? Math.min(10, n) : n < 60 ? 15 : n <= 115 ? 20 : n < 230 ? 24 : n < 340 ? 28 : 34;
    const gap = n < 60 ? 5 : n <= 200 ? 4 : 3;
    return `<div class="dots" style="--cols:${cols};--gap:${gap}px" role="img" aria-label="${b} returned and ${n - b} did not return from ${n} eligible players">${seq(n, (i) => `<i aria-hidden="true" class="${i < b ? 'on' : ''}"></i>`).join('')}</div>`;
  }
  function retInfo() {
    const k = current(S.d),
      o = past(S.d),
      valid = k.full && o.full;
    if (!R.through) return wait('Waiting for cohorts', 'No successful PostHog snapshot yet');
    if (!k.n)
      return wait(
        k.ready > 0 ? 'First result ' + date(k.ready) : 'No eligible players',
        k.ready > 0
          ? 'Day ' + S.d + ' closes ' + date(k.ready - 1) + ' · Central time'
          : 'Day ' + S.d + ' · ' + span(k.lo, k.hi) + ' · ' + versionLabel(),
      );
    return `<div class="ret-stat"><div><div class="medium">Day ${k.d} retention</div><div class="big">${pct(k.rate)}</div></div>
 <div class="align"><div class="headline">${k.back} of ${k.n} returned</div>${valid ? delta(k.rate, o.rate, true) + ' ' + muted('vs prior') : muted(k.n < 50 ? 'Small sample' : k.full ? 'No full prior period' : 'Partial period')}</div></div>
 ${dotField(k.n, k.back)}
 <div class="legend"><span><i class="dot on"></i>${k.back} returned</span><span><i class="dot"></i>${k.n - k.back} absent</span><span>${k.n > 500 ? 'Share returned' : '1 dot per player'}</span></div>
 ${detail('Started ' + span(k.start, k.end), `<b>Day ${k.d}</b> · ${span(k.start + k.d, k.end + k.d)} CT<br>${k.back} exact returns · ${k.n} eligible starts<br>One return moves the rate by ${num(100 / k.n, 2)} pp.<br>${o.n ? 'Prior · ' + o.back + ' of ' + o.n + ' · ' + pct(o.rate) + (o.full ? '' : ' · partial') : 'No eligible starts in the prior period.'}`, valid ? 'Prior ' + pct(o.rate) : 'Cohort details')}`;
  }
  function retention() {
    const keys = [1, 3, 7, 14, 30];
    return (
      heading('Retention', versionPick()) +
      surface(`<div class="dayList" role="group" aria-label="Retention milestones">${keys
        .map((n) => {
          const k = current(n);
          return `<button data-milestone="${n}" aria-pressed="${S.d === n}">D${n}<b>${pct(k.rate)}</b></button>`;
        })
        .join('')}</div>
 <div id="ret-info" class="lined" aria-live="polite">${retInfo()}</div>
 <div class="lined">${S.full ? `<div class="chooser lineup"><button data-step="-1" aria-label="Previous day" ${S.d === 1 ? 'disabled' : ''}>${icon('chevron-left')}</button><input class="scrub" type="range" min="1" max="30" step="1" aria-label="Exact day" value="${S.d}"><button data-step="1" aria-label="Next day" ${S.d === 30 ? 'disabled' : ''}>${right}</button></div>` : ''}
 <div class="spread"><button class="textbtn" data-scrub="1" aria-expanded="${S.full}">${icon('sliders-horizontal')}${S.full ? 'Hide slider' : 'All 30 days'}</button>${muted('Due ' + span(R.from, R.through) + ' CT')}</div></div>`) +
      retFeed()
    );
  }
  const feedFilters = [
    ['all', 'All'],
    ['triggers', 'Triggers'],
    ['sales', 'Sales'],
    ['problems', 'Issues'],
  ];
  const orders = [
    ['last', 'Recent first'],
    ['played', 'Most played'],
    ['events', 'Most events'],
  ];
  const areaTitle = (s) => (s === 'House' ? 'Home' : s);
  const dur = (secs) =>
    secs == null
      ? '—'
      : secs < 60
        ? secs + 's'
        : (secs >= 3600 ? Math.floor(secs / 3600) + 'h ' : '') +
          Math.floor((secs % 3600) / 60) +
          'm ' +
          String(secs % 60).padStart(2, '0') +
          's';
  const age = (secs) =>
    secs < 60
      ? 'Just now'
      : secs < 3600
        ? Math.floor(secs / 60) + 'm ago'
        : Math.floor(secs / 3600) + 'h ' + Math.floor((secs % 3600) / 60) + 'm ago';
  const wallTime = (secs) =>
    new Date(Date.parse(data.generated_at) - secs * 1000).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: data.clock.zone,
    });
  const counted = (v, name, plural = name + 's') => v + ' ' + (v === 1 ? name : plural);
  const flags = (p) => [
    ...p.facts.marks.filter((m) => m.tone !== 'good').map((m) => m.label),
    ...p.events.filter(([e]) => e.startsWith('Help:Stuck:')).map(([e]) => 'Help in ' + areaTitle(e.split(':')[2])),
    ...(p.events.some(([e]) => e === 'Pearls:Short') ? ['Low pearls'] : []),
  ];
  const triggers = (p) => [...(p.isNew ? ['New player'] : []), ...p.sales.map(([sku]) => 'Purchase · ' + sku)];
  const eventCount = (p) => sum(p.events, (e) => e[1]);
  const dayStories = () =>
    (X.stories?.players || []).map((p) => {
      const events = p.events || [];
      const seconds = (d) => (Date.parse(data.generated_at) - Date.parse(d)) / 1000;
      return {
        ...p,
        version: p.version || '',
        events,
        isNew: p.new,
        secs: p.played_secs,
        last: seconds(p.last_seen),
        first: seconds(p.first_seen),
        sales: (p.facts.shop?.bought || []).map((k) => [k]),
        count: events.find(([k]) => k === 'Load:Ready')?.[1] || null,
      };
    });
  const tests = {
    all: (p) => true,
    triggers: (p) => triggers(p).length > 0,
    problems: (p) => flags(p).length > 0,
    sales: (p) => p.sales.length > 0,
  };
  function areaBand(p) {
    const a = p.facts.areas.map((z, i) => ({ ...z, i: i % 3 }));
    if (!p.secs || !a.length) return '<span class="unreported">Waiting for a timed interval</span>';
    const duration = (x) => (x.estimated_secs ? '≈ ' : '') + dur(x.secs);
    const label = a.map((x) => areaTitle(x.name) + ' ' + duration(x)).join(', ');
    return `<span class="zoneBand" role="img" aria-label="${label}">${a.map((x) => `<i class="zone-${x.i}" style="flex:${x.secs}"></i>`).join('')}</span>
 <span class="zoneNames">${a.map((x) => `<span><span class="zoneWord"><i class="zone-${x.i}"></i>${areaTitle(x.name)}</span><b>${duration(x)}</b></span>`).join('')}</span>`;
  }
  const occurrences = (p, key) => sum(p.events, ([k, n]) => (k === key ? n : 0));
  function headlineAction(p) {
    const { runway: r, quests: q, chapters: c, ftue: f, shop: s } = p.facts;
    const choices = [];
    if (p.sales.length) choices.push('Bought ' + p.sales[0][0].toLowerCase());
    if (s?.cancels) choices.push('Cancelled checkout');
    if (q?.done) choices.push(counted(q.done, 'quest') + ' done');
    if (c?.finished.length) choices.push('Chapter ' + c.finished.join(', ') + ' complete');
    if (r?.entered) choices.push('Entered Runway');
    else if (r?.rated) choices.push('Rated ' + counted(r.rated, 'look'));
    if (S.g) {
      const caught = occurrences(p, 'Fishing:Caught'),
        kept = occurrences(p, 'Fishing:Kept');
      if (caught) choices.push('Caught ' + caught + ' fish');
      if (kept) choices.push('Kept ' + kept);
      if (!caught && occurrences(p, 'Fishing:Cast')) choices.push(counted(occurrences(p, 'Fishing:Cast'), 'cast'));
    }
    if (s?.opens && !p.sales.length && !s.cancels) choices.push(s.taps ? 'Tapped a price' : 'Opened the shop');
    if (f) choices.push('Tutorial ' + f.step);
    if (q?.accepted && !q?.done) choices.push('Accepted a quest');
    if (occurrences(p, 'Pearls:Collect')) choices.push(counted(occurrences(p, 'Pearls:Collect'), 'pearl') + ' collected');
    if (!choices.length) choices.push('Loaded in ' + time(p.facts.load_secs));
    return choices.slice(0, 2).join(' · ');
  }
  function playerStory(p) {
    const isOpen = S.card === p.tag,
      x = p.facts,
      issues = flags(p);
    const cue =
      issues.length && (S.slice === 'problems' || !(p.sales.length || p.isNew))
        ? `<span class="problem">${icon('triangle-alert')}${issues[0]}${issues.length > 1 ? ' +' + (issues.length - 1) : ''}</span>`
        : p.sales.length || p.isNew
          ? `<span class="notify">${icon('bell-ring')}${p.sales.length ? 'Purchase' : 'New player'}${p.sales.length && p.isNew ? ' +1' : ''}</span>`
          : `<span class="plainFact">${icon('clock-3')}${time(x.load_secs)} load</span>`;
    return `<article class="idCard" data-tag="${p.tag}">
 <button class="storyHead" aria-expanded="${isOpen}" aria-controls="info-${p.tag}" data-story="${p.tag}">
 <span class="storyLine"><span class="storyTag">#${p.tag} <span class="kind ${p.isNew ? 'fresh' : ''}">${p.isNew ? 'New' : 'Returning'}</span></span><b class="playTotal">${p.estimated_secs ? '≈ ' : ''}${dur(p.secs)}</b></span>
 <span class="storyLine storyMeta"><span>${STORES[p.platform]} ${p.version}${p.country ? ' · ' + p.country : ''} · ${age(p.last)}</span><span>${p.count ? counted(p.count, 'load') : ''}</span></span>
 ${areaBand(p)}
 <span class="gameLine">${headlineAction(p)}</span>
 <span class="storyLine storyFoot">${cue}<span class="showFacts">${p.events.length ? num(eventCount(p)) + ' events' : 'Details'} ${down}</span></span></button>
 <div id="info-${p.tag}" class="openFacts" ${isOpen ? '' : 'hidden'}>${isOpen ? playerFacts(p) : ''}</div></article>`;
  }
  function playerFacts(p) {
    const f = p.facts,
      { quests: q, ftue: step, chapters: c, runway: r, shop: s } = f;
    const trigger = triggers(p),
      warnings = flags(p),
      total = X.stories?.ftue_steps;
    const facts = (k, v) => `<div class="storyFact"><span>${k}</span><b>${v}</b></div>`;
    const h = (l, v = '') => `<h3 class="storyLine">${l}${muted(v)}</h3>`;
    const chip = (iconName, t) => `<div class="hit">${icon(iconName)}<span>${t}</span></div>`;
    const lines = [];
    if (step)
      lines.push(facts('Tutorial', step.step + (total ? ' / ' + total : '') + ' · ' + step.name) + meter(step.step / total));
    if (q)
      lines.push(
        facts('Quests', q.done + ' done · ' + q.accepted + ' accepted') +
          facts('Offers', q.offered + ' offered · ' + q.left + ' abandoned'),
      );
    if (c)
      lines.push(
        facts(
          'Chapters',
          [c.finished.length ? 'Finished ' + c.finished.join(', ') : '', c.begun.length ? 'Started ' + c.begun.join(', ') : '']
            .filter(Boolean)
            .join(' · '),
        ),
      );
    if (r)
      lines.push(
        facts('Reef Runway', r.opened + ' opened · ' + r.rated + ' rated') +
          facts('Looks', r.sent + ' submitted · ' + r.entered + ' entered'),
      );
    if (S.g && occurrences(p, 'Fishing:Cast'))
      lines.push(
        facts(
          'Fishing',
          counted(occurrences(p, 'Fishing:Cast'), 'cast') +
            ' · ' +
            occurrences(p, 'Fishing:Caught') +
            ' caught · ' +
            occurrences(p, 'Fishing:Kept') +
            ' kept',
        ),
      );
    if (s)
      lines.push(facts('Shop', counted(s.opens, 'open') + ' · ' + counted(s.taps, 'tap') + ' · ' + s.cancels + ' cancelled'));
    if (!S.g && occurrences(p, 'Pearls:Collect')) lines.push(facts('Pearls collected', occurrences(p, 'Pearls:Collect')));
    const groups = [
      ['Gameplay', /^(Quest|Chapter|Runway|Fishing|Leaderboard|Pearls|FTUE):/],
      ['Areas', /^Area:/],
      ['Store', /^(Shop|Store):/],
      ['Device & sessions', /^(Gfx|Session|Load|Device):/],
      ['Other events', /.*/],
    ];
    let remaining = p.events.slice();
    const lists = groups
      .map(([label, re]) => {
        const entries = remaining.filter(([k]) => re.test(k));
        remaining = remaining.filter(([k]) => !re.test(k));
        if (!entries.length) return '';
        return `<div class="rawGroup"><h4>${label}</h4>${entries.map(([key, n]) => `<div class="rawEvent"><code>${key}</code><b>×${n}</b></div>`).join('')}</div>`;
      })
      .join('');
    return `<div class="storyBlock noticeBlock">${h('Notification triggers', trigger.length ? counted(trigger.length, 'match', 'matches') : 'None')}
 ${trigger.map((t) => chip('bell-ring', t)).join('')}
 ${trigger.length ? '<div class="caption">These actions match a game alert. Delivery isn’t tracked per player.</div>' : ''}
 ${warnings.length ? `<div class="warningSet">${h('Issues')}${warnings.map((t) => chip('triangle-alert', t)).join('')}</div>` : ''}</div>
 ${lines.length ? `<div class="storyBlock">${h('In game')}${lines.join('')}</div>` : ''}
 ${p.estimated_secs ? `<div class="storyBlock">${h('Play time', 'Estimated')}
 ${facts('Area timers', dur(p.secs - p.estimated_secs))}${facts('From event timing', dur(p.estimated_secs))}
 <div class="caption">≈ includes time between game events. Background breaks and session gaps are excluded when detected. Unassigned time has no area signal.</div></div>` : ''}
 <div class="storyBlock">${h('Player details', 'Central time')}
 ${facts('Last active', wallTime(p.last))}${facts('First seen', wallTime(p.first))}
 ${facts('Mean load', time(f.load_secs) + ' · ' + (p.count ? counted(p.count, 'load') : ''))}
 ${facts('Lifetime launch', p.launches ? '#' + p.launches : '—')}
 ${facts('Display', (f.screen || '—') + ' · L' + (f.gfx || '—') + (p.events.some((e) => e[0].startsWith('Gfx:Lite:')) ? ' · Lite' : ''))}</div>
 <div class="storyBlock eventBlock">${h('PostHog events', '#' + p.tag + ' · ' + eventCount(p) + ' total')}
 ${lists || muted('Event counts unavailable in this snapshot.')}</div>
 <button class="closeStory" data-fold="${p.tag}">${icon('chevron-up')} Collapse #${p.tag}</button>`;
  }
  function feedMarkup() {
    const entries = dayStories(),
      counts = feedFilters.map(([id, name]) => [id, name + ' ' + entries.filter(tests[id]).length]);
    const ordered = entries
      .filter(tests[S.slice])
      .sort((a, b) =>
        S.order === 'events'
          ? eventCount(b) - eventCount(a)
          : S.order === 'played'
            ? (b.secs || 0) - (a.secs || 0)
            : a.last - b.last,
      );
    return `<div class="feedBar"><div class="storyLine"><h2>Player activity</h2>${pick('order', orders, S.order, 'Sort player activity')}</div>
 <div class="feedCaption">PostHog · Last 24 hours · ${clock(X.stories?.as_of)}</div>
 ${tabs('slice', counts, 'Filter player activity')}</div>
 <div class="idList">${ordered.length ? ordered.map(playerStory).join('') : `<div class="noStories">No ${feedFilters.find((x) => x[0] === S.slice)[1].toLowerCase()} in this snapshot.<button data-change="slice" data-value="all" class="textbtn">Show all players</button></div>`}</div>
 <div class="feedEnd">${S.p === 'all' ? 'Latest 40 players across both platforms' : entries.length + ' ' + STORES[S.p] + ' players among the latest 40'}</div>`;
  }
  function playerFeed() {
    return (
      '<section aria-label="Player activity" id="ab-stories" style="min-height:' +
      Math.max(270, view.clientHeight - 72) +
      'px">' +
      feedMarkup() +
      '</section>'
    );
  }
  function jumpFeed(which = '', smooth = false) {
    const node = which ? $('.idCard[data-tag="' + which + '"]') : $('#ab-stories');
    if (!node) return;
    const shift = which ? $('.feedBar').getBoundingClientRect().height + 4 : 0;
    const to = view.scrollTop + node.getBoundingClientRect().top - view.getBoundingClientRect().top - shift;
    if (smooth) bringIntoView(to);
    else view.scrollTop = to;
    updateDepth();
  }
  function showStory(which, keyboard = false) {
    const current = S.card;
    const update = (tag, open) => {
      const btn = $('[data-story="' + tag + '"]'),
        content = $('#info-' + tag);
      if (!btn || !content) return;
      btn.setAttribute('aria-expanded', String(open));
      content.hidden = !open;
      content.innerHTML = open ? playerFacts(dayStories().find((x) => x.tag === tag)) : '';
    };
    if (current) update(current, false);
    S.card = current === which ? '' : which;
    if (S.card) update(S.card, true);
    icons();
    jumpFeed(which);
    if (keyboard) $('[data-story="' + which + '"]')?.focus({ preventScroll: true });
    save();
  }
  function changeFeed(k, val, keyboard = false) {
    S[k] = val;
    S.card = '';
    const block = $('#ab-stories');
    block.innerHTML = feedMarkup();
    icons();
    jumpFeed();
    if (keyboard)
      (k === 'order' ? $('[data-pick="order"]') : $('[data-change="slice"][data-value="' + val + '"]'))?.focus({
        preventScroll: true,
      });
    $('#ab-announcement').textContent = counted(dayStories().filter(tests[S.slice]).length, 'player');
    save();
  }

  const clock = (t) =>
    t
      ? new Date(t).toLocaleString('en-US', {
          timeZone: data.clock.zone,
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        }) + ' CT'
      : 'Awaiting sync';
  const versionLabel = () => (S.v === 'all' ? 'All versions' : 'v' + escape(S.v));
  const versions = () => R.versions;
  const fmt = (v, f) =>
    (f === 'usd' ? usd : f === 'pct' ? pct : f === 'mins' || f === 'secs' ? time : num)(
      v,
      f === 'num' || f === 'ratio' ? 2 : f === 'pct' ? 1 : 0,
    );
  const tiles = (rows) =>
    figs(
      rows.map((x) => [x.label, fmt(x.value, x.format)]),
      true,
    );
  const info = (t) => `<div class="caption tightfoot">${t}</div>`;
  const pending = (text = 'Waiting for a report') => `<div class="quiet">${text}</div>`;
  const sourceIssues = () => data.sync.filter((x) => x.state === 'stale' || x.state === 'error');
  const reportLink = (id, label) =>
    `<button type="button" class="textbtn report-link" data-go="${id}">${label} ${right}</button>`;
  const reports = mobileReports({
    surface, barhead, entry, mini, detail, figs, info, foot, product, pending, badge,
    pct, num, fmt, time, clock, date, span, counted, stores: STORES,
  });
  const health = () => data.kpis.find((x) => x.id === 'stability');
  const liveRange = () => span(data.from, data.to) + ' CT · incl. today';
  function current(day) {
    const k = R.points[day - 1];
    return {
      ...k,
      d: day,
      start: offset(k.starts),
      end: offset(k.ends),
      lo: offset(R.from),
      hi: offset(R.through),
      full: k.comparable,
      ready: k.ready && R.through ? offset(k.ready) : null,
    };
  }
  function past(day) {
    const k = current(day);
    return { ...k.previous, full: k.comparable };
  }
  function dataset() {
    X = data.extras;
    R = X.retention;
    END = Date.parse(R.through || X.analysis.current.to);
    const period = (x) => ({
      ...x,
      ds: x.rows.map((t) => offset(t.date)),
      days: x.rows.length,
      vals: x.rows,
      range: span(x.rows[0]?.date || x.from, x.to),
    });
    C = period(X.analysis.current);
    P = period(X.analysis.previous);
  }
  function pulse() {
    const row = (l, id, f) => {
      const k = C.stats[id],
        prev = k.comparable ? P.stats[id].value : null;
      return `<div class="measure"><div><span class="label">${l}</span>${muted(prev == null ? k.days + ' of ' + S.n + ' days' : 'Was ' + f(prev))}</div><b>${f(k.value)}</b>${prev != null ? delta(k.value, prev) : muted('—')}</div>`;
    };
    return surface(
      barhead('Engagement', 'Compare', 'bench') +
        row('Play per active day', 'playtime', time) +
        row('New players', 'fresh', num) +
        row('Sessions', 'sessions', num) +
        foot('Active · ' + (C.sources.join(' / ') || 'Pending'), C.range + ' CT'),
      'compact',
    );
  }
  function pace() {
    const d = data.charts.downloads,
      n = d.days_live || 0;
    if (!n) return '';
    const tick = seq(30, (i) => `<i class="${i < n ? 'done' : ''}"></i>`).join('');
    const pace = X.projected?.tiles.find((x) => x.id === 'dl_pace');
    return surface(
      barhead('Launch pace', 'Since ' + date(d.launched), 'launch') +
        `<div class="journey">${tick}</div>` +
        figs(
          [
            ['Installs', num(d.total)],
            ['Per day', num(pace?.value, 1)],
            ['Days live', num(n)],
          ],
          true,
        ) +
        (X.projected?.tiles || [])
          .filter((x) => x.id === 'dl_30d')
          .map((x) => mini(x.label, num(x.value) + ' installs', 'Projected'))
          .join('') +
        (pace ? '' : foot('First estimate', 'After 7 reported days')),
    );
  }
  function home() {
    const t = data.today,
      l = X.diagnostics?.load,
      k = health(),
      warn = sourceIssues().length;
    return (
      hero() +
      surface(
        barhead('Retention', R.partial ? 'Partial · CT' : S.v === 'all' ? 'Exact days' : versionLabel(), 'ret') +
          `<div class="duo">${ring(1)}${ring(7)}</div>` +
          (R.through ? info('Returns through ' + date(R.through) + ' CT' + (R.partial ? ' · Check sources' : '')) : ''),
      ) +
      surface(
        barhead('Today so far', t ? clock(t.as_of) : date(data.to) + ' CT · Awaiting sync', 'today') +
          figs([
            ['Active', num(t?.now.active)],
            ['New', num(t?.now.new)],
            ['Revenue', usd(X.analysis.today.r)],
          ]),
      ) +
      pulse() +
      pace() +
      surface(
        barhead('Game health', data.alerts.length ? badge(data.alerts.length + ' alerts') : 'Diagnostics', 'quality') +
          figs(
            [
              ['P90 first load', time(l?.first?.p90)],
              ['P90 repeat', time(l?.repeat?.p90)],
              [k?.label || 'Crashes', pct(k?.value, 2)],
            ],
            true,
          ),
      ) +
      surface(entry('Alerts & sources', warn ? badge(warn + ' to check') : '', clock(data.generated_at), 'sync', 'bell'))
    );
  }
  function retFeed() {
    const w = R.firstWeek,
      cells = w.histogram;
    const groups = [
      ['No return', cells[0]],
      ['One day', cells[1]],
      ['2+ days', sum(cells.slice(2))],
    ];
    const archive = data.charts.retention.summary?.find((x) => x.source === 'GameAnalytics');
    return (
      surface(
        barhead('First week', 'Days 1–7', 'first') +
          (w.n
            ? `<div class="intro"><div class="standout">${pct(w.rate)}</div>${muted(w.back + ' of ' + w.n + ' returned at least once')}</div>` +
              groups.map(([k, v]) => product(k, num(v), v / w.n)).join('')
            : pending('No complete first weeks yet')),
      ) +
      surface(
        barhead('By start week', versionLabel()) +
          R.byWeek
            .map((w) =>
              detail(
                'Week of ' + date(w.week),
                [1, 7]
                  .map((d) => {
                    const p = w['d' + d];
                    return 'D' + d + ' · ' + (p.n ? p.back + ' of ' + p.n + ' · ' + pct(p.rate) : 'Pending');
                  })
                  .join('<br>'),
                w.n + ' starts',
              ),
            )
            .join('') +
          (!R.byWeek.length ? pending('No new starts in this period') : '') +
          foot('PostHog · Central time', clock(R.asOf)),
      ) +
      (archive ? surface(entry('Earlier versions', 'iOS', 'GameAnalytics · UTC', 'history', 'archive')) : '')
    );
  }
  function first() {
    return (
      backHeader('First week', versionPick()) +
      surface(
        barhead('Days played', 'Days 1–7') +
          R.firstWeek.histogram
            .map((v, i) => product(i === 0 ? 'No return' : counted(i, 'day'), num(v), div(v, R.firstWeek.n)))
            .join('') +
          foot('Complete first weeks', num(R.firstWeek.n)),
      )
    );
  }
  function archive() {
    const versions = data.charts.retention.lines?.version.filter((x) => x.source === 'GameAnalytics') || [];
    return (
      backHeader('Earlier versions') +
      surface(
        barhead('GameAnalytics', 'iOS · UTC') +
          versions
            .map((v) =>
              detail(
                'v' + v.group,
                v.points
                  .slice(1)
                  .filter((p) => p.n)
                  .map((p) => 'D' + p.day + ' · ' + p.back + ' / ' + p.n + ' · ' + pct(p.rate))
                  .join('<br>'),
                v.n + ' starts',
              ),
            )
            .join('') +
          foot('Separate from PostHog'),
      )
    );
  }
  function sessionBlock() {
    const s = X.sessions,
      m = C.stats.playtime;
    return surface(
      barhead('Sessions', liveRange()) +
        figs(
          [
            ['Mean', time(s?.avg_secs)],
            ['Median', time(s?.median_secs)],
            ['Measured', num(s?.sessions)],
          ],
          true,
        ) +
        detail(
          'Play per active day',
          num(m.numerator) +
            ' seconds ÷ ' +
            num(m.denominator) +
            ' active player-days<br>' +
            m.days +
            ' of ' +
            S.n +
            ' closed days · PostHog<br>Equal-weight daily mean · ' +
            time(m.dailyMean),
          time(m.value),
        ),
    );
  }
  function steps(full = false) {
    const f = X.diagnostics?.funnel?.classes?.[0],
      rows = f?.steps || data.charts.ftue.steps || [];
    const shown = full ? rows : rows.filter((s, i) => i === 0 || i === Math.floor(rows.length / 2) || i === rows.length - 1);
    return surface(
      barhead(
        f ? 'First five minutes' : 'First steps',
        f ? X.diagnostics.window_days + 'D snapshot' : data.charts.ftue.source || '',
        full ? '' : 'funnel',
      ) +
        (shown.map((x) => product(x.label, num(x.players ?? x.users) + ' · ' + pct(x.share, 0), x.share)).join('') ||
          pending()) +
        (f ? foot(f.label, num(f.n) + ' starts') : '') +
        (full ? reportLink('breakdown', 'Device and version breakdown') : ''),
    );
  }
  function discovery() {
    const rows = [
      ...(S.p !== 'android'
        ? [
            ['App Store · views', 'views'],
            ['First downloads', 'downloads'],
            ['Direct Get taps', 'direct'],
            ['Page-attributed', 'pageOnly', pct],
          ]
        : []),
      ...(S.p !== 'ios'
        ? [
            ['Google Play · visitors', 'visits'],
            ['Acquisitions', 'acquisitions'],
            ['Listing conversion', 'listing', pct],
          ]
        : []),
    ];
    return surface(
      barhead('Discovery', C.range) +
        rows.map(([l, k, f = num]) => mini(l, f(C.stats[k].value), C.stats[k].days + ' of ' + S.n + ' days')).join('') +
        (S.p !== 'android'
          ? entry('Ratings & search', X.listing?.rating ? num(X.listing.rating, 1) + ' ★' : '', 'App Store', 'listing', 'star')
          : '') +
        (X.play ? entry('Traffic sources', '', 'Google Play', 'channel', 'compass') : ''),
    );
  }
  function playerCoverage() {
    const c = X.uniqueCoverage;
    if (!c) return X.unique == null ? pending('Waiting for this period’s activity sync') : '';
    return (c.verified === false ? info(badge('Check counts') + ' PostHog totals disagree. Refresh after the next sync.') : '') +
      (c.pending ? info(badge('Partial') + ' ' + counted(c.pending, 'player') +
        ' excluded pending release dates · ' + c.versions.join(', ')) : '') +
      detail('Who counts', 'One PostHog ID per player · Central time, including today. Across both stores a player counts once.' +
        mini('Seen', num(c.observed)) + mini('Excluded', num(c.excluded), c.reasons ? [
          ['review', 'Review or pre-release'], ['listed', 'Excluded devices'], ['emulator', 'Emulators'],
          ['inactive', 'Inactive platform'], ['unlisted', 'Unverified builds'],
        ].filter(([key]) => c.reasons[key]).map(([key, label]) => label + ' · ' + num(c.reasons[key])).join(' / ') :
          'Tests, review or unverified releases') +
        mini('Unique players', num(X.unique)) +
        (c.without_start ? mini('Included without a first launch', num(c.without_start), 'Activity only') : '') +
        info((c.verified ? 'Cross-checked · ' : '') + 'Synced ' + clock(c.as_of)), 'PostHog');
  }
  function people() {
    const g = X.community,
      share = C.stats.returning.value;
    return (
      heading('Players', `<button class="jumpfeed" data-find="feed">Player activity ${icon('arrow-down')}</button>`) +
      surface(
        `<div class="intro"><div class="spread"><span class="medium">Unique players</span>${muted(liveRange())}</div><div class="standout">${num(X.unique)}</div></div>` +
          (share == null
            ? ''
            : meter(1 - share) +
              foot('New · ' + pct(1 - share), 'Returning · ' + pct(share)) +
              info('Share of player-days · ' + C.stats.returning.days + ' closed days')) +
          playerCoverage() +
          entry('Recent activity', num(data.today?.now.active) + ' today', 'Last 24 hours', 'today', 'activity'),
      ) +
      sessionBlock() +
      steps() +
      discovery() +
      flowTitle('Community', g?.label || '') +
      surface(g ? tiles(g.tiles) : pending('Community counts unavailable for this platform')) +
      playerFeed()
    );
  }
  function today() {
    const t = data.today;
    return (
      backHeader('Activity') +
      (!t
        ? surface(pending())
        : surface(
            barhead('Today', clock(t.as_of)) +
              figs([
                ['New', num(t.now.new)],
                ['Returning', num(t.now.returning)],
                ['Active', num(t.now.active)],
              ]) +
              barhead('Last 24 hours', t.source) +
              figs(
                [
                  ['Active', num(t.last24h.active)],
                  ['Purchases', num(t.last24h.purchases)],
                  ['Gross', usd(t.last24h.revenue)],
                ],
                true,
              ),
          ) +
          surface(
            barhead('Where players are', 'RevenueCat') +
              (t.countries.map((x) => mini(x.cc, num(x.active) + ' active', num(x.new) + ' new')).join('') || pending()),
          ) +
          surface(
            barhead('Builds in use', 'Today') +
              t.versions.map((x) => entry(x.version, num(x.active))).join('') +
              foot('Testers excluded', num(t.testers_out)),
          )) +
      surface(`<button class="textbtn" data-find="feed">Player activity ${right}</button>`)
    );
  }
  function listing() {
    const l = X.listing,
      r = data.charts.ranks;
    return (
      backHeader('Ratings & search') +
      surface(
        barhead(l?.store || 'App Store', l?.version ? 'v' + l.version : '') +
          figs([
            ['Stars', num(l?.rating, 2)],
            ['Ratings', num(l?.rating_count)],
            ['Reviews', num(l?.reviews_total)],
          ]) +
          (l?.by_storefront || []).map((x) => entry(x.cc, num(x.rating, 1) + ' ★', num(x.count) + ' ratings')).join(''),
      ) +
      surface(
        barhead('Keyword ranks', r.storefront || '') +
          ((r.series || [])
            .map((x) => detail(x.term, 'Best · ' + num(x.best) + '<br>Previous · ' + num(x.prev), x.now ? '#' + x.now : '—'))
            .join('') || pending()),
      )
    );
  }
  function channel() {
    return (
      backHeader('Traffic sources') +
      ['terms', 'campaigns']
        .map((k) =>
          surface(
            barhead(k === 'terms' ? 'Search terms' : 'Campaigns', 'Google Play') +
              ((X.play?.[k] || []).map((x) => entry(x.name, pct(x.rate), x.installs + ' of ' + x.visitors)).join('') ||
                pending()),
          ),
        )
        .join('')
    );
  }
  function launch() {
    const d = data.charts.downloads,
      p = X.projected;
    return (
      backHeader('Launch & pace') +
      pace() +
      surface(
        barhead('Milestones', 'Cumulative') +
          (d.marks || []).map((x) => entry('Day ' + x.day, num(x.value), date(x.date))).join('') +
          info(d.note || d.source || ''),
      ) +
      surface(
        barhead('Projections') +
          ((p?.tiles || []).map((x) => entry(x.label, fmt(x.value, x.format), x.sub)).join('') ||
            pending('Needs seven completed days')) +
          info([p?.dl_basis, p?.rev_basis].filter(Boolean).join('<br>')),
      )
    );
  }
  function money() {
    const b = X.conversion,
      items = data.charts.products.items || [],
      s = X.store?.steps || [];
    const buyers = (label, k) =>
      detail(label, k ? k.paying + ' buyers ÷ ' + k.size + ' customers' : 'Waiting for purchase histories', pct(k?.rate));
    return (
      hero(true) +
      surface(
        barhead('Buyers', 'RevenueCat') +
          (b.complete === false
            ? pending('Sync incomplete · check sources')
            : buyers('Lifetime conversion', b.lifetime) +
              buyers('Bought within 7 days', b.first7) +
              entry('Distinct buyers', num(b.payers), liveRange())) +
          (X.receipts.today
            ? foot('Webhook receipts today · separate', num(X.receipts.today) + ' · ' + usd(X.receipts.gross))
            : '') +
          info('Revenue uses confirmed purchases. Webhook receipts never add to the total.'),
      ) +
      surface(
        barhead('In-game store', liveRange()) +
          (items
            .map((x) =>
              product(
                x.id,
                usd(x.revenue) + ' · ' + x.transactions,
                div(
                  x.revenue,
                  sum(items, (t) => t.revenue),
                ),
              ),
            )
            .join('') || pending('No confirmed products in this range')),
      ) +
      surface(
        barhead('Checkout', 'PostHog · incl. today') +
          (s.map((x) => mini(x.label, num(x.count))).join('') || pending()) +
          reportLink('checkout', 'Errors and checkout details'),
      ) +
      surface(entry('Revenue pace', '', 'Projections & launch milestones', 'launch', 'trending-up'))
    );
  }
  function quality() {
    const d = X.diagnostics,
      l = d?.load;
    return (
      backHeader('Game health') +
      surface(
        barhead('Launch time', d?.window_days + 'D snapshot') +
          [l?.first, l?.repeat]
            .map((x, i) => entry(i ? 'Repeat load' : 'First load', time(x?.p90), 'P90 · ' + num(x?.n) + ' launches'))
            .join('') +
          reportLink('diagnostics', 'All diagnostics and regressions'),
      ) +
      surface(
        barhead('Graphics', X.gfx?.unit || '') +
          ((X.gfx?.levels || []).map((x) => product('Level ' + x.level, num(x.players), x.share)).join('') || pending()),
      ) +
      surface(
        barhead('Health & activity', liveRange()) +
          (X.more || []).map((x) => entry(x.label, fmt(x.value, x.format), x.source)).join(''),
      )
    );
  }
  function sync() {
    return (
      backHeader('Alerts & sources') +
      surface(
        `<button class="textbtn" id="notify">${icon('bell')} Notification settings ${right}</button>` +
          reports.alerts(data) +
          reportLink('diagnostics', 'Diagnostics and alerts'),
      ) +
      surface(
        barhead('Data sources', clock(data.generated_at)) +
          data.sync.map((x) => detail(x.label, 'Last success · ' + clock(x.last_ok) + '<br>' + x.message, x.word)).join('') +
          detail(
            'Retention',
            clock(R.asOf) + '<br>Through ' + date(R.through) + ' · Central time',
            R.partial ? 'Partial' : R.through ? 'Through ' + date(R.through) : 'Pending',
          ),
      ) +
      surface(
        reportLink('portfolio', 'Portfolio report') + `<button class="textbtn" id="signout">Sign out</button>`,
      )
    );
  }

  function comparisonRow(label, v, r, f, proof, ref, why = '') {
    const cap = Math.max(v || 0, r || 0) * 1.14,
      ok = r != null && v != null && cap > 0;
    return `<div class="compareRow"><details class="detail"><summary>
 <span class="spread"><span>${label}</span><b>${f(v)}</b></span>
 ${ok ? `<span class="rail"><span class="fill" style="display:block;width:${pct(v / cap, 4)}"></span><i class="tick" style="left:${pct(r / cap, 4)}"></i></span>` : ''}
 <span class="spread">${muted(r != null ? ref + ' ' + f(r) : 'No comparison')}${why ? muted(why) : delta(v, r, f === pct)}</span>${down}</summary>
 <div class="inset"><b class="proof-label">Calculation</b>${proof}</div></details></div>`;
  }
  function compare() {
    const own = S.bench === 'prior';
    const prior = (label, key, f) => {
      const k = C.stats[key],
        old = P.stats[key],
        proof = (t) =>
          num(t.numerator, 2) +
          (t.denominator != null ? ' ÷ ' + num(t.denominator) : '') +
          ' · ' +
          t.days +
          ' of ' +
          S.n +
          ' days';
      return comparisonRow(
        label,
        k.value,
        k.comparable ? old.value : null,
        f,
        C.range + ' CT · ' + proof(k) + '<br>' + P.range + ' CT · ' + proof(old),
        'Prior',
        k.comparable ? '' : 'Coverage differs',
      );
    };
    const ret = [1, 7, 30]
      .map((d) => {
        const k = current(d),
          o = past(d);
        return comparisonRow(
          'Day ' + d + ' retention',
          k.rate,
          k.comparable ? o.rate : null,
          pct,
          versionLabel() +
            ' · PostHog<br>' +
            span(R.from, R.through) +
            ' CT · ' +
            k.back +
            ' / ' +
            k.n +
            '<br>' +
            span(R.priorFrom, R.priorTo) +
            ' CT · ' +
            o.back +
            ' / ' +
            o.n,
          'Prior',
          k.n < 100 ? 'Early' : k.comparable ? '' : 'Partial period',
        );
      })
      .join('');
    const group = (title, rows) => surface(barhead(title, own ? C.range : 'Reference') + rows, 'bench compact');
    const peerRows = (X.benchmarks?.groups || [])
      .map((title) =>
        group(
          title,
          X.benchmarks.rows
            .filter((r) => r.group === title)
            .map((r) => {
              const f = (v) => fmt(v, r.format),
                ref = r.percentiles ? 'Peer median' : 'Reference';
              return comparisonRow(
                r.label,
                r.value,
                r.average,
                f,
                [r.how || r.need, r.note, r.what, r.where, r.source].filter(Boolean).join('<br>'),
                ref,
                r.early ? 'Early / partial' : r.short || '',
              );
            })
            .join(''),
        ),
      )
      .join('');
    return (
      heading('Compare', `<button class="jump" data-jump="ab-both">Both games ${icon('arrow-down')}</button>`) +
      tabs(
        'bench',
        [
          ['prior', 'Prior ' + S.n + ' days'],
          ['peers', 'Industry figures'],
        ],
        'Reference',
      ) +
      (own
        ? group(
            'Playing',
            prior('Daily active players', 'a', (v) => num(v, 1)) + prior('Play per active day', 'playtime', time) + ret,
          ) +
          group(
            'Paying',
            prior('Revenue', 'r', usd) +
              prior('Proceeds', 'net', usd) +
              prior('Purchases', 'tx', num) +
              prior('Per active day', 'arpdau', usd),
          ) +
          group(
            'Discovery',
            prior('Installs', 'i', num) +
              (S.p !== 'android' ? prior('iOS · downloads / view', 'page_to_download', pct) : '') +
              (S.p !== 'ios' ? prior('Play · listing conversion', 'listing', pct) : ''),
          )
        : peerRows || surface(pending('No matching reference for this platform'))) +
      `<div id="ab-both">${flowTitle('Both games', 'Shared dates · ' + STORES[S.p])}${both()}</div>`
    );
  }
  function both() {
    if (!compareBody) return surface(pending('Loading both games…'));
    if (compareBody.error || !compareBody.extras?.analysis) return surface(pending('Other game unavailable. Refresh to retry.'));
    const games = S.g ? [compareBody, data] : [data, compareBody],
      rows = games.map((g) => g.extras.analysis.current.rows);
    return surface(
      [
        ['a', 'Daily active players', (v) => num(v, 1)],
        ['i', 'Installs', num],
        ['r', 'Revenue', usd],
      ]
        .map(([id, l, f]) => {
          const common = rows[0]
            .filter((x) => x[id] != null && rows[1].some((y) => y.date === x.date && y[id] != null))
            .map((x) => x.date);
          const vals = rows.map((a) =>
            !common.length
              ? null
              : sum(
                  a.filter((x) => common.includes(x.date)),
                  (x) => x[id],
                ) / (id === 'a' ? common.length : 1),
          );
          return (
            barhead(l, common.length + ' days') +
            vals.map((v, i) => product(GAMES[i], f(v), div(v, Math.max(...vals)))).join('')
          );
        })
        .join(''),
    );
  }
  let overview;
  // Only fetch the portfolio if it was opened. Both games and all stores are
  // included regardless of the filters on the page we will return to.
  async function loadPortfolio() {
    const request = seqNo;
    try {
      const result = await api.overview(S.n + 'd');
      if (request !== seqNo) return;
      overview = result;
    } catch (e) {
      if (request !== seqNo) return;
      if (e instanceof Unauthorized) return expired();
      overview = { error: explain(e) };
    }
    if (S.page === 'portfolio') {
      const snap = place();
      render();
      goTo(snap);
    }
  }
  function portfolio() {
    if (!overview) return surface(pending('Loading both games…'));
    if (overview.error) return surface(pending(overview.error) + '<button class="textbtn" id="retry">Try again</button>');
    return reports.portfolio(safe(overview));
  }
  const pages = {
    checkout: () => backHeader(names.checkout) + reports.checkout(X.diagnostics, S.p, X.store, liveRange()),
    breakdown: () => backHeader(names.breakdown) + reports.breakdown(X.diagnostics),
    diagnostics: () => backHeader(names.diagnostics) + reports.diagnostics(data),
    loads: () => backHeader(names.loads) + reports.loads(X.diagnostics),
    graphics: () => backHeader(names.graphics) + reports.graphics(X.diagnostics),
    portfolio: () => backHeader(names.portfolio) + portfolio(),
    home,
    people,
    ret: retention,
    money,
    bench: compare,
    first,
    history: archive,
    launch,
    quality,
    sync,
    today,
    listing,
    channel,
    funnel: () => backHeader('First steps') + steps(true),
  };
  parents.channel = parents.listing = 'people';
  function icons() {
    for (const el of $$('i[data-lucide]')) {
      const glyph = glyphs[el.dataset.lucide];
      if (!glyph) continue;
      const box = document.createElement('span');
      box.innerHTML = glyph;
      const svg = box.firstElementChild;
      svg.setAttribute('aria-hidden', 'true');
      el.replaceWith(svg);
    }
  }
  function save(push = false, snap = null) {
    const q = new URLSearchParams({ range: S.n + 'd', platform: S.p });
    if (reportPages.includes(S.page)) q.set('focus', S.page);
    const hash = '#/game/' + slugs[S.g] + '?' + q;
    const linked = push || (history.state?.linked && location.hash === hash);
    history[push ? 'pushState' : 'replaceState']({ page: S.page, stack, snap, linked }, '', hash);
  }
  async function loadOther() {
    if (compareBody) return;
    const request = seqNo;
    try {
      const result = await api.game(slugs[1 - S.g], S.n + 'd', S.p);
      if (request !== seqNo) return;
      compareBody = safe(result);
    } catch (e) {
      if (request !== seqNo) return;
      if (e instanceof Unauthorized) return expired();
      compareBody = { error: true };
    }
    const box = $('#ab-both');
    if (box) {
      box.innerHTML = flowTitle('Both games', 'Shared dates · ' + STORES[S.p]) + both();
      icons();
    }
  }
  let retryTimer;
  const stopCalendar = watchCalendar(() => {
    // Supersede any pre-midnight request, keeping filters and scroll position.
    refresh(false, !!data);
  });
  async function refresh(stay = false, quiet = false) {
    clearTimeout(retryTimer);
    const request = ++seqNo;
    const old = place();
    const query = [slugs[S.g], S.n + 'd', S.p, S.v === 'all' ? '' : S.v];
    const button = $('#md-trigger');
    button.disabled = true;
    app.setAttribute('aria-busy', 'true');
    if (!quiet) {
      data = rawBody = null;
      compareBody = null;
      livePlot = null;
      nav.innerHTML = '';
      view.innerHTML = surface(pending('Loading ' + GAMES[S.g] + '…'));
      $('#platform-label').textContent = STORES[S.p];
      $('#game-label').textContent = GAMES[S.g];
      $('#platform').value = S.p;
      $('#game').value = S.g;
      $$('[data-period]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.period === S.n)));
    }
    try {
      const result = await api.game(...query);
      if (request !== seqNo || !app.isConnected) return;
      if (result.game.slug !== query[0] || result.range !== query[1] || result.platform !== query[2])
        throw new Error('Wrong response');
      overview = null;
      rawBody = result;
      data = safe(result);
      compareBody = null;
      if (!data.extras?.analysis) {
        view.innerHTML=surface(pending(data.state_label+' · No live data yet'));
        return;
      }
      render();
      save();
      button.disabled = false;
      // Give the midnight pull time to finish. Don't count a missing reading as zero.
      if (data.state === 'live' && !data.today && Date.parse(data.generated_at) - dayStart(data.to) < 10 * 60000) {
        retryTimer = setTimeout(() => {
          if (!document.hidden && app.isConnected && request === seqNo) refresh(false, true);
        }, 60000);
      }
      if (stay) jumpFeed();
      else goTo(quiet ? old : null);
    } catch (e) {
      if (request !== seqNo || !app.isConnected) return;
      if (e instanceof Unauthorized) return expired();
      console.error(e);
      data = rawBody = livePlot = null;
      nav.innerHTML = '';
      view.innerHTML = surface(`<div role="alert">${explain(e)}</div><button class="textbtn" id="retry">Try again</button>`);
    } finally {
      if (request === seqNo) app.removeAttribute('aria-busy');
    }
  }

  function atStories() {
    const stories = $('#ab-stories');
    return !!stories && stories.getBoundingClientRect().top <= view.getBoundingClientRect().top + 16;
  }
  const stack = [],
    positions = new Map();
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  function updateDepth() {
    app.classList.toggle('has-depth', view.scrollTop > 2);
  }
  view.addEventListener('scroll', updateDepth, { passive: true });
  function place() {
    return { y: view.scrollTop, open: $$('main details').flatMap((el, i) => (el.open ? [i] : [])) };
  }
  function goTo(snap) {
    if (snap?.open?.length) $$('main details').forEach((el, i) => (el.open = snap.open.includes(i)));
    view.scrollTop = snap?.y || 0;
    updateDepth();
  }
  function forgetPositions() {
    positions.clear();
    for (const item of stack) item.snap = null;
  }
  function bringIntoView(y) {
    view.scrollTo({ top: y, behavior: reduced() ? 'instant' : 'smooth' });
  }

  function render(reset = true) {
    dataset();
    if (S.page === 'history' && !data.charts.retention.summary?.some(x=>x.source==='GameAnalytics')) S.page = 'ret';
    if (!versions().includes(escape(S.v))) S.v = 'all';

    if (reset) S.inspected = -1;
    const portfolioPage = S.page === 'portfolio';
    $('#platform').disabled = $('#game').disabled = portfolioPage;
    $('#platform').value = portfolioPage ? 'all' : S.p;
    $('#game').value = portfolioPage ? '' : String(S.g);
    $('#platform-label').textContent = portfolioPage ? STORES.all : STORES[S.p];
    $('#game-label').textContent = portfolioPage ? 'Both games' : GAMES[S.g];
    $('.bell').classList.toggle('read', S.read || (!sourceIssues().length && !data.alerts.length));
    $$('[data-period]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.period === S.n)));
    let top = S.page;
    while (parents[top]) top = parents[top];
    nav.innerHTML = NAV.map(
      ([id, label, i]) => `<button data-tab="${id}" ${id === top ? 'aria-current="page"' : ''}>${icon(i)}${label}</button>`,
    ).join('');
    const from = livePlot?.coords,
      hold = place();
    const same = view.dataset.page === S.page;
    livePlot = null;
    view.dataset.page = S.page;
    view.setAttribute('aria-label', names[S.page].endsWith(' details') ? names[S.page] : names[S.page] + ' details');
    view.innerHTML =
      (R.partial && ['ret', 'bench'].includes(S.page)
        ? surface(entry('Partial retention', '', 'Check coverage & sync status', 'sync', 'triangle-alert'))
        : '') +
      pages[S.page]() +
      (parents[S.page] ? '' : '<button data-top="1" class="jump-up">' + icon('arrow-up') + ' Back to top</button>');
    icons();
    drawPlot(from);
    if (S.page === 'bench') loadOther();
    if (portfolioPage && !overview) loadPortfolio();
    goTo(same ? hold : null);

    updateDepth();
    $('#ab-announcement').textContent = (portfolioPage ? 'Both games' : GAMES[S.g]) + ' · ' + names[S.page] + ' · ' +
      (portfolioPage ? STORES.all : STORES[S.p]) + ' · ' + S.n + ' days';
  }
  function changePage(id, tab = false) {
    const before = S.page;
    const push = reportPages.includes(id) && id !== before;
    if (push) save(false, place());
    if (!parents[before] && !(before === 'bench' && id === 'home' && !tab)) positions.set(before, place());
    if (tab || !parents[id]) stack.length = 0;
    else if (before !== id) stack.push({ page: before, snap: place() });
    if (id === 'sync') S.read = true;
    if (tab && id === before) {
      bringIntoView(0);
      return;
    }
    S.page = id;
    render();
    goTo(tab ? positions.get(id) : null);
    save(push);
  }
  app.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'retry' || b.id === 'refresh') {
      refresh(false, !!data);
      return;
    }
    if (!data) return;
    if (b.id === 'notify') {
      notify();
      return;
    }
    if (b.id === 'signout') {
      signOut();
      return;
    }
    const x = b.dataset;
    if (x.story || x.fold) {
      showStory(x.story || x.fold, e.detail === 0);
      return;
    }
    if (x.change === 'slice') {
      changeFeed('slice', x.value, e.detail === 0);
      return;
    }
    if (x.find) {
      if (x.find !== 'feed') {
        S.slice = 'all';
        S.card = x.find;
      } else S.card = '';
      if (S.page !== 'people') {
        changePage('people');
        jumpFeed(S.card);
      } else {
        render();
        jumpFeed('', true);
      }
      save();
      return;
    }
    if (x.top) {
      bringIntoView(0);
      return;
    }
    if (x.jump) {
      const target = document.getElementById(x.jump);
      if (target) bringIntoView(view.scrollTop + target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8);
      return;
    }
    if (x.open != null) {
      S.card = '';
      S.slice = 'all';
      S.d = 1;
      S.full = false;
      S.g = +x.open;
      S.v = 'all';
      forgetPositions();
      stack.length = 0;
      S.page = 'home';
      S.p = 'all';
      refresh();
      return;
    }
    if (x.back) {
      if (history.state?.linked && reportPages.includes(S.page)) return history.back();
      const last = stack.pop();
      S.page = last?.page || parents[S.page] || 'home';
      render();
      save();
      goTo(last?.snap);
      return;
    }

    if (x.go || x.tab || x.ret) {
      if (x.go === 'bench') S.bench = 'prior';
      if (x.ret || x.go === 'ret') {
        S.d = +x.ret || 1;
        S.full = false;
      }
      changePage(x.ret ? 'ret' : x.go || x.tab, !!x.tab);
      return;
    }
    if (x.period) {
      S.n = +x.period;
      forgetPositions();
      refresh();
      return;
    } else if (x.change) S[x.change] = x.value;
    else if (x.milestone) S.d = +x.milestone;
    else if (x.step) S.d = Math.min(30, Math.max(1, S.d + Number(x.step)));
    else if (x.scrub) S.full = !S.full;
    else if (x.prior) S.prior = !S.prior;
    else return;
    const keyboard = e.detail === 0,
      attrs = Object.entries(x);
    render();
    save();
    if (keyboard) {
      const btn = $$('button').find((el) => attrs.every(([k, v]) => el.dataset[k] === v));
      btn?.focus({ preventScroll: true });
    }
  });
  app.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.pick === 'order') {
      changeFeed('order', t.value, true);
      return;
    }
    const stay = atStories();
    if (t.id === 'game' || t.id === 'platform') {
      S.card = '';
      S.slice = 'all';
    }
    if (t.id === 'game') {
      S.g = +t.value;
      S.v = 'all';
      S.d = 1;
      S.full = false;
    } else if (t.id === 'platform') {
      S.p = t.value;
      S.v = 'all';
      if (S.p !== 'all') S.store = S.p;
      if ((S.page==='listing' && S.p==='android') || (S.page==='channel' && S.p==='ios')) S.page='people';
    } else if (t.dataset.pick) S[t.dataset.pick] = t.value;
    else if (t.classList.contains('scrub')) {
      save();
      return;
    } else return;
    forgetPositions();
    refresh(stay);
  });
  app.addEventListener('input', (e) => {
    if (!e.target.classList.contains('scrub')) return;
    S.d = +e.target.value;
    $('#ret-info').innerHTML = retInfo();
    $$('[data-milestone]').forEach((el) => el.setAttribute('aria-pressed', String(+el.dataset.milestone === S.d)));
    $$('[data-step]').forEach((el) => (el.disabled = +el.dataset.step === 1 ? S.d === 30 : S.d === 1));
    icons();
  });
  function setUpExport() {
    const $trigger = $('#md-trigger'),
      sheet = $('#ab-md'),
      m = (q) => sheet.querySelector('#md-' + q);
    const choices = [
      ['app', 'Entire app', 'files'],
      ['game', 'This game', 'gamepad-2'],
      ['page', 'This page', 'file-text'],
    ];
    const os = [
      ['all', 'Both'],
      ['ios', 'iOS'],
      ['android', 'Android'],
    ];
    const period = [
      [7, '7D'],
      [30, '30D'],
      [90, '90D'],
      [0, 'All 3'],
    ];
    const source = m('source'),
      controls = m('setup'),
      preview = m('preview'),
      dismiss = m('dismiss'),
      toggle = m('players'),
      message = m('msg');
    let opts,
      report,
      version = 0,
      previousFocus,
      picked = false,
      busy = false;
    function options(group, items) {
      return items
        .map(([k, l]) => `<button type="button" data-k="${group}" data-v="${k}" aria-pressed="false">${l}</button>`)
        .join('');
    }
    function pickGroup() {
      const titles = ['Both games · All pages', GAMES[S.g] + ' · All pages', S.page === 'portfolio' ? 'Both games · Portfolio' : GAMES[S.g] + ' · ' + names[S.page]];
      m('scopes').innerHTML = choices
        .map(
          ([id, label, ico], i) =>
            `<button class="md-option" type="button" data-k="scope" data-v="${id}" aria-pressed="false"><span class="md-badge">${icon(ico)}</span><span><b>${label}</b><small>${titles[i]}</small></span><span class="md-tick">${icon('check')}</span></button>`,
        )
        .join('');
      m('platform').innerHTML = options('system', os);
      m('days').innerHTML = options('days', period);
      icons();
    }
    function cleanStatus() {
      message.textContent = '';
      m('copy').querySelector('span').textContent = 'Copy Markdown';
      m('copy').classList.remove('done');
    }
    async function change() {
      version++;
      cleanStatus();
      const individual = opts.scope !== 'page' || ['people', 'today'].includes(S.page);
      const archiveOnly = opts.scope === 'page' && S.page === 'history';
      const portfolioOnly = opts.scope === 'page' && S.page === 'portfolio';
      const fixed = opts.scope === 'page' && ['history', 'today', 'launch', 'listing', ...reportPages].includes(S.page);
      if (portfolioOnly) opts.system = 'all';
      if (archiveOnly) opts.system = 'ios';
      if (fixed) opts.days = S.n;
      m('days').parentElement.hidden = fixed;
      m('line').hidden = !individual;
      toggle.checked = opts.records;
      sheet.querySelectorAll('[data-k]').forEach((b) => {
        b.setAttribute('aria-pressed', String(String(opts[b.dataset.k]) === b.dataset.v));
        b.disabled = b.dataset.k === 'system' && ((archiveOnly && b.dataset.v !== 'ios') || (portfolioOnly && b.dataset.v !== 'all'));
      });
      const generation = version;
      try {
        report = null;
        m('review').disabled = m('copy').disabled = m('save').disabled = true;
        m('size').textContent = 'Preparing…';
        m('record-count').textContent = 'Preparing report…';
        const output = await exportReport({ ...opts }, { ...S }, rawBody, slugs, () => generation !== version, overview);
        if (generation !== version) return;
        report = output;
        const desc =
          opts.records && individual
            ? counted(report.count, 'player') + ' · ' + num(report.events) + ' events'
            : 'Aggregate metrics only';
        m('record-count').textContent = desc;
        m('size').textContent = num(report.bytes / 1024, 1) + ' KB';
        m('filename').textContent = report.name;
        m('review').disabled = m('copy').disabled = m('save').disabled = false;
      } catch (e) {
        if (generation !== version) return;
        if (e instanceof Unauthorized) return expired();
        report = null;
        m('review').disabled = m('copy').disabled = m('save').disabled = true;
        message.textContent = 'Report unavailable. Try another selection.';
        console.error(e);
      }
    }
    function showPreview(show) {
      controls.hidden = show;
      preview.hidden = !show;
      m('back').hidden = !show;
      m('heading').textContent = show ? 'Markdown preview' : 'Export Markdown';
      sheet.classList.toggle('reading', show);
      if (show && report) {
        source.value = report.body;
        source.scrollTop = 0;
        source.scrollLeft = 0;
      }
    }
    function selectText() {
      source.focus({ preventScroll: true });
      source.select();
      source.setSelectionRange(0, source.value.length);
    }
    function open() {
      if (!sheet.hidden) return;
      previousFocus = document.activeElement;
      opts = { scope: 'app', system: 'all', days: S.n, records: true };
      picked = false;
      pickGroup();
      change();
      showPreview(false);
      sheet.hidden = false;
      $trigger.setAttribute('aria-expanded', 'true');
      for (const child of app.children) if (child !== sheet) child.inert = true;
      controls.scrollTop = 0;
      dismiss.focus({ preventScroll: true });
    }
    function close() {
      ++version;
      for (const child of app.children) if (child !== sheet) child.inert = false;
      sheet.hidden = true;
      $trigger.setAttribute('aria-expanded', 'false');
      source.value = '';
      report = null;
      (previousFocus?.isConnected && app.contains(previousFocus) ? previousFocus : $trigger).focus({ preventScroll: true });
    }
    async function copyReport() {
      if (!report || busy) return;
      cleanStatus();
      const op = ++version,
        value = report.body;
      busy = true;
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(value);
          copied = true;
        }
      } catch {}
      busy = false;
      if (op !== version || sheet.hidden) return;
      if (!copied) {
        const reading = !preview.hidden;
        showPreview(true);
        selectText();
        try {
          copied = document.execCommand('copy') === true;
        } catch {}
        if (copied && !reading) {
          showPreview(false);
          m('copy').focus({ preventScroll: true });
        }
      }
      if (copied) {
        m('copy').querySelector('span').textContent = 'Copied';
        m('copy').classList.add('done');
        message.textContent = 'Markdown copied. Ready to paste.';
        setTimeout(() => {
          if (op === version && !sheet.hidden && m('copy').classList.contains('done')) cleanStatus();
        }, 3200);
      } else {
        selectText();
        message.textContent = 'Clipboard blocked. Use Copy on the selected text.';
      }
    }
    function download() {
      if (!report) return;
      ++version;
      cleanStatus();
      const url = URL.createObjectURL(new Blob([report.body], { type: 'text/markdown;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = report.name;
      a.hidden = true;
      sheet.appendChild(a);
      try {
        a.click();
        message.textContent = 'Download requested · ' + m('size').textContent;
      } catch {
        showPreview(true);
        selectText();
        message.textContent = 'Save unavailable. Copy the selected Markdown.';
      } finally {
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    }
    sheet.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target === sheet) {
        close();
        return;
      }
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.k) {
        const k = b.dataset.k,
          v = b.dataset.v;
        if (k === 'scope' && !picked) opts.system = v === 'app' ? 'all' : S.p;
        if (k === 'system') picked = true;
        opts[k] = k === 'days' ? Number(v) : v;
        change();
        return;
      }
      if (b === dismiss) close();
      else if (b === m('copy')) copyReport();
      else if (b === m('save')) download();
      else if (b === m('review')) {
        cleanStatus();
        showPreview(true);
        m('back').focus({ preventScroll: true });
      } else if (b === m('back')) {
        cleanStatus();
        showPreview(false);
        m('review').focus({ preventScroll: true });
      } else if (b === m('select')) selectText();
    });
    sheet.addEventListener('change', (e) => {
      e.stopPropagation();
      if (e.target === toggle) {
        opts.records = toggle.checked;
        change();
      }
    });
    sheet.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (preview.hidden) close();
        else {
          cleanStatus();
          showPreview(false);
          m('review').focus();
        }
        return;
      }
      if (e.key !== 'Tab') return;
      const visible = [...sheet.querySelectorAll('button:not(:disabled),textarea,input')].filter((x) => x.offsetHeight > 0);
      if (e.shiftKey && document.activeElement === visible[0]) {
        e.preventDefault();
        visible.at(-1).focus();
      } else if (!e.shiftKey && document.activeElement === visible.at(-1)) {
        e.preventDefault();
        visible[0].focus();
      }
    });
    $trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      open();
    });
    return () => { if (!sheet.hidden) close(); };
  }
  const closeExport = setUpExport();

  const observer = new ResizeObserver(() => drawPlot());
  observer.observe(view);
  icons();
  refresh();
  return {
    restore(route) {
      if (!data?.extras?.analysis || !$('#ab-md').hidden || route.slug !== slugs[S.g] ||
          route.platform !== S.p || route.days !== S.n || app.hasAttribute('aria-busy')) return false;
      const saved = history.state;
      S.page = Object.hasOwn(pages, saved?.page) ? saved.page : route.page;
      stack.splice(0, stack.length, ...(saved?.stack || []));
      render();
      goTo(saved?.snap);
      return true;
    },
    refresh: () => {
      if ($('#ab-md').hidden && data && !app.hasAttribute('aria-busy')) refresh(false, true);
    },
    close: () => {
      seqNo++;
      stopCalendar();
      clearTimeout(retryTimer);
      closeExport();
      observer.disconnect();
      document.documentElement.classList.remove('portable');
    },
  };
}
