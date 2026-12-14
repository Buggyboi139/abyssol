// Only dated observations take part. A reported zero is different from a missing row.
const dateAt = (d, delta) => new Date(Date.parse(d) + delta * 86400000).toISOString().slice(0, 10);
const sequence = (end, n) => Array.from({ length: n }, (_, i) => dateAt(end, i + 1 - n));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const fields = {
  a: 'posthog.dau',
  fresh: 'posthog.new_users',
  secs: 'posthog.play_secs',
  sessions: 'posthog.sessions',
  r: 'revenuecat.revenue',
  net: 'revenuecat.proceeds',
  tx: 'revenuecat.transactions',
  buyers: 'revenuecat.buyers',
  last: 'revenuecat.active_customers',
  rcNew: 'revenuecat.new_customers',
  returning: 'revenuecat.returning_customers',
  searchViews: 'apple.page_views_search_unique',
  searchShows: 'apple.impressions_search_unique',
  impressions: 'apple.impressions_unique',
  views: 'apple.page_views_unique',
  downloads: 'apple.an_downloads',
  direct: 'apple.an_downloads_direct',
  repeat: 'apple.an_redownloads',
  visits: 'google.store_visitors',
  acquisitions: 'google.store_acquisitions',
};

// Each store's lag is independent. Fill only after its last report and never with a combined customer count.
export function installSeries(raw) {
  const sources =
    raw.stores ||
    (raw.platform === 'all'
      ? ['ios', 'android']
          .filter((p) => raw.game.config?.platforms?.[p]?.status === 'live')
          .map((p) => ({ ...raw, platform: p }))
      : [raw]);
  const maps = sources.flatMap((s) => {
    const p = s.platform || 'all';
    const keys = p === 'ios' ? ['apple.downloads', 'apple.an_downloads'] : p === 'android' ? ['google.installs'] : [];
    if (!keys.length || (s.game.config?.platforms?.[p]?.status && s.game.config.platforms[p].status !== 'live')) return [];
    const read = (k) => new Map([...(s.life?.[k] || []), ...(s.series?.[k] || [])]);
    const store = new Map(keys.reverse().flatMap((k) => [...read(k)]));
    return [
      {
        store,
        last: [...store.keys()].sort().at(-1),
        launch: s.game.config?.platforms?.[p]?.launched,
        rc: s.platform !== raw.platform && !raw.stores && sources.length > 1 ? new Map() : read('revenuecat.new_customers'),
        ph: s.platform !== raw.platform && !raw.stores && sources.length > 1 ? new Map() : read('posthog.new_users'),
      },
    ];
  });
  if (!maps.length) return null;
  return (d) => {
    let official = 0,
      estimate = 0,
      pending = false,
      live = 0;
    for (const m of maps) {
      if (m.launch && d < m.launch) continue;
      live++;
      if (m.store.has(d)) official += m.store.get(d);
      else {
        const x = !m.last || d > m.last ? (m.rc.get(d) ?? m.ph.get(d)) : null;
        if (x == null) return { total: null, official, estimate, partial: true };
        estimate += x;
        pending = true;
      }
    }
    return { total: live ? official + estimate : null, official, estimate, pending };
  };
}

export function measure(rows, key, denominator = null, average = false) {
  const used = rows.filter(
    (x) =>
      Number.isFinite(x[key]) && (!denominator || (Number.isFinite(x[denominator]) && (x[denominator] > 0 || x[key] === 0))),
  );
  const top = sum(used.map((x) => x[key])),
    bottom = denominator ? sum(used.map((x) => x[denominator])) : average ? used.length : 1;
  return {
    value: used.length && bottom > 0 ? top / bottom : null,
    numerator: used.length ? top : null,
    denominator: denominator || average ? bottom : null,
    days: used.length,
    expected: rows.length,
  };
}

