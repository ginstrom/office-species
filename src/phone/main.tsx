/** Starts the hosted phone PWA: strips any QR fragment first, then starts connection, UI, and static SW. */
import { createRoot } from 'react-dom/client';
import { PhoneAlerts } from './alerts';
import { App } from './App';
import { PhoneCommands } from '../shared/phoneClient/commands';
import {
  captureAndStripInvitation,
  deriveRelayOrigin,
  PhoneConnection,
  type SocketLike
} from '../shared/phoneClient/connection';
import { speak, startI18n } from './i18n';
import { platform } from './platform';
import { dropSubscription } from './platform/browser';
import { mayPair } from './mayPair';
import { badgeFor } from '../shared/phoneClient/model';
import { createStorage } from './storage';
import './phone.css';

declare const __RELAY_ORIGIN__: string | undefined;

const RELOADED = 'phone-reloaded';

const isLocalhost =
  location.protocol === 'http:' &&
  (location.hostname === '127.0.0.1' || location.hostname === 'localhost');

// Strip any QR invitation fragment from browser history BEFORE any network request (`X1`, `C-LOGGING`).
const captured = captureAndStripInvitation(
  location.href,
  (cleanPath) => history.replaceState(null, '', cleanPath),
  { allowInsecureLocalhost: isLocalhost }
);

const relayOrigin = deriveRelayOrigin(
  location.origin,
  typeof __RELAY_ORIGIN__ === 'string' ? __RELAY_ORIGIN__ : undefined
);

const storage = createStorage();

const connection = new PhoneConnection({
  socket: (url, protocols) => new WebSocket(url, protocols) as unknown as SocketLike,
  fetch: (input, init) => fetch(input, init),
  clock: { now: Date.now, setTimeout: (cb, ms) => window.setTimeout(cb, ms), clearTimeout: (id) => window.clearTimeout(id as number) },
  storage,
  origin: location.origin,
  relayOrigin,
  kind: platform.kind,
  defaultLang: navigator.language,
  allowInsecureLocalhost: isLocalhost,
  isOnline: () => navigator.onLine,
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
  const canPair = mayPair(platform.install());
  // Before it connects, so that the first thing the office hears is right.
  connection.front(document.visibilityState === 'visible');
  await connection.start({
    invitation: canPair ? captured.invitation : null,
    invitationError: canPair ? captured.error : null
  });
  await speak(connection.view().lang);
  createRoot(document.getElementById('root')!).render(<App connection={connection} commands={commands} alerts={alerts} />);
  platform.onFront((visible) => { connection.front(visible); alerts.front(visible); });
  window.addEventListener('online', () => connection.online());
  window.addEventListener('offline', () => connection.offline());
  window.addEventListener('hashchange', () => {
    const next = captureAndStripInvitation(
      location.href,
      (cleanPath) => history.replaceState(null, '', cleanPath),
      { allowInsecureLocalhost: isLocalhost }
    );
    if (!next.hadFragment || !mayPair(platform.install())) return;
    connection.stageInvitation(next.invitation, next.error);
  });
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
