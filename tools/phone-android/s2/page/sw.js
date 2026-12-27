// S2's service worker: shows each alert, and says where a tap on it landed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let n = {};
  try { n = event.data.json(); } catch { /* shown anyway: Chrome drops a subscription that stays silent */ }
  event.waitUntil(self.registration.showNotification(n.title ?? 'Office Species', { body: n.body, tag: n.tag, lang: 'ja', icon: '/icon-192.png' }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(([open]) => {
    if (!open) return self.clients.openWindow('/#/tap/closed');
    open.postMessage({ tapped: 'open' });
    return open.focus();
  }));
});
