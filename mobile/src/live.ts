/** The app's one connection to the computer, made of this phone's own parts. */
import { Platform } from 'react-native';
// Expo puts its own fetch in the global's place. This is React Native's, which the phase 1 test used.
import { fetch as systemFetch } from 'react-native/Libraries/Network/fetch';
import { PhoneConnection, type SocketLike } from '../../src/shared/phoneClient/connection';
import { createHardwareKeys } from './hardwareKeys';
import { createStorage } from './storage';
import type { Variant } from './variant';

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
