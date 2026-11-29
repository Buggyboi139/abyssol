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
