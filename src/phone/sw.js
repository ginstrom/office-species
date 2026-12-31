// Static-asset-only Service Worker (`C-STORAGE`). Caches only hashed build files listed in `FILES` and never
// caches WebSocket traffic, `/v1/*` relay responses, or office views.
// Rollback: deploying a prior build emits a new `CACHE` name; `install` calls `skipWaiting()` and `activate` deletes
// every other cache key and calls `clients.claim()`, immediately taking control.
const CACHE = __CACHE__;
const FILES = __FILES__;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || !FILES.includes(url.pathname)) return;
  event.respondWith((async () => {
    const network = fetch(event.request).then(async (answer) => {
      if (answer.ok) await (await caches.open(CACHE)).put(url.pathname, answer.clone());
      return answer;
    });
    // A network that drops what is sent to it takes minutes to fail: the copy doesn't wait for that.
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, 3000); }).then(() => caches.match(url.pathname));
    try {
      return (await Promise.race([network, late])) ?? (await network);
    } catch {
      return (await caches.match(url.pathname)) ?? Response.error();
    } finally {
      clearTimeout(timer);
    }
  })());
});

// ── Alerts ───────────────────────────────────────────────────────────────────
// The push is in the declarative format, which an iPhone may show by itself. A copy has the same tag, so it
// replaces the first without a sound.

self.addEventListener('push', (event) => {
  let message;
  try { message = event.data.json(); } catch { /* shown all the same: the browser insists */ }
  const shown = message?.notification ?? {};
  const badge = message?.app_badge;
  const set = typeof badge !== 'number' ? null : badge > 0 ? self.navigator.setAppBadge?.(badge) : self.navigator.clearAppBadge?.();
  event.waitUntil(Promise.all([
    self.registration.showNotification(shown.title ?? 'Office Species', {
      body: shown.body ?? '', tag: shown.tag, lang: shown.lang, icon: '/icon.png', data: { navigate: shown.navigate }
    }),
    // A badge that can't be set is no reason to stop.
    set?.catch(() => {})
  ]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let to = '#/';
  try {
    const url = new URL(event.notification.data?.navigate ?? event.notification.navigate, location.origin);
    if (url.origin === location.origin && url.hash.startsWith('#/open/')) to = url.hash;
  } catch { /* home, then */ }
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async ([open]) => {
    if (!open) return self.clients.openWindow(`/${to}`);
    open.postMessage({ open: to });
    await open.focus().catch(() => {});
  }));
});
