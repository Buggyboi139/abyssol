// The central Supabase database, through its REST API. The service role key
// stays on the server: only Pages Functions import this file.
import config from '../config/games.json';
import { ApiError } from './http.js';
import { windowOf } from './diagnostics.js';

export function db(env, fetchImpl = fetch) {
  const url = String(env?.SUPABASE_URL || '').replace(/\/+$/, ''), key = env?.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new ApiError(503, 'not_configured', 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set');
  return {
    /** Calls a database function and returns its JSON result. `quiet` leaves a 404 (a function not migrated yet) out of the log. */
    async rpc(fn, args = {}, { quiet = false } = {}) {
      let res;
      try {
        res = await fetchImpl(`${url}/rest/v1/rpc/${fn}`, {
          method: 'POST', body: JSON.stringify(args),
          headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        });
      } catch { throw new ApiError(502, 'database_unreachable'); }
      if (!res.ok) {
        // The database's own message goes to the Functions log, never to the browser.
        const text = (await res.text()).slice(0, 300);
        if (!(quiet && res.status === 404)) console.error(`database ${fn} ${res.status}: ${text}`);
        throw new ApiError(502, res.status === 404 ? 'database_not_migrated' : 'database_error');
      }
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    },
  };
}

/**
 * A game's diagnostics snapshots (dashboard_diagnostics: this window's sections, and under `prev` the ones a window
 * before), null when there are none to read (the migration isn't applied yet), or { unavailable: true } when the call
 * failed, so the page can say the regressions weren't checked rather than that there are none. A page never fails
 * for them; the panels draw their empty states. The window is the one the sync writes (config/games.json).
 */
export async function diagnosticsOf(store, slug, windowDays = windowOf((config.games || []).find((g) => g.slug === slug))) {
  try {
    const d = await store.rpc('dashboard_diagnostics', { p_slug: slug, p_window: windowDays }, { quiet: true });
    return d && typeof d === 'object' && !Array.isArray(d) ? d : null;
  } catch (e) { return e?.code === 'database_not_migrated' ? null : { unavailable: true }; }
}
