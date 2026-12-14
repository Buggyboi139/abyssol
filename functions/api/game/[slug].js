import { readGame } from '../../../server/windows.js';
// GET /api/game/:slug?range=7d|30d|90d&platform=all|ios|android: one game, with its diagnostics (the 14-day
// snapshots) and the regressions they show. Without the snapshots the page still answers, with empty panels.
import { db, diagnosticsOf } from '../../../server/db.js';
import { json } from '../../../server/http.js';
import { RANGES, PLATFORMS, rangeDates, buildGame } from '../../../server/metrics.js';

export async function onRequestGet({ request, env, params }) {
  const slug = String(params.slug || '');
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) return json({ error: 'not_found' }, 404);
  const q = new URL(request.url).searchParams;
  const range = Object.hasOwn(RANGES, q.get('range')) ? q.get('range') : '30d';
  const platform = PLATFORMS.includes(q.get('platform')) ? q.get('platform') : 'all';
  const { from, to } = rangeDates(range);
  const store = db(env);
  const [raw, diagnostics] = await Promise.all([
    readGame(store, slug, platform, from, to),
    diagnosticsOf(store, slug),
  ]);
  if (!raw) return json({ error: 'not_found' }, 404);
  return json(buildGame(raw, { range, diagnostics, version: (q.get("version") || "").slice(0, 80) }));
}
