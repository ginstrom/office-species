/** What differs between phones. `browser.ts` is the plain one; `ios.ts` and `android.ts` belong to their tracks. */
import type { StepId } from '../../shared/phone/trust';

export interface PhonePlatform {
  kind: 'ios' | 'android' | 'other';
  /** Is it running the way it has to for pairing and alerts? `unsupported`: not in this browser, however. */
  install(): { state: 'ready' | 'needs-install' | 'optional' | 'unsupported'; steps: StepId[] };
  /** Must be called from a tap. */
  askForAlerts(vapidKey: string): Promise<{ ok: true; subscription: PushSubscriptionJSON } | { ok: false; why: 'denied' | 'needs-install' | 'unsupported'; steps: StepId[] }>;
  currentSubscription(): Promise<PushSubscriptionJSON | null>;
  setBadge(count: number): void;
  onFront(cb: (visible: boolean) => void): () => void;
}
