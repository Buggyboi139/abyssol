// The diagnostics grid (load time, graphics health, the first minutes, store friction) and the regressions panels.
// main.js owns the page's building blocks and passes them in as `kit` (as it does for the notifications dialog), so
// this module never imports the entry module. Every panel knows its Markdown, from the same pure builders the
// Copy digest button uses (markdown.js), and every panel draws an empty state when its section isn't there.
import { fmt, ago } from './format.js';
import { groupedSideBars, sideBars, colorOf, SERIES } from './charts.js';
import { blocks, alertsMd, loadParts, gfxParts, funnelParts, storeParts, diagTitle, windowWords } from './markdown.js';

const SEV = { critical: ['Critical', 'bad', 'cross'], warn: ['Warning', 'warn', 'alert'] };
const PLAT = { all: 'Both platforms', ios: 'iOS', android: 'Android' };
const int = (v) => fmt(v, 'int'), secs = (v) => fmt(v, 'secs'), pct = (v) => fmt(v, 'pct');
const plural = (n, one, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`;
const SOURCE = 'PostHog, the hourly diagnostics snapshot';

/** Scrolls to a diagnostics panel by its section name (load, gfx, funnel, store), or to the grid. */
export function showDiagnostics(focus) {
  const el = document.getElementById(focus ? `diag-${focus}` : 'diagnostics');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return !!el;
}

/** A tile: a label, a figure, and under it its change against the window before and a line of detail. */
const tileOf = (kit, label, value, sub, chip) => kit.h('div', { class: 'tstat' },
  kit.h('div', { class: 'stat-label' }, label), kit.h('div', { class: 'stat-value' }, value),
  (chip || sub) && kit.h('div', { class: 'stat-sub' }, chip, chip && sub ? ' ' : null, sub));

function alertRow(a, kit, prefix = '') {
  const { h, tag } = kit, [word, tone, mark] = SEV[a.severity] || SEV.warn;
  return h('li', { class: `alert-row sev-${a.severity}` },
    tag(word, tone, mark),
    h('div', { class: 'alert-text' }, h('div', { class: 'alert-title' }, prefix, a.title), h('div', { class: 'alert-body' }, `${PLAT[a.platform] || a.platform} · ${a.body}`)),
    !prefix && h('button', { class: 'ghost small', type: 'button', onclick: () => showDiagnostics(a.focus) }, 'Show'));
}

const ABOUT_ALERTS = (kit) => [
  kit.say('Each row is a number that got worse: the last 14 days against the 14 days before, or the players on the newest version against the one before. A rule fires only on a minimum sample, and recovers on a lower threshold than it fires on.'),
  kit.say('The same rows reach the phone under Regressions in the bell, once when one starts and once when it ends.'),
];

/** A game's regressions, at the top of its page. Only drawn when there are some. */
export function alertsPanel(alerts, kit) {
  const { h, info, panelHead, tag, withMd } = kit, n = alerts.length, critical = alerts.filter((a) => a.severity === 'critical').length;
  const about = info('Regressions', ABOUT_ALERTS(kit));
  return withMd(h('section', { class: 'panel wide alerts', id: 'alerts' },
    panelHead(plural(n, 'regression'), about, critical > 0 && tag(`${critical} critical`, 'bad', 'cross')),
    h('ul', { class: 'alert-list' }, alerts.map((a) => alertRow(a, kit)))), () => blocks('## Regressions', alertsMd(alerts)));
}

/** Every game's regressions on the overview, each row under its game's name. Only drawn when there are some. */
export function overviewAlertsPanel(games, kit) {
  const { h, info, panelHead, withMd } = kit, withAlerts = games.filter((g) => g.alerts?.length);
  if (!withAlerts.length) return null;
  const n = withAlerts.reduce((a, g) => a + g.alerts.length, 0);
  return withMd(h('section', { class: 'panel alerts', id: 'alerts' },
    panelHead(plural(n, 'regression'), info('Regressions', ABOUT_ALERTS(kit))),
    h('ul', { class: 'alert-list' }, withAlerts.flatMap((g) => g.alerts.map((a) => alertRow(a, kit, h('b', null, `${g.game.name}: `)))))),
  () => blocks('## Regressions', withAlerts.map((g) => [`### ${g.game.name}`, alertsMd(g.alerts)])));
}

