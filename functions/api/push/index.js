// /api/push: this device's notifications. The middleware has checked the session.
//   GET    ?endpoint=<url>   the public key, and what this device gets (null if nothing)
//   POST   {subscription, kinds, device}   turn on, or change what it gets
//   DELETE {endpoint}        turn off
import { db } from '../../../server/db.js';
import { json, ApiError } from '../../../server/http.js';
import { vapidOf, pushHostOk } from '../../../server/webpush.js';
import { KINDS, standingIn } from '../../../server/notify.js';

const ENDPOINT = /^https:\/\/[^\s/]+\/\S{1,1800}$/, KEY = /^[A-Za-z0-9_-]{16,120}$/;
const kindsOf = (v) => (Array.isArray(v) ? v.filter((k) => KINDS.some(([id]) => id === k)) : null);

async function bodyOf(request) {
  try { return await request.json(); } catch { throw new ApiError(400, 'bad_request'); }
}

export async function onRequestGet({ request, env }) {
  const vapid = vapidOf(env), endpoint = new URL(request.url).searchParams.get('endpoint') || '';
  const device = vapid && ENDPOINT.test(endpoint) ? await db(env).rpc('dashboard_push_device', { p_endpoint: endpoint }) : null;
  const recent = vapid ? await db(env).rpc('dashboard_push_recent', { p_limit: 12 }) : [];
  // Older installations deliver regressions under the sync subscription.
  // Offer only settings this database can persist, matching the sender.
  const combined = vapid && (await standingIn(db(env), [{ kind: 'alerts' }])).has('alerts');
  const kinds = KINDS.filter(([id]) => !combined || id !== 'alerts').map(([id, label, about]) =>
    combined && id === 'sync' ? { id, label: 'Sync problems & regressions', about: 'Source failures, game performance regressions and recoveries.' } : { id, label, about });
  return json({ configured: !!vapid, publicKey: vapid?.publicKey || null, device, recent, kinds });
}

export async function onRequestPost({ request, env }) {
  if (!vapidOf(env)) throw new ApiError(503, 'push_not_configured');
  const b = await bodyOf(request), s = b?.subscription;
  // Only a browser's push service is kept: the sync and the server send to every endpoint kept here.
  if (!s || !ENDPOINT.test(s.endpoint || '') || !pushHostOk(s.endpoint, env) || !KEY.test(s.keys?.p256dh || '') || !KEY.test(s.keys?.auth || '')) throw new ApiError(400, 'bad_subscription');
  const device = await db(env).rpc('dashboard_push_subscribe', {
    p_endpoint: s.endpoint, p_p256dh: s.keys.p256dh, p_auth: s.keys.auth,
    p_kinds: kindsOf(b.kinds), p_device: typeof b.device === 'string' ? b.device.slice(0, 80) : null,
  });
  return json({ ok: true, device });
}

export async function onRequestDelete({ request, env }) {
  const b = await bodyOf(request);
  if (!ENDPOINT.test(b?.endpoint || '')) throw new ApiError(400, 'bad_subscription');
  await db(env).rpc('dashboard_push_forget', { p_endpoints: [b.endpoint] });
  return json({ ok: true });
}
