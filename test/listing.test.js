import { test, expect } from 'bun:test';
import { onSale, newestVersion } from '../sync/sources/listing.mjs';

const game = { slug: 'g', platforms: { ios: { app_store_id: '1' } }, storefronts: ['us'] };
const ctxWith = (lookupVersion, factVersion) => ({
  cache: new Map(),
  fact: async (k) => (k === 'listing.ios' && factVersion ? { version: factVersion } : null),
  fetchImpl: async () => new Response(JSON.stringify({ results: lookupVersion ? [{ version: lookupVersion }] : [] }), { headers: { 'content-type': 'application/json' } }),
});

test('newestVersion picks the newest release number and skips the rest', () => {
  expect(newestVersion('1.3.9', '1.3.10', null, '1.0-x')).toBe('1.3.10');
  expect(newestVersion(null, undefined)).toBe(null);
});

test('the version on sale never goes back past what the last listing pull found', async () => {
  expect(await onSale(ctxWith('1.3.9', '1.3.10'), game, 'ios')).toBe('1.3.10'); // a stale lookup after a release
  expect(await onSale(ctxWith('1.3.11', '1.3.10'), game, 'ios')).toBe('1.3.11'); // a new release before the next listing pull
  expect(await onSale(ctxWith(null, '1.3.10'), game, 'ios')).toBe('1.3.10');
  expect(await onSale(ctxWith('1.3.10', null), game, 'ios')).toBe('1.3.10');
  expect(await onSale(ctxWith('1.3.10', '1.3.10'), game, 'android')).toBe(null);
});

test('a stale lookup never lends its release date to the newer version kept from the last pull', async () => {
  const at = (results, last) => ({
    game: { slug: 'g', platforms: { ios: { app_store_id: '1' } }, storefronts: ['us'] }, env: {}, platforms: ['ios'], today: '2026-12-08',
    now: Date.parse('2026-12-08T12:00:00Z'), cache: new Map(), pause: 0, fact: async (k) => (k === 'listing.ios' ? last : null),
    fetchImpl: async () => new Response(JSON.stringify({ results }), { headers: { 'content-type': 'application/json' } }),
  });
  const stale = { version: '1.3.13', currentVersionReleaseDate: '2026-12-05T15:05:04Z', userRatingCount: 5, averageUserRating: 4.5 };
  const listed = async (ctx) => (await import('../sync/sources/listing.mjs')).run(ctx).then((r) => r.facts.find((f) => f.key === 'listing.ios').value);
  // 1.3.14 went on sale on Dec 8; the storefront still answers 1.3.13, released Dec 5.
  const kept = await listed(at([stale], { version: '1.3.14', version_released: '2026-12-08T02:00:00Z', counts: { us: 5 } }));
  expect([kept.version, kept.version_released]).toEqual(['1.3.14', '2026-12-08T02:00:00Z']);
  // A last pull with no time for its version: the version stays, with no time rather than another's.
  const bare = await listed(at([stale], { version: '1.3.14', counts: { us: 5 } }));
  expect([bare.version, bare.version_released]).toEqual(['1.3.14', null]);
  // The lookup caught up: its own version and date.
  const fresh = await listed(at([{ ...stale, version: '1.3.14', currentVersionReleaseDate: '2026-12-08T02:00:00Z' }], { version: '1.3.13', version_released: '2026-12-05T15:05:04Z', counts: { us: 5 } }));
  expect([fresh.version, fresh.version_released]).toEqual(['1.3.14', '2026-12-08T02:00:00Z']);
});
