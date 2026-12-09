// The change from the period before, shared by the KPI cards (metrics.js) and the diagnostics panels
// (diagnostics.js) without either importing the other.

/**
 * The change from the period before. A count changes by a percentage, a rate by
 * percentage points. `good` says whether the direction is the one you want.
 */
export function change(cur, prev, ok = true, { pp = false, upGood = true } = {}) {
  if (cur == null || prev == null || !ok) return null;
  let value;
  if (pp) value = (cur - prev) * 100;
  else if (prev === 0) return cur === 0 ? { value: 0, unit: 'pct', dir: 0, good: null } : { value: null, unit: 'new', dir: 1, good: upGood };
  else value = ((cur - prev) / Math.abs(prev)) * 100;
  const dir = Math.abs(value) < 0.05 ? 0 : value > 0 ? 1 : -1;
  return { value, unit: pp ? 'pp' : 'pct', dir, good: dir === 0 ? null : (dir > 0) === upGood };
}
