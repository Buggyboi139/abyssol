// Who is a player, what they play on, and the arithmetic the sync's PostHog steps share. Pure: no network.
// The exact-day cohorts (sync/sources/posthog.mjs) and the diagnostics (sync/sources/posthog_diag.mjs) both
// decide who counts with verdict(), so the two never disagree.

export const vparts = (v) => String(v || '').split('.').map((x) => parseInt(x, 10) || 0);
export const vcmp = (a, b) => { const x = vparts(a), y = vparts(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
export const platformOf = (raw) => { const s = String(raw || '').toLowerCase(); return /^(ios|iphone|ipad)/.test(s) ? 'ios' : /^android/.test(s) ? 'android' : 'other'; };
// Android emulators, Google's pre-launch report devices, and Apple's synthetic iPhone99.* devices.
export const EMULATOR = /sdk_gphone|google_sdk|emulator|generic_x86|HPE device|\biPhone99[.,]/i;
/**
 * A ClickHouse or ISO time as ms since the epoch. A time that names its zone (Z, +00:00, -06:00, -0600) keeps it;
 * only a time with no zone is read as UTC. NaN for none.
 */
export const ms = (v) => {
  if (v == null || v === '') return NaN;
  if (typeof v === 'number') return v;
  const s = String(v).trim().replace(' ', 'T');
  const m = /^(.*?)(Z|[+-]\d\d(?::?\d\d)?)$/i.exec(s);
  // A date alone (2026-12-08) has no time to zone: it's already read as UTC.
  if (!m || !/T\d/.test(m[1])) return Date.parse(/T\d/.test(s) ? `${s}Z` : s);
  const zone = m[2].toUpperCase() === 'Z' ? 'Z' : m[2].length === 3 ? `${m[2]}:00` : m[2].includes(':') ? m[2] : `${m[2].slice(0, 3)}:${m[2].slice(3)}`;
  return Date.parse(`${m[1]}${zone}`);
};
/** A property as PostHog's toString gives it, with its empty and null spellings as ''. */
export const clean = (v) => (v == null || v === 'null' || v === 'None' ? '' : String(v));

/** The platform a row is on: its own platform property (iPadOS is iOS), else an iPad's web view (it says Mac OS X), else its OS. */
export function platformFrom(raw, os = '') {
  const p = platformOf(raw);
  if (p !== 'other') return p;
  const o = String(os || '').toLowerCase();
  return o === 'mac os x' ? 'ios' : platformOf(o);
}

/**
 * 'player', or why not: 'listed' (the owner's devices), 'emulator', 'review' (a reviewers' city, or a start before
 * the version went on sale), 'unlisted' (a version config/games.json has no on-sale time for and that is newer than
 * every one listed, or older than every one listed). With nothing listed for the platform, everyone is a player.
 * `x`: { id, platform, version, t0 (ms of the first launch), ua, city }.
 */
export function verdict(x, { listed = new Set(), onSale = {}, cities = {} } = {}) {
  if (listed.has(String(x.id))) return 'listed';
  if (EMULATOR.test(String(x.ua || '')) || EMULATOR.test(String(x.model || ''))) return 'emulator';
  if ((cities[x.platform] || []).includes(String(x.city || ''))) return 'review';
  const sale = onSale[x.platform] || {}, known = Object.keys(sale), v = x.version || '';
  if (sale[v]) return x.t0 < Date.parse(sale[v]) ? 'review' : 'player';
  if (v && known.length && (known.every((k) => vcmp(v, k) > 0) || known.every((k) => vcmp(v, k) < 0))) return 'unlisted';
  return 'player';
}

/** '810x1080_2' from 'Device:Screen:810x1080_2' (the game's `@` reaches PostHog as `_`), or ''. */
export const screenOf = (event) => /^Device:Screen:(\d+x\d+(?:_[\d.]+)?)/.exec(String(event || ''))?.[1] || '';

/** 'iPhone99.7' from 'Device:Model:iPhone99.7', or ''. */
export const modelOf = (event) => /^Device:Model:(.+)/.exec(String(event || ''))?.[1] || '';

/**
 * iphone | ipad | android: the classes the diagnostics split by. A row that says it is an iPad (its platform
 * property, its OS or its model, `hints`) is one. Otherwise an iPad's web view calls itself a Mac, so on iOS the
 * screen decides (a short side of 700 CSS px or more), and with no screen a Mac OS is an iPad.
 */
export function classOf(platform, screen = '', os = '', ...hints) {
  if (platform === 'android') return 'android';
  if ([os, ...hints].some((h) => /ipad/i.test(String(h || '')))) return 'ipad';
  const m = /^(\d+)x(\d+)/.exec(String(screen || '')), short = m ? Math.min(+m[1], +m[2]) : 0;
  return short >= 700 || (!short && /mac os x/i.test(String(os || ''))) ? 'ipad' : 'iphone';
}

/** A device's label: the model the game sends, else the user agent's model on Android, else its screen class. */
export function deviceOf({ platform, model, ua, screen }) {
  if (clean(model)) return String(model);
  if (platform === 'android') {
    const m = /Android [\d.]+; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(String(ua || ''));
    if (m && m[1].trim() !== 'K') return m[1].trim();
  }
  return screen || platform;
}

/** The q-th quantile (0 to 1) of some numbers, as ClickHouse's quantileExact picks it; null for none. */
export function quantile(xs, q) {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null;
}

/** Seconds as the diagnostics carry them: one decimal, null for none. */
export const secs = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
