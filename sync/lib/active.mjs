// Each input row is one distinct PostHog ID. Its last event on each platform
// answers every rolling range without summing DAUs or losing cross-store players.
import { RANGES, addDays } from './util.mjs';
import { dayStart } from '../../server/zone.js';
import { ms } from './players.mjs';

export function activeWindows(rows, { today, zone, now, platforms }) {
  const ranges = {}, coverage = {};
  for (const [key, n] of Object.entries({ ...RANGES, '28d': 28 })) {
    const from = addDays(today, 1 - n), start = dayStart(from, zone);
    const sample = () => ({ from, to: today, observed: 0, without_start: 0, excluded: 0, reasons: {}, pending: 0, versions: [] });
    const buckets = Object.fromEntries(['all', ...platforms].map(p => [p, sample()]));
    for (const row of rows) {
      const active = platforms.filter(p => {
        const last = ms(row['last_' + p]);
        return last >= start && last <= now;
      });
      if (!active.length) continue;
      for (const p of ['all', ...active]) {
        const b = buckets[p];
        b.observed++;
        if (row.reason !== 'player') {
          b.excluded++;
          b.reasons[row.reason] = (b.reasons[row.reason] || 0) + 1;
          if (row.reason === 'unlisted') {
            b.pending++;
            const version = row.platform + ' ' + row.version;
            if (!b.versions.includes(version)) b.versions.push(version);
          }
        } else if (!row.started) b.without_start++;
      }
    }
    ranges[key] = Object.fromEntries(Object.entries(buckets).map(([p, b]) => [p, b.observed - b.excluded]));
    coverage[key] = buckets;
  }
  return { today, as_of: new Date(now).toISOString(), zone, ranges, coverage };
}