function loadPanel(L, kit, d) {
  const { h, say, fact, panel, chartBox, delta, caption } = kit, title = diagTitle('load', L);
  if (L.empty) return panel({ title, empty: L.empty });
  const parts = loadParts(L), W = d.window_days, sd = L.startup_deaths;
  const sub = (x) => (x ? `p50 ${secs(x.p50)} · ${plural(x.n, 'launch', 'launches')}` : 'None in the window');
  const rows = L.slowest;
  return panel({
    title, source: SOURCE, items: rows.length ? [{ label: 'p50', color: SERIES[0] }, { label: 'p90', color: SERIES[1] }] : null,
    about: [fact('Window', windowWords(d)), say('First is a player\'s first launch; repeat is every launch after it. p90 is the time nine launches in ten beat.'),
      say('A load over ten minutes is left out of the percentiles: the app sat in the background before it showed.'), L.both_platforms && say('Stopped, did not start and quit while loading are counted over both platforms.')],
    extra: () => parts.md, table: parts.table ? () => parts.table : null,
    body: () => [
      h('div', { class: 'tstats' },
        tileOf(kit, 'First launch p90', secs(L.first?.p90), sub(L.first), L.first && delta(L.first.delta, W)),
        tileOf(kit, 'Repeat launch p90', secs(L.repeat?.p90), sub(L.repeat), L.repeat && delta(L.repeat.delta, W)),
        tileOf(kit, 'Quit while loading', sd.rate == null ? int(sd.n) : pct(sd.rate), sd.rate == null ? `${plural(sd.players, 'player')}` : `${int(sd.n)} of ${int(sd.launches ?? 0)} launches`, delta(sd.delta, W)),
        tileOf(kit, 'Stopped while loading', int(L.stopped.n), plural(L.stopped.players, 'player')),
        tileOf(kit, 'Did not start', int(L.no_start.n), plural(L.no_start.players, 'player'))),
      rows.length
        ? [caption('Slowest devices'), chartBox(rows.length * (2 * 14 + 12) + 18, 'Slowest devices, median and p90 load', (cv) => groupedSideBars(cv, {
          labels: rows.map((r) => r.device), series: [{ label: 'p50', values: rows.map((r) => r.p50), color: SERIES[0] }, { label: 'p90', values: rows.map((r) => r.p90), color: SERIES[1] }],
          text: (i, s) => secs(s ? rows[i].p90 : rows[i].p50), tip: (i, s) => `${secs(s ? rows[i].p90 : rows[i].p50)} · ${plural(rows[i].n, 'load')}, ${plural(rows[i].players, 'player')}`,
        }))]
        : h('p', { class: 'diag-note' }, 'No device has three loads in the window yet.'),
    ],
  });
}

