/**
 * Starts the old phone web page: its connection, UI, and static SW. THIS PAGE CAN NO LONGER PAIR. A computer takes only
 * phones with hardware keys, which a page hasn't got, so it reads no code and opens no link. It stays as the model for
 * the native app's screens until native-18 deletes it.
 */
import { createRoot } from 'react-dom/client';
import { PhoneAlerts } from './alerts';
import { App } from './App';
import { PhoneCommands } from '../shared/phoneClient/commands';
import { PhoneConnection, type SocketLike } from '../shared/phoneClient/connection';
import { speak, startI18n } from './i18n';
import { platform } from './platform';
import { dropSubscription } from './platform/browser';
import { badgeFor } from '../shared/phoneClient/model';
import { createStorage } from './storage';
import './phone.css';

declare const __RELAY_ORIGIN__: string;

const storage = createStorage();

const connection = new PhoneConnection({
  socket: (url, protocols) => new WebSocket(url, protocols) as unknown as SocketLike,
  fetch: (input, init) => fetch(input, init),
  clock: { now: Date.now, setTimeout: (cb, ms) => window.setTimeout(cb, ms), clearTimeout: (id) => window.clearTimeout(id as number) },
  storage,
  // A web page has no hardware keys, so it can't pair or connect.
  keys: {
    create: () => Promise.reject(new Error('no hardware keys')),
    signIdentity: () => Promise.reject(new Error('no hardware keys')),
    remove: () => Promise.resolve()
  },
  relayOrigin: __RELAY_ORIGIN__ || 'https://relay.officespecies.com',
  kind: platform.kind,
  defaultLang: navigator.language,
  isOnline: () => navigator.onLine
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

let alertsOptInPref: boolean | undefined;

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
  unsubscribe: dropSubscription,
  prefs: {
    get: () => alertsOptInPref,
    set: (optIn) => {
      alertsOptInPref = optIn;
      void storage.savePrefs({ alertsOptIn: optIn }).catch(() => {});
    }
  }
});

async function start(): Promise<void> {
  await startI18n();
  const prefs = await storage.loadPrefs().catch(() => ({} as { alertsOptIn?: boolean }));
  alertsOptInPref = prefs.alertsOptIn;
  alerts.syncOfferPref(prefs.alertsOptIn);
  // Before it connects, so that the first thing the office hears is right.
  connection.front(document.visibilityState === 'visible');
  await connection.start();
  await speak(connection.view().lang);
  createRoot(document.getElementById('root')!).render(<App connection={connection} commands={commands} alerts={alerts} />);
  platform.onFront((visible) => { connection.front(visible); alerts.front(visible); });
  window.addEventListener('online', () => connection.online());
  window.addEventListener('offline', () => connection.offline());
  connection.subscribe(() => {
    const count = badgeFor(connection.view());
    if (count !== null) platform.setBadge(count);
  });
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
