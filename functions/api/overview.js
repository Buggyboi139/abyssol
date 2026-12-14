// GET /api/overview?range=7d|30d|90d: every game side by side, each live one with its regressions.
import { db, diagnosticsOf } from '../../server/db.js';
import { json } from '../../server/http.js';
import { RANGES, addDays, rangeDates, buildOverview } from '../../server/metrics.js';

export async function onRequestGet({ request, env }) {
  const q = new URL(request.url).searchParams;
  const range = Object.hasOwn(RANGES, q.get('range')) ? q.get('range') : '30d';
  const { from, to } = rangeDates(range);
  const store = db(env);
  const [raw, prior] = await Promise.all([
    store.rpc('dashboard_overview', { p_from: from, p_to: to }),
    store.rpc('dashboard_overview', { p_from: addDays(to, -2 * RANGES[range]), p_to: addDays(from, -1) }),
  ]);
  await Promise.all((raw.games || []).filter(r => r?.game?.status === 'live').map(async r => {
    r.previous = prior?.games?.find(p => p?.game?.slug === r.game.slug);
    r.stores = await Promise.all(['ios', 'android'].map(p =>
      store.rpc('dashboard_game', { p_slug: r.game.slug, p_platform: p, p_from: from, p_to: to })));
  }));
  // Regressions only exist for a live platform, so only a game with one needs its snapshots read.
  const live = (raw?.games || []).map((g) => g?.game).filter((g) => g && ['ios', 'android'].some((p) => g.config?.platforms?.[p]?.status === 'live'));
  const diagnostics = Object.fromEntries(await Promise.all(live.map(async (g) => [g.slug, await diagnosticsOf(store, g.slug)])));
  return json(buildOverview(raw || { from, to, games: [] }, { range, diagnostics }));
}
