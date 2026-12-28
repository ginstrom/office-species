/**
 * THE PHONE'S END OF THE CONNECTION (design 4.3 and 5.5): pairing, signing in,
 * the snapshot and its updates, and everything about being cut off.
 *
 * No React, no DOM: it is handed a clock, a way to open a socket and a storage,
 * so tests run it in Node. The screens read `view()` and hear `subscribe`.
 */
import { PHONE_LIMITS } from '../shared/phone/limits';
import {
  PHONE_PROTOCOL, readFromOffice, signedText,
  type AlertKind, type Change, type FromOffice, type FromPhone, type Permission, type PhoneKind, type PhoneSnapshot
} from '../shared/phone/protocol';
import type { SentCommand } from './commands';

export interface Clock { now(): number; setTimeout(cb: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }
export interface SocketLike {
  send(text: string): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
}

/** What is kept of the office for when it can't be reached. No approval's contents. */
export interface SavedView { snapshot: PhoneSnapshot; can: Permission[]; lang: string; at: number }
/** `device` is empty for a key that isn't paired yet. */
export interface SavedPhone {
  device: string; name: string; publicKey: string; privateKey: CryptoKey; view?: SavedView;
  /** Commands that have no final answer yet, to ask about. Never their text. */
  open?: SentCommand[];
}

/** Each call is one transaction: another tab of the same app shares the storage. */
export interface PhoneStorage {
  load(): Promise<SavedPhone | null>;
  save(phone: SavedPhone): Promise<void>;
  /** Only if this device is still the one saved. */
  keep(device: string, view: SavedView): Promise<void>;
  /** Only if this device is still the one saved. */
  keepOpen(device: string, open: SentCommand[]): Promise<void>;
  /** Deletes what is saved, unless a device is named and another is saved by now: then false. */
  forget(device?: string): Promise<boolean>;
}

export type Link = 'idle' | 'connecting' | 'connected' | 'offline' | 'closed' | 'replaced' | 'removed' | 'outdated';
export type PairingFailure = 'code' | 'auth' | 'full' | 'declined' | 'lost' | 'storage';
export type Pairing = { step: 'connecting' } | { step: 'check'; check: string } | { step: 'failed'; why: PairingFailure };

export interface PhoneView {
  /** The storage has been read. */
  ready: boolean;
  /** Null: not paired. */
  device: string | null;
  name: string;
  /** `kept`: what was to be deleted is still saved. */
  storage: 'ok' | 'refused' | 'kept';
  link: Link;
  /** With `link` 'closed': what the office said, and when by this phone's clock. */
  closed: { why: 'quit' | 'sleep' | 'off'; at: number } | null;
  /** By this phone's clock. */
  lastContact: number | null;
  snapshot: PhoneSnapshot | null;
  can: Permission[];
  lang: string | null;
  /** The office's time less this phone's. */
  offset: number;
  pairing: Pairing | null;
  /** What the office will alert this phone about, and the key to subscribe with. From `welcome`. */
  alerts: Extract<FromOffice, { t: 'welcome' }>['alerts'] | null;
  /** Where the alert that was tapped leads, once the office has said. */
  opened: Opened | null;
}

export interface Opened { alert: string; need?: string; job?: string }

export interface ConnectionDeps {
  socket(url: string): SocketLike;
  clock: Clock;
  storage: PhoneStorage;
  /** The page's own origin: where the office is, and part of what is signed. */
  origin: string;
  kind: PhoneKind;
  subtle: SubtleCrypto;
  /** `once` reloads the app and says true, or says false because it already has. */
  reload: { once(): boolean; done(): void };
}

const EC = { name: 'ECDSA', namedCurve: 'P-256' };

const base64url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function applied(snapshot: PhoneSnapshot, change: Change): PhoneSnapshot {
  if ('job' in change) {
    const known = snapshot.jobs.some((j) => j.id === change.job.id);
    return { ...snapshot, jobs: known ? snapshot.jobs.map((j) => (j.id === change.job.id ? change.job : j)) : [...snapshot.jobs, change.job] };
  }
  if ('dropJob' in change) return { ...snapshot, jobs: snapshot.jobs.filter((j) => j.id !== change.dropJob) };
  return { ...snapshot, ...change };
}

const withoutActions = (snapshot: PhoneSnapshot): PhoneSnapshot =>
  ({ ...snapshot, approvals: snapshot.approvals.map(({ action: _, ...rest }) => rest) });

const nothing = (): PhoneView => ({
  ready: true, device: null, name: '', storage: 'ok', link: 'idle', closed: null, lastContact: null,
  snapshot: null, can: [], lang: null, offset: 0, pairing: null, alerts: null, opened: null
});

export class PhoneConnection {
  private state: PhoneView = { ...nothing(), ready: false };
  private listeners = new Set<() => void>();
  private outcomes = new Set<(m: Extract<FromOffice, { t: 'outcome' }>) => void>();
  private socket: SocketLike | null = null;
  /** Rises when a connection is given up, so that what it still says is ignored. */
  private generation = 0;
  private saved: SavedPhone | null = null;
  /** Something has reached the storage, so there is something to delete. */
  private stored = false;
  /** A code to use on the next connection, with the key to pair. */
  private pending: { code: string; key: SavedPhone } | null = null;
  private retryTimer: unknown = null;
  private watchdog: unknown = null;
  private attempts = 0;
  private n = 0;
  private visible = true;
  /** A tapped alert the office hasn't been asked about yet. */
  private tapped: string | null = null;
  private inbox: Promise<unknown> = Promise.resolve();

