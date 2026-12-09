// GET /api/overview?range=7d|30d|90d: every game side by side, each live one with its regressions.
import { db, diagnosticsOf } from '../../server/db.js';
import { json } from '../../server/http.js';
import { RANGES, rangeDates, buildOverview } from '../../server/metrics.js';

export async function onRequestGet({ request, env }) {
  const q = new URL(request.url).searchParams;
  const range = RANGES[q.get('range')] ? q.get('range') : '30d';
  const { from, to } = rangeDates(range);
  const store = db(env);
  const raw = await store.rpc('dashboard_overview', { p_from: from, p_to: to });
  // Regressions only exist for a live platform, so only a game with one needs its snapshots read.
  const live = (raw?.games || []).map((g) => g?.game).filter((g) => g && ['ios', 'android'].some((p) => g.config?.platforms?.[p]?.status === 'live'));
  const diagnostics = Object.fromEntries(await Promise.all(live.map(async (g) => [g.slug, await diagnosticsOf(store, g.slug)])));
  return json(buildOverview(raw || { from, to, games: [] }, { range, diagnostics }));
}