function gfxPanel(G, kit, d) {
  const { h, say, fact, panel, chartBox, delta, caption, pills, tag } = kit, title = diagTitle('gfx', G);
  if (G.empty) return panel({ title, empty: G.empty });
  const parts = gfxParts(G), W = d.window_days, devices = G.levels.slice(0, 8);
  return panel({
    title, source: SOURCE,
    about: [fact('Window', windowWords(d)), say('A context loss in front (in play or while loading) is one the player sees: the game reloads. One in the background is usually the system taking the memory back.'),
      say('Lite 1 follows one loss, Lite 2 two in a row; "by device model" started on Lite with no loss. Stuck is the share of launches since that still came up on Lite.'),
      say('A flagship at level 1 with nothing capping it is Auto settling there on its own.'), G.both_platforms && say('Losses, Lite and quits in play are counted over both platforms; the devices are this platform\'s.')],
    extra: () => parts.md, table: parts.table ? () => parts.table : null,
    body: () => [
      h('div', { class: 'tstats' },
        tileOf(kit, 'Lost in play or loading', G.loss_rate == null ? int(G.front) : pct(G.loss_rate), G.loss_rate == null ? 'No launches counted' : `${int(G.front)} of ${int(G.launches)} launches`, delta(G.delta_loss, W)),
        tileOf(kit, 'Lost in the background', int(G.lost.background.n), plural(G.lost.background.players, 'player')),
        G.lite.map((l) => tileOf(kit, `Lite ${l.level}`, int(l.players), `${int(l.by_model)} by model · ${int(l.after_loss)} after a loss`)),
        G.lite.filter((l) => l.sticky != null).map((l) => tileOf(kit, `Lite ${l.level} stuck`, pct(l.sticky), `${int(l.launches_lite)} of ${int(l.launches_after)} launches since`)),
        tileOf(kit, 'Quit in play', int(G.midplay_deaths.n), plural(G.midplay_deaths.players, 'player'))),
      G.flagships_low.length ? h('div', { class: 'pgroups' }, pills('Flagships at level 1', G.flagships_low.map((r) => tag(`${r.device} · ${int(r.at_level_1)} of ${int(r.players)}${r.auto > 0 ? `, ${int(r.auto)} by Auto` : ''}`, 'warn', 'alert')))) : null,
      devices.length
        ? [caption('Graphics level by device, players'), chartBox(devices.length * 28 + 18, 'Players by device and where their graphics settled', (cv) => sideBars(cv, {
          labels: devices.map((r) => r.device), values: devices.map((r) => r.players),
          text: (i) => `${int(devices[i].players)} · mostly L${devices[i].most ?? '?'}${devices[i].at_level_1 ? ` · ${int(devices[i].at_level_1)} at L1` : ''}`,
          tip: (i) => [`${plural(devices[i].players, 'player')}`, ...devices[i].levels.map((x) => `Level ${x.level}: ${int(x.players)}`), ...(devices[i].flagship ? ['Flagship'] : [])],
          color: SERIES[2],
        }))]
        : null,
    ],
  });
}

function funnelPanel(F, kit, d) {
  const { h, say, fact, panel, chartBox, pills, tag } = kit, title = diagTitle('funnel', F);
  if (F.empty) return panel({ title, wide: true, empty: F.empty });
  const parts = funnelParts(F), shown = F.classes.slice(0, SERIES.length), color = (c, i) => colorOf(c, i);
  return panel({
    title, wide: true, source: SOURCE, items: shown.map((c, i) => ({ label: `${c.label} · n ${int(c.n)}`, color: color(c, i) })),
    about: [fact('Window', windowWords(d)), say(`A cohort: the players whose first launch fell in the window, at least 15 minutes ago. A bar is the share of them who reached the step within their first ${Math.round(F.first_secs / 60)} minutes of play, so it never passes 100%.`),
      F.classes.length > shown.length && say(`The chart shows the first ${shown.length} groups; the table has all ${F.classes.length}.`)],
    extra: () => parts.md, table: () => parts.table,
    body: () => [
      chartBox(F.keys.length * (shown.length * 14 + 12) + 18, `Share of new players who reached each step within ${Math.round(F.first_secs / 60)} minutes`, (cv) => groupedSideBars(cv, {
        labels: F.labels, series: shown.map((c, i) => ({ id: c.id, label: c.label, values: c.steps.map((s) => s.share), color: color(c, i) })), max: 1,
        text: (i, s) => pct(shown[s].steps[i].share),
        tip: (i, s) => { const x = shown[s].steps[i]; return `${int(x.players)} of ${int(shown[s].n)} · ${pct(x.share)}${x.of_prev != null ? ` · ${pct(x.of_prev)} of the step before` : ''}`; },
      })),
      F.stuck?.areas.length ? h('div', { class: 'pgroups' }, pills('Asked for help', F.stuck.areas.map((a) => h('span', { class: 'tag' }, h('b', null, a.area), ` ×${int(a.n)}`)))) : null,
      F.classes.some((c) => c.steps.some((s) => s.delta?.good === false && Math.abs(s.delta.value) >= 5))
        ? h('div', { class: 'pgroups' }, pills('Down 5 points or more', F.classes.flatMap((c) => c.steps.filter((s) => s.delta?.good === false && Math.abs(s.delta.value) >= 5).map((s) => tag(`${c.label} · ${s.label} −${Math.abs(s.delta.value).toFixed(1)} pp`, 'warn', 'down')))))
        : null,
    ],
  });
}