  constructor(private deps: ConnectionDeps) {}

  view(): PhoneView { return this.state; }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  private set(changes: Partial<PhoneView>): void {
    this.state = { ...this.state, ...changes };
    for (const cb of [...this.listeners]) cb();
  }

  async start(): Promise<void> {
    try {
      const saved = await this.deps.storage.load();
      if (!saved?.device) {
        this.set({ ready: true });
        return this.askLanguage();
      }
      this.stored = true;
      this.adopt(saved);
    } catch {
      this.set({ ready: true, storage: 'refused' });
      return this.askLanguage();
    }
    await this.connect();
  }

  /** A phone with no office yet connects only to hear which language it is in. */
  private askLanguage(): void {
    this.drop();
    const mine = this.generation;
    const socket = this.open();
    this.socket = socket;
    socket.onmessage = (event) => {
      let m: FromOffice | null = null;
      try { m = readFromOffice(JSON.parse(String(event.data))); } catch { /* no language, then */ }
      if (mine !== this.generation) return;
      if (m?.t === 'hello') {
        // A phone with no office gets no `welcome` to say the reload did its work.
        if (m.v === PHONE_PROTOCOL) this.deps.reload.done();
        this.set({ lang: m.lang });
      }
      this.drop();
    };
    this.watchdog = this.deps.clock.setTimeout(() => this.drop(), PHONE_LIMITS.staleMs);
  }

  private open(): SocketLike {
    return this.deps.socket(`${this.deps.origin.replace(/^http/, 'ws')}/office`);
  }

  /** Show what is saved for this device. */
  private adopt(saved: SavedPhone): void {
    const other = this.saved?.device !== saved.device;
    this.saved = saved;
    if (!other) return;
    const view = saved.view;
    this.set({
      ready: true, device: saved.device, name: saved.name, snapshot: view?.snapshot ?? null, can: view?.can ?? [],
      lang: view?.lang ?? this.state.lang, lastContact: view?.at ?? null
    });
  }

  // ── Connecting ─────────────────────────────────────────────────────────────

