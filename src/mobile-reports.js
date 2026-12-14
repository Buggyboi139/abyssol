// Render the same escaped snapshots as the rest of the dashboard. The diagnostic
// window is set by the sync and is independent of the dashboard's range picker.
import { focusPages, slugs } from './routes.js';
import { changeMd } from './markdown.js';

export function mobileReports(ui) {
  const { surface, barhead, entry, mini, detail, figs, info, foot, product, pending, badge,
    pct, num, fmt, time, clock, date, span, counted, stores } = ui;
  const rows = (list, draw) => (list || []).map(draw).join('');
  const players = (n) => counted(n, 'player');
  const change = (d) => d ? changeMd(d) + ' vs prior' : '';
  const empty = (section) => surface(pending(section?.empty?.badge || 'No snapshot yet'));
  const period = (d) => d?.from && d.to ? span(d.from, d.to) : d?.window_days ? d.window_days + 'D snapshot' : '';
  const platform = (p) => stores[p] || p || 'Unknown platform';
  const source = (d) => surface(
    barhead('PostHog', period(d)) +
    info((d?.window_days ? d.window_days + '-day snapshot · ' : '') + clock(d?.as_of)) +
    (d?.prev_to ? info('Compared with the ' + d.window_days + ' days through ' + date(d.prev_to)) : '') +
    (d?.truncated ? info('Partial snapshot · row limit reached') : ''),
  );

  function checkout(d, selection, store, range) {
    const s = d?.store;
    const steps = Object.fromEntries((store?.steps || []).map(x => [x.key, x.count]));
    const current = store?.steps?.length ? surface(
      barhead(platform(selection), range) +
      figs([['Errors', num(steps.Error || 0)], ['Price taps', num(steps.Tap || 0)], ['Not ready', num(steps.NotReady || 0)]]) +
      (store.errors?.length ? detail('Products with errors',
        rows(store.errors, r => mini(r.key, num(r.value))), num(steps.Error)) : '') +
      (store.not_ready?.length ? detail('Why the store wasn’t ready',
        rows(store.not_ready, r => mini(r.key, num(r.value))), num(steps.NotReady)) : '') +
      info('PostHog · including today')
    ) : surface(barhead(platform(selection), range) + pending('No checkout events reported for this selection'));
    if (!s || s.empty) return current + empty(s);
    const sh = s.shortage;
    const all = s.both_platforms ? info('Both platforms · totals and checkout steps') : '';
    const sku = (r, reason) => detail(
      '<b>' + r.sku + '</b>',
      [reason, platform(r.platform), r.version && 'v' + r.version, players(r.players),
        r.sheet_secs_p50 != null && 'Median sheet time ' + time(r.sheet_secs_p50)].filter(Boolean).join(' · '),
      counted(r.n, 'event'),
    );
    return current + (
      surface(
        barhead('Checkout errors', period(d)) + all +
        figs([['Error rate', pct(s.error_rate)], ['Errors', num(s.errors)], ['Price taps', num(s.attempts)]]) +
        (s.delta_error ? foot('Error rate', change(s.delta_error)) : '') +
        (s.attempts ? '' : info('No price taps recorded for this window.')) +
        detail('Checkout steps', rows(s.steps, x => mini(x.label, num(x.count))), num(s.bought) + ' bought'),
      ) +
      surface(
        barhead('Failure reasons', platform(selection)) +
        (rows(s.reasons, r => mini(r.code || 'Unknown', num(r.n),
          r.kind === 'not_ready' ? 'Store not ready' : 'Checkout error', players(r.players))) ||
          pending('No failure reasons recorded for this selection')) +
        (s.unknown_reasons ? info('The game sent no reason for these checkout errors.') : ''),
      ) +
      surface(
        barhead('Errors by product', platform(selection)) +
        (rows(s.error_rows, r => sku(r, r.reason || 'Unknown reason')) || pending('No product errors recorded for this selection')),
      ) +
      (s.not_ready?.length ? surface(barhead('Store not ready', platform(selection)) +
        rows(s.not_ready, r => sku(r, r.why))) : '') +
      (sh?.n ? surface(
        barhead('Short of currency', 'Both platforms') +
        figs([['Times short', num(sh.n)], ['Tapped price', num(sh.then_tapped)], ['Bought', num(sh.then_bought)]], true) +
        detail('Where it happened', rows(sh.from, x => mini(x.key, num(x.n))) +
          mini('Median shortfall', num(sh.short_p50)) + mini('Left without buying', num(sh.left_unbought?.n)), players(sh.players)),
      ) : '') + source(d)
    );
  }

  function alerts(data) {
    const status = { no_snapshot: 'No snapshot yet', unavailable: 'Snapshot unavailable', not_live: 'Not monitored yet' };
    return rows(data.alerts, a => entry(a.title || a.kind, badge(a.severity),
      [platform(a.platform), a.body, a.held && 'Waiting for more data'].filter(Boolean).join(' · '),
      Object.hasOwn(focusPages, a.focus) ? focusPages[a.focus] : '')) ||
      pending(status[data.alerts_status] || (data.alerts_status === 'ok' ? 'No open regressions' : 'Awaiting checks'));
  }

  function diagnostics(data) {
    const d = data.extras.diagnostics;
    return surface(barhead('Regressions', period(d)) + alerts(data)) +
      surface(
        entry('Checkout errors', pct(d?.store?.error_rate), 'Errors per price tap · ' + (d?.store?.both_platforms ? 'Both platforms' : platform(data.platform)), 'checkout') +
        entry('Load time', time(d?.load?.first?.p90), 'First launch · P90', 'loads') +
        entry('Graphics health', pct(d?.gfx?.loss_rate), 'Losses while loading or playing', 'graphics') +
        entry('First steps', '', 'Device and version breakdown', 'breakdown'),
      ) + source(d);
  }

  function breakdown(d) {
    const f = d?.funnel;
    if (!f || f.empty) return empty(f);
    return surface(
      barhead('First ' + num(f.first_secs / 60) + ' minutes', period(d)) +
      info('Share of new players who reached each step during their first minutes of play.') +
      rows(f.classes, c => detail(c.label, rows(c.steps, x =>
        product(x.label, num(x.players) + ' · ' + pct(x.share), x.share) + (x.delta ? info(change(x.delta)) : '')), players(c.n))),
    ) + surface(
      barhead('Starting version') +
      (rows(f.versions, v => detail(platform(v.platform) + ' · v' + v.version,
        rows(v.shares, (x, i) => product(f.labels[i], pct(x), x)), players(v.n))) || pending('No version data yet')),
    ) + (f.stuck?.n ? surface(barhead('Asked for help', players(f.stuck.players)) +
      rows(f.stuck.areas, a => mini(a.area, num(a.n)))) : '') + source(d);
  }

  function loads(d) {
    const l = d?.load;
    if (!l || l.empty) return empty(l);
    const sample = (x) => x ? [num(x.n) + ' launches', 'P50 ' + time(x.p50), 'P75 ' + time(x.p75),
      'P90 ' + time(x.p90), change(x.delta)].filter(Boolean).join(' · ') : 'No launches';
    const quit = l.startup_deaths;
    return surface(
      barhead('Launch time', period(d)) +
      detail('First launch', sample(l.first), 'P90 ' + time(l.first?.p90)) +
      detail('Repeat launch', sample(l.repeat), 'P90 ' + time(l.repeat?.p90)) +
      (l.outliers ? info(counted(l.outliers, 'load') + ' outside 0–600 seconds excluded') : ''),
    ) + surface(
      barhead('Launch issues', 'Both platforms') +
      mini('Quit while loading', num(quit.n), players(quit.players), [pct(quit.rate), change(quit.delta)].filter(Boolean).join(' · ')) +
      mini('Stopped while loading', num(l.stopped.n), players(l.stopped.players)) +
      mini('Did not start', num(l.no_start.n), players(l.no_start.players)),
    ) + surface(
      barhead('Slowest devices', 'P90') +
      (rows(l.slowest, x => detail(x.device, sample(x) + ' · ' + players(x.players), time(x.p90))) ||
        pending('No device has three loads in this window.')),
    ) + (l.versions?.length ? surface(barhead('By version') + rows(l.versions, v =>
      detail('v' + v.version, 'First · ' + sample(v.first) + '<br>Repeat · ' + sample(v.repeat)))) : '') + source(d);
  }

  function graphics(d) {
    const g = d?.gfx;
    if (!g || g.empty) return empty(g);
    return surface(
      barhead('Graphics losses', period(d)) + info('Both platforms · losses, quits and Lite mode') +
      mini('In play or loading', pct(g.loss_rate), num(g.front) + ' in ' + num(g.launches) + ' launches', change(g.delta_loss)) +
      mini('In background', num(g.lost.background.n), players(g.lost.background.players)) +
      mini('Quit during play', num(g.midplay_deaths.n), players(g.midplay_deaths.players)) +
      rows(g.lite, l => detail('Lite ' + l.level, num(l.by_model) + ' by model · ' + num(l.after_loss) + ' after a loss' +
        (l.sticky == null ? '' : '<br>' + pct(l.sticky) + ' still on Lite · ' + l.launches_lite + ' of ' + l.launches_after + ' launches'), players(l.players))),
    ) + surface(
      barhead('Graphics by device') +
      (rows(g.levels, x => detail(x.device, rows(x.levels, l => mini('Level ' + l.level, players(l.players))) +
        (x.flagship ? info('Flagship device') : ''), players(x.players))) || pending('No device breakdown yet')) +
      rows(g.flagships_low, x => mini(x.device, num(x.at_level_1), 'Flagship at level 1', num(x.auto) + ' on Auto')),
    ) + (g.by_version?.length ? surface(barhead('Losses by version') + rows(g.by_version, x =>
      mini('v' + x.version, pct(x.rate), x.play + ' in play · ' + x.loading + ' loading', num(x.launches) + ' launches'))) : '') +
      source(d);
  }

  function portfolio(o) {
    const r = o.revenue_by_game;
    const metric = x => mini(x.label, fmt(x.value, x.format), '', change(x.delta));
    return surface(barhead('Portfolio totals', span(o.from, o.to)) + rows(o.totals, metric)) +
      rows(o.games.filter(g => slugs.includes(g.game.slug)), g => {
        const id = slugs.indexOf(g.game.slug);
        return surface(
          barhead(g.game.name, g.state_label) +
          rows(g.alerts, a => entry(a.title, badge(a.severity), a.body)) +
          (g.has_data ? rows(g.kpis, metric) : pending('No live data yet')) +
          detail('Source status', rows(g.sync, s => mini(s.label, s.word, clock(s.last_ok), s.message))) +
          (id >= 0 ? '<button class="textbtn" data-open="' + id + '">Open ' + g.game.name + '</button>' : ''),
        );
      }) +
      surface(barhead('Daily revenue') + (r.dates?.length ? rows([...r.dates].reverse(), (day, i) => detail(date(day),
        rows(r.series, s => mini(s.label, fmt(s.values?.[r.dates.length - i - 1], 'usd'))), 'By game')) :
        pending(r.empty?.badge || 'No sales data yet')));
  }
  return { checkout, diagnostics, breakdown, loads, graphics, portfolio, alerts };
}
