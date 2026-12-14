// The dashboard's service worker: it shows the pushes the server sends
// (server/notify.js) and opens the dashboard when one is tapped. It keeps
// nothing offline: every number comes fresh from /api.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function localURL(value) {
  try {
    if (typeof value === 'string' && value.startsWith('/') && new URL(value, self.location.origin).origin === self.location.origin) return value;
  } catch { /* use home */ }
  return '/';
}

self.addEventListener('push', (event) => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { m = { body: event.data?.text() || '' }; }
  if (!m || typeof m !== 'object') m = {};
  const url = localURL(m.url);
  // The game's own App Store icon as the picture, so the game is plain at a glance; the dashboard's otherwise.
  const icon = typeof m.icon === 'string' && /^https:\/\/[a-z0-9.-]+\.mzstatic\.com\//.test(m.icon) ? m.icon : '/icon-192.png';
  event.waitUntil(self.registration.showNotification(m.title || 'Abyssol', {
    body: m.body || '', tag: m.tag || undefined, renotify: !!m.tag,
    icon, badge: '/badge-96.png', data: { url }, timestamp: Date.now(),
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(localURL(event.notification.data?.url), self.location.origin).href;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of open) {
      if (new URL(c.url).origin !== self.location.origin) continue;
      try {
        if (c.url !== url && (!c.navigate || !await c.navigate(url))) continue;
        await c.focus();
        return;
      } catch { /* try another open window */ }
    }
    await self.clients.openWindow(url);
  })());
});

// A browser that renews a subscription by itself tells the server the new one.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const previous = event.oldSubscription;
    if (!previous?.endpoint) return;
    const info = await fetch('/api/push?endpoint=' + encodeURIComponent(previous.endpoint), { credentials: 'same-origin' });
    if (!info.ok) return;
    const { device } = await info.json();
    if (!Array.isArray(device?.kinds)) return; // already turned off or signed out
    const key = previous.options?.applicationServerKey;
    if (!event.newSubscription && !key) return;
    const sub = event.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const saved = await fetch('/api/push', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), kinds: device.kinds }) });
    if (saved.ok && sub.endpoint !== previous.endpoint) await fetch('/api/push', { method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: previous.endpoint }) });
  })().catch(() => {}));
});