function storePanel(S, kit, d) {
  const { h, say, fact, panel, chartBox, delta, caption, pills } = kit, title = diagTitle('store', S);
  if (S.empty) return panel({ title, wide: true, empty: S.empty });
  const parts = storeParts(S), W = d.window_days, reasons = S.reasons, sh = S.shortage;
  return panel({
    title, wide: true, source: SOURCE,
    about: [fact('Window', windowWords(d)), say('The error rate is store errors over price taps. A reason comes from the game: Store:NotReady names one, a store error doesn\'t yet.'),
      sh && say(`Short of currency counts ${sh.event || 'the shortage event'}: the player opened the shop for something they couldn't afford.`), S.both_platforms && say('The funnel and the shortage are counted over both platforms; the errors are this platform\'s.')],
    extra: () => parts.md, table: parts.table ? () => parts.table : null,
    body: () => [
      h('div', { class: 'tstats' },
        tileOf(kit, 'Error rate', S.error_rate == null ? '—' : pct(S.error_rate), `${int(S.errors)} errors in ${int(S.attempts)} taps`, delta(S.delta_error, W)),
        tileOf(kit, 'Bought', int(S.bought), S.attempts ? `${pct(S.bought / S.attempts)} of taps` : null),
        tileOf(kit, 'Store not ready', int(S.not_ready_n), S.not_ready.length ? `${S.not_ready.length} ${S.not_ready.length === 1 ? 'product' : 'products'}` : null),
        sh?.n > 0 && tileOf(kit, 'Short of currency', int(sh.n), `${int(sh.then_tapped)} then tapped · ${int(sh.then_bought)} bought`)),
      S.unknown_reasons && h('p', { class: 'diag-note' }, 'The games send no reason with a store error yet, so every error reads as unknown.'),
      reasons.length
        ? [caption('Why it failed'), chartBox(reasons.length * 28 + 18, 'Store failures by reason', (cv) => sideBars(cv, {
          labels: reasons.map((r) => (r.kind === 'not_ready' ? `${r.code} (not ready)` : r.code)), values: reasons.map((r) => r.n),
          text: (i) => `${int(reasons[i].n)} · ${plural(reasons[i].players, 'player')}`, tip: (i) => [`${plural(reasons[i].n, 'time')}`, plural(reasons[i].players, 'player')], color: SERIES[3],
        }))]
        : null,
      sh?.from?.length ? h('div', { class: 'pgroups' }, pills('Short, opened from', sh.from.map((x) => h('span', { class: 'tag' }, h('b', null, x.key), ` ×${int(x.n)}`)))) : null,
    ],
  });
}

/**
 * The diagnostics grid for one game and platform. `d` is the body's extras.diagnostics. Each panel carries an id
 * (diag-load, diag-gfx, diag-funnel, diag-store) for the regressions' Show buttons and a notification's link.
 */
export function diagnosticsGrid(d, kit) {
  const { h, tag, withMd } = kit;
  const head = withMd(h('div', { class: 'grid-title' },
    h('h2', null, 'Diagnostics'), h('span', { class: 'grid-sub' }, windowWords(d), d.as_of ? ` · snapshot ${ago(d.as_of)}` : ''),
    d.truncated && tag('Row limit hit: some players missing', 'warn', 'alert')), () => blocks('## Diagnostics', `_${windowWords(d)}._`));
  const ids = [['diag-load', loadPanel(d.load, kit, d)], ['diag-gfx', gfxPanel(d.gfx, kit, d)], ['diag-funnel', funnelPanel(d.funnel, kit, d)], ['diag-store', storePanel(d.store, kit, d)]];
  for (const [id, el] of ids) el.id = id;
  return h('div', { class: 'grid diagnostics', id: 'diagnostics' }, head, ids.map(([, el]) => el));
}
