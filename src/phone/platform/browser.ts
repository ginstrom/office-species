/** A phone's browser with nothing special about it, and what the other platforms start from. */
import type { PhonePlatform } from './types';

/** A browser without one of these has no web push. */
const canPush = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in globalThis;

/**
 * Was this made with the office's key as it is now? The key is new after "remove everything" or a lost file of
 * phones, and a browser refuses to subscribe over a subscription made with another one.
 */
function madeFor(subscription: PushSubscription, vapidKey: string): boolean {
  const key = subscription.options?.applicationServerKey;
  return !key || btoa(String.fromCharCode(...new Uint8Array(key))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === vapidKey;
}

/** For "Forget this office": no more of its alerts can arrive here. */
export async function dropSubscription(): Promise<void> {
  if (!canPush()) return;
  const { pushManager } = await navigator.serviceWorker.ready;
  await (await pushManager.getSubscription())?.unsubscribe();
}

export const browser: PhonePlatform = {
  kind: 'other',
  install: () => ({ state: 'optional', steps: [] }),
  async askForAlerts(vapidKey) {
    if (!canPush()) return { ok: false, why: 'unsupported', steps: [] };
    // Asked before anything is awaited, while the tap still counts.
    if (await Notification.requestPermission() !== 'granted') return { ok: false, why: 'denied', steps: [] };
    const { pushManager } = await navigator.serviceWorker.ready;
    const old = await pushManager.getSubscription();
    if (old && !madeFor(old, vapidKey)) await old.unsubscribe();
    const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKey });
    return { ok: true, subscription: subscription.toJSON() };
  },
  async currentSubscription() {
    if (!canPush()) return null;
    const { pushManager } = await navigator.serviceWorker.ready;
    return (await pushManager.getSubscription())?.toJSON() ?? null;
  },
  setBadge(count) {
    if (!('setAppBadge' in navigator)) return;
    // A badge that can't be set is no reason to stop.
    void (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {});
  },
  onFront(cb) {
    const changed = (): void => cb(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }
};
