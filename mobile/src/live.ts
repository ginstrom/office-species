/** The app's one connection to the computer, made of this phone's own parts, and how it follows the app to the back and front. */
import { AppState, Platform, type AppStateStatus } from 'react-native';
// Expo puts its own fetch in the global's place. This is React Native's, which the phase 1 test used.
import { fetch as systemFetch } from 'react-native/Libraries/Network/fetch';
import { PhoneConnection, type Link, type PhoneView, type SocketLike } from '../../src/shared/phoneClient/connection';
import { createHardwareKeys } from './hardwareKeys';
import type { LiveOffice, OfficeSource } from './office';
import { createStorage } from './storage';
import type { Variant } from './variant';

/** What the app around the pages uses. `offline` closes the connection until `front(true)`. */
export interface Live extends LiveOffice { offline(): void }

/** Call it once, and only after `appVariant()`. Nothing is read or connected before its `start()`. */
export function openOffice({ relayOrigin }: Variant): PhoneConnection {
  const storage = createStorage();
  return new PhoneConnection({
    socket: (url, protocols) => new WebSocket(url, protocols) as unknown as SocketLike,
    fetch: ((url: string, init?: RequestInit) => systemFetch(url, { ...init, credentials: 'omit' })) as typeof fetch,
    clock: { now: () => Date.now(), setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) },
    storage, keys: createHardwareKeys(storage), relayOrigin, kind: Platform.OS === 'ios' ? 'ios' : 'android'
  });
}

/**
 * Tells the computer whether the app is in front, and keeps no connection behind. A pairing under way goes on, for as
 * long as the system lets it: someone may look at a message while they compare the digits.
 */
export function followApp(office: Live, app: Pick<typeof AppState, 'currentState' | 'addEventListener'> = AppState): () => void {
  let behind = false;
  const go = (state: AppStateStatus): void => {
    // `inactive` is a system dialog or the control centre over the app.
    if (state === 'background' && !behind) {
      behind = true;
      office.front(false);
      office.offline();
    } else if (state === 'active' && behind) {
      behind = false;
      office.front(true);
    }
  };
  // A retry, or the connection after a pairing, can begin behind. Not at once: the connection is still saying so.
  const stop = office.subscribe(() => queueMicrotask(() => {
    const { link } = office.view();
    if (behind && (link === 'connecting' || link === 'connected')) office.offline();
  }));
  const listening = app.addEventListener('change', go);
  go(app.currentState);
  return () => { stop(); listening.remove(); };
}

/** Short drops happen a few times a day. */
const SHORT_DROP_MS = 3000;
/** Links that often pass by themselves. The others say something that won't. */
const PASSING: Link[] = ['connecting', 'offline', 'desktop-unavailable', 'relay-unavailable', 'quota-exceeded'];

/** The same office, which goes on as connected for three seconds after the connection was lost. */
export function steady(source: OfficeSource): OfficeSource {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** While connected: null. After it: until when that is still shown. */
  let until: number | null = 0;
  const look = (): PhoneView => {
    clearTimeout(timer);
    const view = source.view();
    if (view.link === 'connected') {
      until = null;
      return view;
    }
    const passing = PASSING.includes(view.link) && !view.update && !!view.snapshot && !!view.device;
    if (!passing) until = 0;
    else until ??= Date.now() + SHORT_DROP_MS;
    const left = until! - Date.now();
    if (left > 0) {
      timer = setTimeout(changed, left);
      return { ...view, link: 'connected' };
    }
    // Paired, and about to connect.
    return view.link === 'idle' && view.device ? { ...view, link: 'connecting' } : view;
  };
  let shown = look();
  function changed(): void {
    shown = look();
    for (const cb of [...listeners]) cb();
  }
  source.subscribe(changed);
  return { view: () => shown, subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; } };
}
