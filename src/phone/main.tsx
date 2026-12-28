/** Starts the phone app: the connection, then the screens, then the service worker. */
import { createRoot } from 'react-dom/client';
import { PhoneAlerts } from './alerts';
import { App } from './App';
import { PhoneCommands } from './commands';
import { PhoneConnection, type SocketLike } from './connection';
import { speak, startI18n } from './i18n';
import { platform } from './platform';
import { dropSubscription } from './platform/browser';
import { badgeFor, mayPair } from './model';
import { pairCodeIn } from './routes';
import { createStorage } from './storage';
import './phone.css';

const RELOADED = 'phone-reloaded';

const connection = new PhoneConnection({
  socket: (url) => new WebSocket(url) as unknown as SocketLike,
  clock: { now: Date.now, setTimeout: (cb, ms) => window.setTimeout(cb, ms), clearTimeout: (id) => window.clearTimeout(id as number) },
  storage: createStorage(),
  origin: location.origin,
  kind: platform.kind,
  subtle: crypto.subtle,
  reload: {
    once() {
      // Without a place to note it, reloading could go on for ever.
      try {
        if (sessionStorage.getItem(RELOADED)) return false;
        sessionStorage.setItem(RELOADED, '1');
      } catch {
        return false;
      }
      location.reload();
      return true;
    },
    done() {
      try { sessionStorage.removeItem(RELOADED); } catch { /* nothing was noted */ }
    }
  }
});

const commands = new PhoneCommands({
  connection,
  now: Date.now,
  newId: () => crypto.randomUUID(),
  // Asked for at each use: a browser may refuse even the looking at it.
  tab: {
    getItem: (key) => sessionStorage.getItem(key),
    setItem: (key, value) => sessionStorage.setItem(key, value),
    removeItem: (key) => sessionStorage.removeItem(key)
  }
});

const alerts = new PhoneAlerts({
  connection,
  platform,
  clock: { setTimeout: (cb, ms) => window.setTimeout(cb, ms), clearTimeout: (id) => window.clearTimeout(id as number) },
  visible: () => document.visibilityState === 'visible',
  // The app is on screen and shows what still applies, so what was shown on the lock screen has done its work.
  clear() {
    void navigator.serviceWorker?.ready
      .then((registration) => registration.getNotifications())
      .then((shown) => { for (const notification of shown) notification.close(); })
      .catch(() => {});
  },
  unsubscribe: dropSubscription
});

/** The code leaves the address and the history as soon as it is read. */
function takeCode(): string | null {
  if (!location.hash.startsWith('#/pair')) return null;
  const code = pairCodeIn(location.hash);
  history.replaceState(null, '', `${location.pathname}#/`);
  return mayPair(platform.install()) ? code : null;
}

async function start(): Promise<void> {
  const code = takeCode();
  await startI18n();
  // Before it connects, so that the first thing the office hears is right.
  connection.front(document.visibilityState === 'visible');
  await connection.start();
  // With nothing saved there's no office to say which language: the default.
  await speak(connection.view().lang);
  createRoot(document.getElementById('root')!).render(<App connection={connection} commands={commands} alerts={alerts} />);
  platform.onFront((visible) => { connection.front(visible); alerts.front(visible); });
  window.addEventListener('online', () => connection.online());
  window.addEventListener('offline', () => connection.offline());
  window.addEventListener('hashchange', () => {
    const next = takeCode();
    if (next) void connection.pair(next);
  });
  connection.subscribe(() => {
    const count = badgeFor(connection.view());
    if (count !== null) platform.setBadge(count);
  });
  if (code) await connection.pair(code);
}

void start();
// An alert tapped while the app is open: the service worker says where to go.
navigator.serviceWorker?.addEventListener('message', (event) => {
  const to = (event.data as { open?: unknown } | null)?.open;
  if (typeof to === 'string' && to.startsWith('#/open/')) location.hash = to;
});
navigator.serviceWorker?.startMessages();
// Keeps the app's own files for when the office can't be reached. It works without one.
void navigator.serviceWorker?.register('/sw.js').catch(() => {});