  private drop(): void {
    this.generation++;
    this.deps.clock.clearTimeout(this.retryTimer);
    this.deps.clock.clearTimeout(this.watchdog);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    // With no socket, what is shown is only what was last heard.
    if (this.state.link === 'connected') {
      const quiet = this.deps.clock.now() - (this.state.lastContact ?? 0);
      this.set({ link: quiet < PHONE_LIMITS.staleMs ? 'connecting' : 'offline' });
    }
  }

  private async connect(): Promise<void> {
    this.drop();
    const mine = this.generation;
    if (!this.pending) {
      // Read again each time: another tab may have paired this phone anew.
      let saved: SavedPhone | null;
      try { saved = await this.deps.storage.load(); } catch { saved = this.saved; }
      if (mine !== this.generation) return;
      if (!saved?.device) return this.unpaired('idle');
      this.adopt(saved);
      if (this.state.link === 'idle') this.set({ link: 'connecting' });
    }
    const socket = this.open();
    this.socket = socket;
    let hello: Extract<FromOffice, { t: 'hello' }> | null = null;
    /** In the order they came, one at a time. */
    const queue = (run: () => void | Promise<void>): void => {
      this.inbox = this.inbox.then(() => (mine === this.generation ? run() : undefined)).catch(() => {
        if (mine === this.generation) this.lost();
      });
    };
    socket.onmessage = (event) => queue(async () => {
      let m: FromOffice | null = null;
      try { m = readFromOffice(JSON.parse(String(event.data))); } catch { /* given up below */ }
      if (!m) return this.lost();
      this.heard();
      if (m.t === 'hello') hello = m;
      await this.receive(m, hello, mine);
    });
    socket.onclose = () => queue(() => this.lost());
    this.watch();
  }

  private watch(): void {
    this.deps.clock.clearTimeout(this.watchdog);
    this.watchdog = this.deps.clock.setTimeout(() => {
      this.attempts = 0;
      this.lost();
    }, PHONE_LIMITS.staleMs);
  }

  private heard(): void {
    this.watch();
    // While pairing, the time of contact with the office saved before means nothing new.
    if (!this.pending) this.set({ lastContact: this.deps.clock.now() });
  }

  /** The connection is gone, or no use. */
  private lost(): void {
    this.drop();
    if (this.pending) return this.failed('lost');
    if (!this.saved) return;
    this.set({ link: this.state.closed ? 'closed' : 'offline' });
    this.retryLater();
  }

  private retryLater(): void {
    const { retryMs } = PHONE_LIMITS;
    const wait = retryMs[Math.min(this.attempts++, retryMs.length - 1)];
    this.retryTimer = this.deps.clock.setTimeout(() => { void this.connect(); }, wait);
  }

  private say(m: FromPhone): void {
    this.socket?.send(JSON.stringify(m));
  }

  // ── What the office says ───────────────────────────────────────────────────

