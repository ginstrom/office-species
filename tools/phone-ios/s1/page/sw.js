// S1's service worker. iOS shows the declarative message without it; this is for
// a system that hands the push to the page instead, and for the tap.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let n = {};
  try { n = event.data.json().notification ?? {}; } catch { /* shown anyway: iOS drops a subscription that stays silent */ }
  event.waitUntil(self.registration.showNotification(n.title ?? 'Office Species', {
    body: n.body, tag: n.tag, lang: n.lang, data: { navigate: n.navigate }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.navigate ?? '/#/open/test';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(([open]) => {
    if (!open) return self.clients.openWindow(url);
    open.postMessage({ open: url });
    return open.focus();
  }));
});