export function windows(raw, n, launch, installs) {
  const prior = raw.previous?.series || {};
  const series = Object.fromEntries(
    Object.entries(fields).map(([id, k]) => [id, new Map([...(prior[k] || []), ...(raw.series?.[k] || [])])]),
  );
  const useTotalViews = !series.views.size,
    useTotalShows = !series.impressions.size;
  const all = (k) => new Map([...(prior[k] || []), ...(raw.series?.[k] || [])]);
  if (useTotalViews) series.views = all('apple.page_views');
  if (useTotalShows) series.impressions = all('apple.impressions');
  const totalSearch = !series.searchShows.size || !series.searchViews.size;
  if (totalSearch) {
    series.searchShows = all('apple.impressions_search');
    series.searchViews = all('apple.page_views_search');
  }
  const active = [...series.a.values()].some((x) => x > 0) || raw.facts?.['posthog.cohorts']?.value?.players?.length;
  const daily = (d) => {
    const x = { date: d };
    for (const [k, m] of Object.entries(series)) x[k] = m.get(d) ?? null;
    const useRC = (!active || x.a == null) && x.last != null;
    x.source = useRC ? 'RevenueCat' : x.a != null ? 'PostHog' : null;
    x.ph = x.a;
    if (useRC) {
      x.a = x.last;
      x.fresh = x.rcNew;
    }
    x.back =
      useRC && x.returning != null ? x.returning : x.fresh != null && x.a != null && x.a >= x.fresh ? x.a - x.fresh : null;
    const count = installs?.(d);
    x.i = count ? count.total : (x.rcNew ?? x.fresh);
    x.estimated = count ? !!count.pending : x.i != null;
    x.page = x.downloads != null && x.direct != null && x.direct <= x.downloads ? x.downloads - x.direct : null;
    x.allDownloads = x.downloads != null && x.repeat != null ? x.downloads + x.repeat : null;
    return x;
  };
  const period = (end) => {
    const dates = sequence(end, n),
      rows = dates.filter((d) => !launch || d >= launch).map(daily);
    const stats = { a: measure(rows, 'a', null, true) };
    for (const key of [
      'i',
      'fresh',
      'back',
      'r',
      'net',
      'tx',
      'sessions',
      'direct',
      'views',
      'downloads',
      'impressions',
      'visits',
      'acquisitions',
    ])
      stats[key] = measure(rows, key);
    for (const [key, top, bottom] of [
      ['playtime', 'secs', 'ph'],
      ['arpdau', 'r', 'ph'],
      ['daily_buyer_ratio', 'buyers', 'ph'],
      ['purchases_per_dau', 'tx', 'ph'],
      ['purchases_per_daily_buyer', 'tx', 'buyers'],
      ['purchase_value_daily', 'r', 'tx'],
      ['returning', 'back', 'a'],
      ['store_conversion', 'allDownloads', 'impressions'],
      ['page_to_download', 'downloads', 'views'],
      ['pageOnly', 'page', 'views'],
      ['search', 'searchViews', 'searchShows'],
      ['listing', 'acquisitions', 'visits'],
    ])
      stats[key] = measure(rows, top, bottom);
    const perDay = rows.filter((x) => x.ph > 0 && x.secs != null).map((x) => x.secs / x.ph);
    stats.playtime.dailyMean = perDay.length ? sum(perDay) / perDay.length : null;
    const sources = [...new Set(rows.map((x) => x.source).filter(Boolean))];
    return { from: dates[0], to: end, rows, stats, sources, estimated: rows.filter((x) => x.estimated).length };
  };
  const current = period(dateAt(raw.to, -1)),
    previous = period(dateAt(raw.to, -n - 1));
  for (const [key, metric] of Object.entries(current.stats)) {
    const old = previous.stats[key];
    const stable =
      !['a', 'fresh', 'back', 'returning'].includes(key) ||
      (current.sources.length === 1 && previous.sources.length === 1 && current.sources[0] === previous.sources[0]);
    metric.comparable =
      stable && metric.days === n && old.days === n && (key !== 'i' || !(current.estimated + previous.estimated));
  }
  return { current, previous, useTotalViews, useTotalShows, totalSearch, today: daily(raw.to), launch };
}

// Use the existing read-only database function. Its "prev" object has no daily
// values, so get the preceding dates explicitly. No migration or client SQL.
export async function readGame(store, slug, platform, from, to) {
  const get = (p, a, b) => store.rpc('dashboard_game', { p_slug: slug, p_platform: p, p_from: a, p_to: b });
  const n = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const [raw, previous, ...stores] = await Promise.all([
    get(platform, from, to),
    get(platform, dateAt(to, -2 * n), dateAt(from, -1)),
    ...(platform === 'all' ? ['ios', 'android'].map((p) => get(p, from, to)) : []),
  ]);
  if (raw) {
    raw.previous = previous;
    if (stores.every(Boolean) && stores.length) raw.stores = stores;
  }
  return raw;
}