  private async receive(m: FromOffice, hello: Extract<FromOffice, { t: 'hello' }> | null, mine: number): Promise<void> {
    switch (m.t) {
      case 'hello': {
        if (m.v !== PHONE_PROTOCOL) return this.outdated();
        this.set({ lang: m.lang });
        if (this.pending) {
          return this.say({ t: 'pair', code: this.pending.code, publicKey: this.pending.key.publicKey, platform: this.deps.kind });
        }
        const { device, privateKey } = this.saved as SavedPhone;
        const text = signedText({ office: m.office, run: m.run, nonce: m.nonce, device, origin: this.deps.origin });
        const sig = await this.deps.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(text));
        if (mine === this.generation) this.say({ t: 'auth', device, sig: base64url(sig) });
        return;
      }
      case 'no':
        if (!this.pending) return this.lost();
        this.drop();
        return this.failed(m.why);
      case 'pairing':
        return this.set({ pairing: { step: 'check', check: m.check } });
      case 'paired': {
        if (!this.pending || !hello) return this.lost();
        const saved: SavedPhone = { ...this.pending.key, device: m.device, name: m.name, view: undefined, open: undefined };
        this.pending = null;
        this.saved = saved;
        let storage: PhoneView['storage'] = 'ok';
        try {
          await this.deps.storage.save(saved);
          this.stored = true;
        } catch {
          storage = 'refused';
        }
        return this.set({ device: m.device, name: m.name, storage, pairing: null, link: 'connecting', snapshot: null });
      }
      case 'welcome':
        if (!this.saved) return this.lost();
        this.attempts = 0;
        this.n = m.n;
        this.deps.reload.done();
        this.set({
          link: 'connected', closed: null, can: m.can, snapshot: m.snapshot, lang: m.snapshot.office.lang,
          offset: m.time - this.deps.clock.now(), alerts: m.alerts
        });
        this.say({ t: 'front', visible: this.visible });
        if (this.tapped) this.say({ t: 'opened', alert: this.tapped });
        return this.keep();
      case 'update': {
        const { snapshot } = this.state;
        // One was missed: only a new snapshot can be trusted.
        if (m.n !== this.n + 1 || !snapshot) {
          this.set({ link: 'connecting' });
          void this.connect();
          return;
        }
        this.n = m.n;
        const next = applied(snapshot, m.change);
        this.set({ snapshot: next, lang: next.office.lang });
        return this.keep();
      }
      case 'beat':
        this.set({ offset: m.time - this.deps.clock.now() });
        // The office can't tell an app in front from a phone that dropped off the network, unless it keeps saying.
        if (this.visible && this.state.link === 'connected') this.say({ t: 'front', visible: true });
        return this.keep();
      case 'bye':
        if (m.why === 'removed') return this.removed();
        if (m.why === 'version') return this.outdated();
        if (m.why === 'replaced') {
          // This phone is open somewhere else. Taking it back waits for somebody to look here.
          this.drop();
          return this.set({ link: 'replaced' });
        }
        this.set({ closed: { why: m.why, at: this.deps.clock.now() } });
        return this.lost();
      case 'outcome':
        for (const cb of [...this.outcomes]) cb(m);
        return;
      case 'open':
        if (m.alert !== this.tapped) return;
        this.tapped = null;
        return this.set({ opened: { alert: m.alert, ...(m.need ? { need: m.need } : {}), ...(m.job ? { job: m.job } : {}) } });
    }
  }

  private async keep(): Promise<void> {
    const { snapshot, can, lang, lastContact } = this.state;
    if (!this.saved || !snapshot || this.state.link !== 'connected') return;
    try {
      await this.deps.storage.keep(this.saved.device, {
        snapshot: withoutActions(snapshot), can, lang: lang ?? snapshot.office.lang, at: lastContact ?? this.deps.clock.now()
      });
      if (this.state.storage === 'refused') this.set({ storage: 'ok' });
    } catch {
      this.set({ storage: 'refused' });
    }
  }

  private unpaired(link: Link): void {
    this.saved = null;
    this.set({ ...nothing(), link, lang: this.state.lang, storage: this.state.storage });
  }

  private async removed(): Promise<void> {
    const device = this.saved?.device;
    this.drop();
    if (device === undefined) return this.failed('lost');
    let mine = true;
    try { mine = await this.deps.storage.forget(device); } catch { this.notDeleted(); }
    // Another tab paired this phone again: its key is the one to use.
    if (!mine) {
      void this.connect();
      return;
    }
    this.unpaired('removed');
  }

  /** Says whether something is left behind. */
  private notDeleted(): boolean {
    if (this.stored) this.set({ storage: 'kept' });
    return this.stored;
  }

  private outdated(): void {
    this.drop();
    if (this.deps.reload.once()) return;
    if (this.pending) {
      this.pending = null;
      this.set({ pairing: null });
    }
    this.set({ link: 'outdated' });
  }

  // ── What the person and the system do ──────────────────────────────────────

