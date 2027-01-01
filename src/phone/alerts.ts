/**
 * ALERTS ON THIS PHONE (design 4.7): the switch for each kind, and keeping the
 * office's copy of the subscription current.
 *
 * Asking for alerts and reading the subscription can reject, or never answer (it
 * does on the iPhone simulator), so each has a time limit and says it failed.
 *
 * No React, no DOM: the connection, the platform and the timer are handed in.
 */
import type { AlertKind } from '../shared/phone/protocol';
import type { StepId } from './steps';
import type { PhoneView } from '../shared/phoneClient/connection';
import type { PhonePlatform } from './platform/types';

export type AlertProblem = { why: 'failed' | 'denied' | 'needs-install' | 'unsupported'; steps: StepId[] };
export interface AlertsState {
  busy: boolean;
  /** The kinds that are on and can arrive. */
  on: AlertKind[];
  /** Turned on, and nothing can arrive: a tap sets it up again. */
  stopped: boolean;
  problem: AlertProblem | null;
  offerDismissed: boolean;
}

export interface AlertsDeps {
  connection: {
    view(): Pick<PhoneView, 'link' | 'alerts'> & Partial<Pick<PhoneView, 'device'>>;
    subscribe(cb: () => void): () => void;
    /** Another computer has taken this one's place. */
    onReplaced(cb: () => void): () => void;
    /** Returns the number that the office's answer repeats. */
    setAlerts(kinds: AlertKind[], subscription: PushSubscriptionJSON | null): number;
  };
  platform: Pick<PhonePlatform, 'askForAlerts' | 'currentSubscription'>;
  clock: { setTimeout(cb: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
  /** Is the app on screen? It also connects behind another app, and what nobody saw has to stay. */
  visible(): boolean;
  /** Take away the alerts this app has shown. */
  clear(): void;
  /** Give up the subscription itself. */
  unsubscribe(): Promise<void>;
  /** Minimal UI preference persistence (`alertsOptIn`). */
  prefs?: { get(): boolean | undefined; set(optIn: boolean): void };
}

/** The permission question is inside it, so there is time to read it. */
const LIMIT_MS = 60_000;

export class PhoneAlerts {
  private listeners = new Set<() => void>();
  private busy = false;
  /** This phone has no subscription to give. */
  private lost = false;
  private problem: AlertProblem | null = null;
  private connected = false;
  /** The last that was sent, until the office has answered it. */
  private asked: { kinds: AlertKind[]; n: number } | null = null;
  /** The last subscription this phone was seen to have. */
  private known: PushSubscriptionJSON | null = null;
  /** Rises at each tap, so that what was being looked up before it is not sent after it. */
  private taps = 0;
  private offerDismissed: boolean;
  private current: AlertsState;

  constructor(private deps: AlertsDeps) {
    this.offerDismissed = this.deps.prefs?.get() === false;
    this.current = this.worked();
    deps.connection.subscribe(() => this.changed());
    // The last computer knows the subscription, and its alerts would go on arriving.
    deps.connection.onReplaced(() => { void this.forget(); });
    this.changed();
  }

  state(): AlertsState { return this.current; }

  syncOfferPref(optIn: boolean | undefined): void {
    this.offerDismissed = optIn === false;
    this.update();
  }

  dismissOffer(): void {
    this.offerDismissed = true;
    this.deps.prefs?.set(false);
    this.update();
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  private worked(): AlertsState {
    const alerts = this.deps.connection.view().alerts;
    const stopped = !!alerts?.kinds.length && (alerts.stopped || this.lost);
    return { busy: this.busy, on: stopped ? [] : alerts?.kinds ?? [], stopped, problem: this.problem, offerDismissed: this.offerDismissed };
  }

  private update(): void {
    const next = this.worked();
    if (JSON.stringify(next) === JSON.stringify(this.current)) return;
    this.current = next;
    for (const cb of [...this.listeners]) cb();
  }

  private changed(): void {
    const { link, alerts, device } = this.deps.connection.view();
    if (device === null) this.offerDismissed = false;
    const connected = link === 'connected';
    const opened = connected && !this.connected;
    this.connected = connected;
    const { asked } = this;
    // An earlier answer isn't the one waited for. After a lost connection none comes: what the office has then counts.
    if (asked && (!alerts || opened || alerts.n === asked.n)) {
      // It takes only Apple's and Google's push services.
      if (alerts && !asked.kinds.every((k) => alerts.kinds.includes(k))) this.problem = { why: 'failed', steps: [] };
      this.asked = null;
    }
    this.update();
    if (opened) void this.open();
  }

  /** What the person last asked for: the office's answer may not be here yet. */
  private wanted(): AlertKind[] {
    return this.asked?.kinds ?? this.deps.connection.view().alerts?.kinds ?? [];
  }

  private limited<T>(work: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const late = this.deps.clock.setTimeout(() => reject(new Error('no answer')), LIMIT_MS);
      work.then(resolve, reject).finally(() => this.deps.clock.clearTimeout(late));
    });
  }

  /** The app came to the front, or left it. */
  front(visible: boolean): void {
    if (visible && this.connected) this.deps.clear();
  }

  /** Each time it connects: alerts are cleared if somebody is looking, and the office hears of a new subscription. */
  private async open(): Promise<void> {
    if (this.deps.visible()) this.deps.clear();
    if (!this.wanted().length || this.busy) return;
    const taps = this.taps;
    let subscription: PushSubscriptionJSON | null = null;
    try {
      subscription = await this.limited(this.deps.platform.currentSubscription());
    } catch {
      this.problem = { why: 'failed', steps: [] };
    }
    if (taps !== this.taps) return this.update();
    this.lost = !subscription;
    if (subscription && this.wanted().length) this.send(this.wanted(), subscription);
    this.update();
  }

  private send(kinds: AlertKind[], subscription: PushSubscriptionJSON | null): void {
    if (this.deps.connection.view().link !== 'connected') return;
    this.known = subscription ?? this.known;
    this.asked = { kinds, n: this.deps.connection.setAlerts(kinds, subscription) };
  }

  /** A tap on a switch. Turning on has to ask before anything is awaited, while the tap counts. */
  set(kind: AlertKind, on: boolean): void {
    const { alerts, link } = this.deps.connection.view();
    if (!alerts || this.busy || link !== 'connected') return;
    const others = this.wanted().filter((k) => k !== kind);
    const taps = ++this.taps;
    this.problem = null;
    if (!on && others.length === 0) {
      this.lost = false;
      this.send([], null);
      return this.update();
    }
    this.busy = true;
    void (on ? this.turnOn([...others, kind], taps) : this.turnOff(others, taps)).finally(() => this.finished(taps));
    this.update();
  }

  /** Unless something that began later is still going on. */
  private finished(taps: number): void {
    if (taps !== this.taps) return;
    this.busy = false;
    this.update();
  }

  private async turnOn(kinds: AlertKind[], taps: number): Promise<void> {
    try {
      const answer = await this.limited(this.deps.platform.askForAlerts(this.deps.connection.view().alerts!.key));
      if (taps !== this.taps) return;
      if (!answer.ok) {
        this.problem = { why: answer.why, steps: answer.steps };
        return;
      }
      this.lost = false;
      this.offerDismissed = false;
      this.deps.prefs?.set(true);
      this.send(kinds, answer.subscription);
    } catch {
      if (taps !== this.taps) return;
      this.problem = { why: 'failed', steps: [] };
    }
  }

  /** The kinds that stay need a subscription: none is sent only with none left. */
  private async turnOff(kinds: AlertKind[], taps: number): Promise<void> {
    let subscription: PushSubscriptionJSON | null = null;
    try {
      subscription = await this.limited(this.deps.platform.currentSubscription());
    } catch { /* the one heard last, then */ }
    if (taps !== this.taps) return;
    subscription ??= this.known;
    if (subscription) this.send(kinds, subscription);
    else this.problem = { why: 'failed', steps: [] };
  }

  /**
   * "Forget this office", or another computer in its place. A subscription that can't be dropped is found gone by the
   * push service, or stays unused. Until that's over none can be made, or it would be dropped with the old one.
   */
  async forget(): Promise<void> {
    const taps = ++this.taps;
    this.known = null;
    this.lost = false;
    this.problem = null;
    this.offerDismissed = false;
    this.busy = true;
    this.update();
    try {
      await this.limited(this.deps.unsubscribe());
    } catch { /* it stays, then */ }
    this.finished(taps);
  }
}