  async pair(code: string): Promise<void> {
    this.drop();
    this.set({ pairing: { step: 'connecting' } });
    let key: SavedPhone;
    try {
      const saved = await this.deps.storage.load();
      if (saved) key = saved;
      else {
        const pair = await this.deps.subtle.generateKey(EC, false, ['sign', 'verify']);
        const publicKey = base64url(await this.deps.subtle.exportKey('spki', pair.publicKey));
        key = { device: '', name: '', publicKey, privateKey: pair.privateKey };
        // Saved before the code is used: a storage that refuses would waste it.
        await this.deps.storage.save(key);
      }
    } catch {
      this.set({ storage: 'refused' });
      return this.failed('storage');
    }
    this.pending = { code, key };
    await this.connect();
  }

  private failed(why: PairingFailure): void {
    this.pending = null;
    this.set({ pairing: { step: 'failed', why } });
  }

  /** Give up on pairing, and go back to what was there. */
  cancelPairing(): void {
    this.pending = null;
    this.set({ pairing: null });
    this.drop();
    if (this.saved) void this.connect();
  }

  /**
   * The page came to the front, or left it. Coming back connects again however
   * lately the office was heard: a phone can drop a connection without a word
   * while the page is away.
   */
  front(visible: boolean): void {
    const returned = visible && !this.visible;
    this.visible = visible;
    if (this.pending || !this.saved) return;
    const quiet = this.deps.clock.now() - (this.state.lastContact ?? 0);
    if (this.state.link === 'connected' && !returned && quiet < PHONE_LIMITS.staleMs) return this.say({ t: 'front', visible });
    if (visible) void this.connect();
  }

  /** An alert was tapped: ask what it was about, now or once the office is there. */
  openAlert(alert: string): void {
    this.tapped = alert;
    this.set({ opened: null });
    if (this.state.link === 'connected') this.say({ t: 'opened', alert });
  }

  // ── Commands (phone/commands.ts) ───────────────────────────────────────────

  /** A command, or a question about some. False: not connected, and nothing is kept to be sent later. */
  send(m: Extract<FromPhone, { t: 'command' | 'ask' }>): boolean {
    if (this.state.link !== 'connected' || !this.socket) return false;
    this.say(m);
    return true;
  }

  onOutcome(cb: (m: Extract<FromOffice, { t: 'outcome' }>) => void): () => void {
    this.outcomes.add(cb);
    return () => { this.outcomes.delete(cb); };
  }

  kept(): SentCommand[] { return this.saved?.open ?? []; }

  async keepOpen(open: SentCommand[]): Promise<void> {
    if (!this.saved) return;
    this.saved = { ...this.saved, open };
    await this.deps.storage.keepOpen(this.saved.device, open);
  }

  /** What to be alerted about. The office answers with a `welcome`. */
  setAlerts(kinds: AlertKind[], subscription: PushSubscriptionJSON | null): void {
    if (this.state.link === 'connected') this.say({ t: 'alerts', kinds, subscription });
  }

  /** The network returned. */
  online(): void {
    // A replaced tab waits to be looked at: connecting would take the office from the other one.
    const { link } = this.state;
    if (!this.pending && this.saved && link !== 'connected' && link !== 'replaced') void this.connect();
  }

  /** The network is gone. */
  offline(): void {
    const { link } = this.state;
    if (this.pending || !this.saved || link === 'removed' || link === 'outdated' || link === 'replaced') return;
    this.lost();
  }

  /** "Forget this office": what this phone saved goes. The computer still lists the phone. */
  async forget(): Promise<void> {
    this.pending = null;
    this.drop();
    try {
      await this.deps.storage.forget();
    } catch {
      // Still saved, so still paired: the person can try again.
      if (this.notDeleted()) {
        void this.connect();
        return;
      }
    }
    this.stored = false;
    this.set({ storage: 'ok' });
    this.unpaired('idle');
  }

  stop(): void {
    this.drop();
  }
}
