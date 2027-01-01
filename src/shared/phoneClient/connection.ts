/**
 * THE PHONE'S END OF THE RELAY CONNECTION (`X1`, `X2`, `X3`, `X5`, `C-E2E`, `C-HIBERNATION`).
 *
 * No React, no DOM: handed a WebSocket factory, fetch, clock, and versioned storage so
 * automated tests run in Node against the local stand-in relay.
 */
import { randomBytes } from '@noble/hashes/utils.js';
import {
  createJoiner, ownVersions, readOpening, splitMessage, versionsRepeated, writeOpening,
  type VersionStatement
} from '../phone/channel';
import { PHONE_LIMITS } from '../phone/limits';
import {
  createPairingHandshake,
  createSessionHandshake,
  generateStaticKeyPair,
  readyNoise,
  type NoiseHandshake,
  type NoiseKeyPair,
  type NoiseSession
} from '../phone/noise';
import {
  MIN_PHONE_PROTOCOL,
  negotiatePhoneVersion,
  olderEnd,
  PHONE_PROTOCOL,
  readFromOffice,
  readPaired,
  signedText,
  SUPPORTED_PHONE_PROTOCOL,
  verifyNegotiatedWelcome,
  type AlertKind,
  type AlertSettings,
  type Change,
  type CommandOutcome,
  type FromOffice,
  type FromPhone,
  type Permission,
  type PhoneKind,
  type PhoneSnapshot,
  type ProtocolRange
} from '../phone/protocol';
import {
  decodeBase64UrlExact,
  encodeBase64Url,
  RELAY_HEARTBEAT_PONG,
  RELAY_SUBPROTOCOL,
  TICKET_RE,
  type RelayInvitation
} from '../phone/relayProtocol';
import type { SentCommand } from './commands';
import { keysText, modeOf, statement, type KeysMessage, type PhoneKeySet, type PhoneMode } from '../phone/phoneKeys';
import { isLocked, type PhoneKeysPort } from './keys';
import { withoutActions, type PhoneStorage, type SavedPairing, type SavedPhone, type SavedView } from './storage';

export type { PhonePrefs, PhoneStorage, SavedPairing, SavedPhone, SavedView } from './storage';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const HANDSHAKE_TIMEOUT_MS = 15_000;
/** How long the phone may take to make its keys. Some secure chips are slow. */
const KEYS_TIMEOUT_MS = 30_000;
/** How long the relay may take to give a ticket, to the end of its answer. */
const TICKET_TIMEOUT_MS = 15_000;
/**
 * How long the digits may wait to be confirmed. The desktop ends it, when its invitation does; the invitation doesn't
 * say when that is. So this is all the time it can have left, and a little more for its last answer to arrive.
 */
const CONFIRM_TIMEOUT_MS = PHONE_LIMITS.codeMs + 5_000;
/** With the page visible, the phone asks this often whether the desktop is still there, whatever it has heard. */
const ASK_MS = 90_000;
/** Nothing at all for this long after asking: it isn't. */
const ANSWER_MS = 10_000;
/** The same once something arrived: the answer may be behind a large message. Nothing that arrives gives it longer. */
const BUSY_ANSWER_MS = 40_000;
/** The wait really took this much longer than it was meant to: the phone was frozen, and the silence says nothing. */
const FROZEN_MS = 5_000;
/**
 * The alert ID a question goes by, with a number that is new each time. The desktop answers `opened` for any ID, and for
 * one it never gave out it only says it back: nothing is recorded, and it doesn't count as the person being there, as `front` does.
 */
const STILL_THERE = 'still-there-';
/** How long until storage that couldn't be read is read again. */
const READ_AGAIN_MS = 10_000;

/** Never more than the whole time, or a clock that is set back would hold everything up. */
const timeLeft = (from: number, ms: number, now: number): number => Math.min(ms, Math.max(0, from + ms - now));

/** Which end has to be updated before they have a version in common. Null: nothing says so. */
type Update = 'app' | 'computer' | null;

function updateFor(desktop: ProtocolRange, phone: ProtocolRange): Update {
  const older = olderEnd(desktop, phone);
  return older && (older === 'theirs' ? 'computer' : 'app');
}

/**
 * Reads the desktop's handshake message. Null when it's whole. Otherwise it's an opening alone, which anyone can
 * have sent, and `update` is what that says. It throws on one that's no good, and on an opening the desktop didn't send.
 */
function readAnswer(hs: NoiseHandshake, { use, ...own }: VersionStatement, bytes: Uint8Array): { update: Update } | null {
  const opening = readOpening(bytes);
  if (!opening) throw new Error('No opening');
  if (opening.handshake.byteLength === 0) return { update: updateFor(opening.versions, own) };
  const payload = hs.readMessage(opening.handshake);
  if (opening.versions.use !== use || !versionsRepeated(payload, opening.versions)) throw new Error('A changed opening');
  return null;
}

type TicketAnswer =
  | { ok: true; ticket: string }
  | { ok: false; outcome: 'refused' | 'quota-exceeded' | 'relay-unavailable' | 'offline' };

export interface Clock {
  now(): number;
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SocketLike {
  binaryType?: string;
  readonly protocol?: string;
  send(data: string | Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onopen?: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
  onerror?: ((event?: unknown) => void) | null;
}

export type Link =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'offline'
  | 'desktop-unavailable'
  | 'relay-unavailable'
  | 'quota-exceeded'
  /** The relay won't let this phone in, or its pairing can't be used. Only the desktop can say that it was removed. */
  | 'refused'
  | 'closed'
  | 'replaced'
  | 'removed';

export type PairingFailure = 'code' | 'invalid-qr' | 'auth' | 'full' | 'declined' | 'lost' | 'storage' | 'relay';

export type Pairing =
  | { step: 'confirm-connect' }
  | { step: 'confirm-replace'; currentName: string }
  | { step: 'connecting' }
  | { step: 'check'; check: string }
  /** `update`: which end is too old, if that is why. Of this try only: `PhoneView.update` goes on to speak of the computer it's paired with. */
  | { step: 'failed'; why: PairingFailure; update?: 'app' | 'computer' };

export interface PhoneView {
  /** The storage has been read. */
  ready: boolean;
  /** Null: not paired, or not known yet (`ready`). */
  device: string | null;
  name: string;
  /** What the paired phone's keys are good for. */
  mode: PhoneMode | null;
  /**
   * `kept`: what was to be deleted is still saved. `unreadable`: whether the phone is paired isn't known, as while it's
   * locked; `ready` is false and `device` null, and it's read again by itself. Don't offer to pair then.
   */
  storage: 'ok' | 'refused' | 'kept' | 'unreadable';
  link: Link;
  /** Which end is too old, as far as the last answer said. It's only for the text: the relay can have made that answer up. */
  update: Update;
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
  alerts: AlertSettings | null;
  /** Where the alert that was tapped leads, once the office has said. */
  opened: Opened | null;
}

export interface Opened { alert: string; need?: string; job?: string }

export interface ConnectionDeps {
  socket(url: string, protocols: string[]): SocketLike;
  fetch: typeof fetch;
  clock: Clock;
  storage: PhoneStorage;
  keys: PhoneKeysPort;
  /** The relay origin (`https://relay.<domain>`). */
  relayOrigin: string;
  kind: PhoneKind;
  defaultLang?: string;
  random?: () => number;
  isOnline?: () => boolean;
}

export interface StartOptions {
  invitation?: RelayInvitation | null;
}

/**
 * Compute jittered exponential backoff strictly bounded within [1s, 60s] (`R2`). The first waits spread up to
 * `relayFirstWaitMaxMs`, so that a relay deploy doesn't bring every client back at once.
 */
export function computeJitteredBackoffMs(attempt: number, randomFn: () => number = Math.random): number {
  const min = PHONE_LIMITS.relayBackoffMinMs;
  const max = PHONE_LIMITS.relayBackoffMaxMs;
  const safeAttempt = Math.max(0, Math.min(10, Math.floor(attempt)));
  const exp = Math.min(max, min * Math.pow(2, safeAttempt));
  const r = Math.min(1, Math.max(0, randomFn()));
  const low = Math.max(min, exp / 2);
  const high = Math.max(PHONE_LIMITS.relayFirstWaitMaxMs, exp);
  return Math.round(low + (high - low) * r);
}

function toWsOrigin(httpOrigin: string): string {
  const url = new URL(httpOrigin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.origin;
}

async function toUint8Array(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  // A browser's socket that wasn't told `arraybuffer` gives its bytes this way.
  const held = data as { arrayBuffer?: () => Promise<ArrayBuffer> } | null | undefined;
  if (typeof held?.arrayBuffer === 'function') return new Uint8Array(await held.arrayBuffer());
  return null;
}

function applied(snapshot: PhoneSnapshot, change: Change): PhoneSnapshot {
  if ('job' in change) {
    const known = snapshot.jobs.some((j) => j.id === change.job.id);
    return { ...snapshot, jobs: known ? snapshot.jobs.map((j) => (j.id === change.job.id ? change.job : j)) : [...snapshot.jobs, change.job] };
  }
  if ('dropJob' in change) return { ...snapshot, jobs: snapshot.jobs.filter((j) => j.id !== change.dropJob) };
  return { ...snapshot, ...change };
}

const nothing = (): PhoneView => ({
  ready: true, device: null, name: '', mode: null, storage: 'ok', link: 'idle', update: null, closed: null, lastContact: null,
  snapshot: null, can: [], lang: null, offset: 0, pairing: null, alerts: null, opened: null
});

export class PhoneConnection {
  private state: PhoneView = { ...nothing(), ready: false };
  private listeners = new Set<() => void>();
  private replacements = new Set<() => void>();
  private outcomes = new Set<(m: CommandOutcome) => void>();
  private socket: SocketLike | null = null;
  private session: NoiseSession | null = null;
  /** Rises when a connection is given up, so that stale socket events are ignored. */
  private generation = 0;
  /** How many alert settings were sent. It goes on over a new connection, where the computer begins at 0. */
  private alertsSent = 0;
  private ticketRequest: AbortController | null = null;
  private ticketTimer: unknown = null;
  private saved: SavedPhone | null = null;
  /** The ID of the pairing that storage holds. It can outlast `saved`, when it couldn't be deleted. */
  private stored: string | null = null;
  /** Runs until storage that couldn't be read is read again. */
  private readTimer: unknown = null;
  private reading = false;
  private stopped = false;
  /** Admission tickets already used. Storage that refuses the change goes on returning them. */
  private spentTickets = new Set<string>();
  private stagedInvitation: RelayInvitation | null = null;
  private pairingActive = false;
  private retryTimer: unknown = null;
  /** The limit of a handshake, and then of the wait for the digits to be confirmed. */
  private handshakeTimer: unknown = null;
  /** When that limit runs out, and what happens then. Null: there's none. */
  private handshakeLimit: { until: number; over: () => void } | null = null;
  /** Runs out when a message in parts isn't whole in time. */
  private wholeTimer: unknown = null;
  /** Runs out when it's time to ask whether the desktop is there, or when it hasn't answered. */
  private askTimer: unknown = null;
  /** The latest question, until it's answered. `heard`: something has arrived since. */
  private question: { id: string; at: number; heard: boolean } | null = null;
  private questions = 0;
  /** When this connection signed in, until the `welcome` that answers it. */
  private signedInAt: number | null = null;
  private attempts = 0;
  /** A connection cut off before its handshake was retried at once; not again until a `welcome`. */
  private retriedAtOnce = false;
  private n = 0;
  private negotiatedVersion = PHONE_PROTOCOL;
  private visible = true;
  private tapped: string | null = null;
  /** The pairing whose keys were made, or are being made, and that isn't done. They go when it fails. */
  private unusedKeys: string | null = null;
  private inbox: Promise<unknown> = Promise.resolve();
  /** Ends the wait for bytes that are still being read. */
  private stopReading: (() => void) | null = null;
  /** The latest view, waiting for the write before it. */
  private unkept: { pairingId: string; view: SavedView } | null = null;
  private keeping = false;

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

  private isOffline(): boolean {
    return this.deps.isOnline ? !this.deps.isOnline() : false;
  }

  async start(initial?: StartOptions): Promise<void> {
    this.stopped = false;
    await this.readStorage(initial?.invitation?.lang);
    if (this.stopped) return;
    if (initial?.invitation) {
      this.stageInvitation(initial.invitation);
      return;
    }
    if (this.saved) await this.connect();
  }

  /** Learns whether the phone is paired. Storage that can't say is asked again, and until then nothing is changed in it. */
  private async readStorage(lang?: string): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    this.deps.clock.clearTimeout(this.readTimer);
    this.readTimer = null;
    try {
      const [saved, prefs] = await Promise.all([
        this.deps.storage.load(),
        this.deps.storage.loadPrefs().catch(() => ({} as { lang?: string }))
      ]);
      if (this.state.storage === 'unreadable') this.set({ storage: 'ok' });
      // `adopt` says so only for a pairing it didn't have: after a failed read, the one it had is the usual case.
      if (saved) { this.adopt(saved); this.set({ ready: true }); }
      else this.set({ ready: true, lang: lang ?? prefs.lang ?? this.deps.defaultLang ?? null });
    } catch {
      this.set({ ready: false, storage: 'unreadable', lang: lang ?? this.state.lang ?? this.deps.defaultLang ?? null });
      if (!this.stopped) this.readTimer = this.deps.clock.setTimeout(() => { void this.readAgain(); }, READ_AGAIN_MS);
    } finally {
      this.reading = false;
    }
  }

  private async readAgain(): Promise<void> {
    await this.readStorage();
    if (this.saved && !this.stopped) await this.connect();
  }

  /**
   * Stage a scanned QR invitation without making any network requests.
   * Waits for explicit user confirmation (**Connect** or **Replace and connect**).
   */
  stageInvitation(invitation: RelayInvitation | null, error?: string | null): void {
    // A pairing under way is over, or its end would take the place of what is shown now.
    if (this.pairingActive && (invitation || error)) {
      this.pairingActive = false;
      this.drop();
    }
    if (error) {
      this.stagedInvitation = null;
      this.set({ pairing: { step: 'failed', why: 'invalid-qr' } });
      return;
    }
    if (!invitation) return;
    if (!this.state.ready) {
      // Not read yet, or it can't be. There may be a pairing, which this one would replace without a word.
      this.set({ pairing: { step: 'failed', why: 'storage' } });
      return;
    }
    this.stagedInvitation = invitation;
    if (this.saved || this.state.device !== null) {
      const currentName = this.saved?.pairing.name || this.state.name || this.state.snapshot?.office.name || '';
      this.set({ pairing: { step: 'confirm-replace', currentName } });
      return;
    }
    this.set({
      lang: this.state.lang ?? invitation.lang ?? this.deps.defaultLang ?? null,
      pairing: { step: 'confirm-connect' }
    });
  }

  /** Called only when the user explicitly taps Connect / Replace and connect. */
  confirmConnect(): void {
    const invitation = this.stagedInvitation;
    if (!invitation) return;
    this.stagedInvitation = null;
    void this.pairWithInvitation(invitation);
  }

  /** Give up on pairing, and go back to what was saved (if any). */
  cancelPairing(): void {
    this.stagedInvitation = null;
    this.pairingActive = false;
    // It may have been said of the other computer.
    this.set({ pairing: null, update: null });
    this.drop();
    if (this.saved && this.state.link !== 'removed') {
      void this.connect();
    }
  }

  /** Show what is saved for this device (always starting read-only with `can: []`). */
  private adopt(saved: SavedPhone): void {
    const other = this.saved?.pairing.pairingId !== saved.pairing.pairingId;
    // Another computer's alert is nothing to this one. One tapped before anything was read is this one's.
    if (other && this.saved) this.tapped = null;
    this.saved = saved;
    this.stored = saved.pairing.pairingId;
    if (!other) return;
    const view = saved.view;
    this.set({
      ready: true,
      device: saved.pairing.deviceId,
      name: saved.pairing.name,
      mode: saved.pairing.mode,
      snapshot: view?.snapshot ?? null,
      can: [],
      lang: view?.lang ?? this.state.lang ?? this.deps.defaultLang ?? null,
      lastContact: view?.at ?? null
    });
  }

  // ── Connecting & Noise Lifecycle ───────────────────────────────────────────

  private drop(): void {
    this.generation++;
    if (this.unusedKeys !== null) this.removeKeys(this.unusedKeys);
    this.unusedKeys = null;
    this.stopReading?.();
    this.stopReading = null;
    this.deps.clock.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.endTicketRequest();
    this.endHandshakeLimit();
    this.deps.clock.clearTimeout(this.wholeTimer);
    this.wholeTimer = null;
    this.stopWatching();
    if (this.session) {
      this.session.destroy();
      this.session = null;
    }
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close(1000, 'closing');
    } catch {
      // ignore
    }
    if (this.state.link === 'connected' || this.state.snapshot?.approvals.some((a) => a.action !== undefined)) {
      this.set({
        ...(this.state.link === 'connected' ? { link: 'connecting' as const } : {}),
        can: [],
        ...(this.state.snapshot ? { snapshot: withoutActions(this.state.snapshot) } : {})
      });
    }
  }

  /** Null too when the connection ends first: what the next one hears waits in the same inbox. */
  private read(data: unknown): Promise<Uint8Array | null> {
    return new Promise((resolve, reject) => {
      this.stopReading = () => resolve(null);
      toUint8Array(data).then(resolve, reject);
    });
  }

  private removeKeys(pairingId: string): void {
    this.deps.keys.remove(pairingId).catch(() => { /* Nothing uses them. */ });
  }

  private limitHandshake(ms: number, over: () => void): void {
    this.handshakeLimit = { until: this.deps.clock.now() + ms, over };
    this.runHandshakeLimit();
  }

  /** For what is left of it. */
  private runHandshakeLimit(): void {
    this.deps.clock.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
    if (!this.handshakeLimit) return;
    const { until, over } = this.handshakeLimit;
    this.handshakeTimer = this.deps.clock.setTimeout(over, Math.max(0, until - this.deps.clock.now()));
  }

  private endHandshakeLimit(): void {
    this.handshakeLimit = null;
    this.runHandshakeLimit();
  }

  /**
   * Puts the messages of one connection together: give it each decrypted part, and it returns a message that's whole.
   * A large one takes a while on a slow network, which isn't silence. So while one arrives only its own limit runs,
   * and after it the handshake gets no more time than it had left.
   */
  private joinParts(late: () => void): (part: Uint8Array) => Uint8Array | null {
    const joiner = createJoiner(PHONE_LIMITS.officeMessageBytes);
    const { clock } = this.deps;
    let handshakeLeft = 0;
    return (part) => {
      const whole = joiner.push(part);
      if (!whole) {
        if (this.wholeTimer !== null) return null;
        clock.clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
        handshakeLeft = this.handshakeLimit ? this.handshakeLimit.until - clock.now() : 0;
        this.wholeTimer = clock.setTimeout(late, PHONE_LIMITS.wholeMessageMs);
        return null;
      }
      if (this.wholeTimer !== null) {
        clock.clearTimeout(this.wholeTimer);
        this.wholeTimer = null;
        if (this.handshakeLimit) this.limitHandshake(handshakeLeft, this.handshakeLimit.over);
      }
      return whole;
    };
  }

  private async pairWithInvitation(invitation: RelayInvitation): Promise<void> {
    this.drop();
    const mine = this.generation;
    this.pairingActive = true;
    this.set({ pairing: { step: 'connecting' }, update: null });

    let hs: NoiseHandshake | null = null;
    let pairSession: NoiseSession | null = null;
    let wsOpened = false;
    let step: 'await-msg2' | 'sign' | 'await-paired' | 'done' = 'await-msg2';

    const fail = (why: PairingFailure, update?: Update): void => {
      if (mine !== this.generation || step === 'done') return;
      step = 'done';
      this.pairingActive = false;
      hs?.destroy();
      hs = null;
      pairSession?.destroy();
      pairSession = null;
      this.drop();
      this.set({ pairing: { step: 'failed', why, ...(update ? { update } : {}) } });
    };

    try {
      await readyNoise();
      if (mine !== this.generation) return;

      // Before the socket opens: the desktop doesn't wait long for them.
      const pairingId = encodeBase64Url(randomBytes(16));
      this.unusedKeys = pairingId;
      this.limitHandshake(KEYS_TIMEOUT_MS, () => fail('lost'));
      let keys: PhoneKeySet;
      try {
        keys = await this.deps.keys.create(pairingId);
      } catch {
        return fail('storage');
      }
      if (mine !== this.generation) {
        // They weren't there yet when the attempt ended.
        this.removeKeys(pairingId);
        return;
      }

      const deviceKeys: NoiseKeyPair = generateStaticKeyPair();
      const versions = ownVersions(invitation.version);
      hs = createPairingHandshake({
        role: 'phone',
        opening: writeOpening(versions),
        routeId: invitation.routeId,
        localStatic: deviceKeys,
        remoteStaticPublicKey: invitation.desktopPublicKey,
        pairingSecret: invitation.pairingSecret
      });

      const relayOrigin = this.deps.relayOrigin;
      const wsUrl = `${toWsOrigin(relayOrigin)}/v1/ws/phone?route=${encodeURIComponent(invitation.routeId)}`;
      const socket = this.deps.socket(wsUrl, [RELAY_SUBPROTOCOL, `ticket.${invitation.pairingTicket}`]);
      socket.binaryType = 'arraybuffer';
      this.socket = socket;

      this.limitHandshake(HANDSHAKE_TIMEOUT_MS, () => fail('lost'));
      const join = this.joinParts(() => fail('lost'));

      const queue = (run: () => void | Promise<void>): void => {
        this.inbox = this.inbox
          .then(() => (mine === this.generation ? run() : undefined))
          .catch(() => fail('lost'));
      };

      /** Not in the queue: signing can take seconds, and the connection can end meanwhile. */
      const sendKeys = async (session: NoiseSession): Promise<void> => {
        try {
          const sig = await this.deps.keys.signIdentity(pairingId, statement('pair', session.handshakeHash, keysText(keys)));
          if (mine !== this.generation || step !== 'sign') return;
          const message: KeysMessage = { t: 'keys', ...keys, sig: encodeBase64Url(sig) };
          for (const part of splitMessage(textEncoder.encode(JSON.stringify(message)))) socket.send(session.encrypt(part));
        } catch {
          return fail('lost');
        }
        step = 'await-paired';
        this.limitHandshake(CONFIRM_TIMEOUT_MS, () => fail('code'));
        this.set({ pairing: { step: 'check', check: session.verificationCode() } });
      };

      socket.onopen = () => queue(() => {
        wsOpened = true;
        if (socket.protocol && socket.protocol !== RELAY_SUBPROTOCOL) {
          return fail('relay');
        }
        const hello = textEncoder.encode(
          JSON.stringify({
            type: 'pair-hello',
            platform: this.deps.kind
          })
        );
        socket.send(writeOpening(versions, hs!.writeMessage(hello)));
      });

      socket.onmessage = (event) => queue(async () => {
        if (step === 'done') return;
        const bytes = await this.read(event.data);
        if (!bytes || mine !== this.generation) return;

        if (step === 'await-msg2') {
          try {
            const alone = readAnswer(hs!, versions, bytes);
            if (alone) {
              fail('code', alone.update ?? undefined);
              this.set(alone);
              return;
            }
            pairSession = hs!.split();
            hs = null;
            step = 'sign';
            this.limitHandshake(HANDSHAKE_TIMEOUT_MS, () => fail('lost'));
            void sendKeys(pairSession);
          } catch {
            fail('code');
          }
          return;
        }

        if (pairSession) {
          let msg: Record<string, unknown>;
          try {
            const pt = join(pairSession.decrypt(bytes));
            if (!pt) return;
            msg = JSON.parse(textDecoder.decode(pt)) as Record<string, unknown>;
          } catch {
            return fail('lost');
          }

          if (msg.t === 'no') {
            const why = msg.why;
            if (why === 'auth' || why === 'full' || why === 'declined') {
              return fail(why);
            }
            return fail('declined');
          }

          const paired = step === 'await-paired' ? readPaired(msg) : null;
          if (!paired) return fail('lost');

          step = 'done';
          this.endHandshakeLimit();
          pairSession.destroy();
          pairSession = null;

          const pairing: SavedPairing = {
            schemaVersion: 3,
            pairingId,
            mode: modeOf(keys),
            protocolVersion: invitation.version,
            routeId: invitation.routeId,
            desktopPublicKey: invitation.desktopPublicKeyB64u,
            deviceId: paired.deviceId,
            channelId: paired.channelId,
            devicePublicKey: encodeBase64Url(deviceKeys.publicKey),
            deviceSecretKey: encodeBase64Url(deviceKeys.secretKey),
            // The relay made it. Without a good one the phone asks for another.
            ...(TICKET_RE.test(paired.phoneTicket) ? { channelTicket: paired.phoneTicket, channelTicketExpiresAt: paired.expiresAt } : {}),
            renewalToken: paired.renewalToken,
            pairedAt: this.deps.clock.now(),
            relayOrigin,
            name: paired.deviceName
          };

          // Not in the queue: a write can stall.
          void this.replaceWith(pairing, invitation.lang);
        }
      });

      socket.onclose = (ev) => queue(() => {
        if (step === 'done') return;
        const code = ev?.code;
        if (!wsOpened || step === 'await-msg2') {
          if (code === 4003 || code === 4004 || code === 1006 || code === 1008 || code === 1000) {
            return fail('code');
          }
          return fail('lost');
        }
        fail('lost');
      });

      socket.onerror = () => {
        // Wait for `onclose` to finalize pairing error state cleanly.
      };
    } catch {
      fail('lost');
    }
  }

  /**
   * The new pairing is saved first, then the old record goes (`PhoneStorage.save`), and its keys last. So wherever the
   * app is killed, one pairing is whole. One that can't be saved is over, and the old one goes on.
   */
  private async replaceWith(pairing: SavedPairing, lang: string): Promise<void> {
    const mine = this.generation;
    // While it's being saved nobody knows which keys are needed, so giving up now removes none.
    this.unusedKeys = null;
    try {
      await this.deps.storage.save(pairing);
    } catch {
      this.removeKeys(pairing.pairingId);
      if (mine !== this.generation) return;
      this.pairingActive = false;
      this.drop();
      this.set({ pairing: { step: 'failed', why: 'storage' } });
      if (this.saved) void this.connect();
      return;
    }
    const old = this.stored;
    const replaced = this.saved !== null;
    // Another computer's alert is nothing to this one.
    this.tapped = null;
    this.stored = pairing.pairingId;
    this.saved = { pairing };
    if (old !== null && old !== pairing.pairingId) this.removeKeys(old);
    // Cancelled too late, it's paired all the same. Only an attempt begun since then goes on.
    const another = mine !== this.generation && this.pairingActive;
    if (!another) {
      this.pairingActive = false;
      this.drop();
    }
    // A code scanned meanwhile still asks, and would now replace this pairing.
    const scanned = this.stagedInvitation ? { step: 'confirm-replace' as const, currentName: pairing.name } : null;
    this.set({
      device: pairing.deviceId,
      name: pairing.name,
      mode: pairing.mode,
      storage: 'ok',
      ...(another ? {} : { pairing: scanned }),
      link: 'connecting',
      snapshot: null,
      can: [],
      closed: null,
      lastContact: null,
      alerts: null,
      opened: null,
      lang
    });
    if (replaced) for (const cb of [...this.replacements]) cb();
    if (!another) await this.connect();
  }

  private async obtainPhoneTicket(pairing: SavedPairing, relayOrigin: string): Promise<TicketAnswer> {
    if (
      pairing.channelTicket &&
      TICKET_RE.test(pairing.channelTicket) &&
      !this.spentTickets.has(pairing.channelTicket) &&
      pairing.channelTicketExpiresAt &&
      pairing.channelTicketExpiresAt - this.deps.clock.now() >= 10_000
    ) {
      const ticket = pairing.channelTicket;
      // One-shot: later connections fetch a fresh one.
      this.spentTickets.add(ticket);
      try { await this.deps.storage.spendTicket(pairing.pairingId); } catch { /* remembered above */ }
      return { ok: true, ticket };
    }

    const request = new AbortController();
    // Not left to fetch: it may take no notice of the signal, above all once the headers are in.
    const givenUp = new Promise<TicketAnswer>((resolve) => {
      request.signal.addEventListener('abort', () => resolve(this.noTicket()));
    });
    this.ticketRequest = request;
    this.ticketTimer = this.deps.clock.setTimeout(() => request.abort(), TICKET_TIMEOUT_MS);
    try {
      return await Promise.race([this.askForTicket(pairing, relayOrigin, request.signal), givenUp]);
    } finally {
      // After a drop, these may be the next connection's.
      if (this.ticketRequest === request) this.endTicketRequest();
    }
  }

  private endTicketRequest(): void {
    this.deps.clock.clearTimeout(this.ticketTimer);
    this.ticketTimer = null;
    this.ticketRequest?.abort();
    this.ticketRequest = null;
  }

  private noTicket(): TicketAnswer {
    return { ok: false, outcome: this.isOffline() ? 'offline' : 'relay-unavailable' };
  }

  /** It only answers, and changes nothing: it may have been given up. */
  private async askForTicket(pairing: SavedPairing, relayOrigin: string, signal: AbortSignal): Promise<TicketAnswer> {
    let res: Response;
    try {
      res = await this.deps.fetch(`${relayOrigin}/v1/tickets`, {
        method: 'POST',
        signal,
        headers: {
          Authorization: `Bearer ${pairing.renewalToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          routeId: pairing.routeId,
          role: 'phone',
          channelId: pairing.channelId
        })
      });
    } catch {
      return this.noTicket();
    }

    if (res.status === 401 || res.status === 403 || res.status === 404) {
      return { ok: false, outcome: 'refused' };
    }
    if (res.status === 429) {
      return { ok: false, outcome: 'quota-exceeded' };
    }
    if (!res.ok) {
      return { ok: false, outcome: 'relay-unavailable' };
    }

    try {
      const json = (await res.json()) as { ticket?: string; expiresAt?: number };
      if (typeof json.ticket !== 'string' || !TICKET_RE.test(json.ticket) || typeof json.expiresAt !== 'number') {
        return { ok: false, outcome: 'relay-unavailable' };
      }
      return { ok: true, ticket: json.ticket };
    } catch {
      return { ok: false, outcome: 'relay-unavailable' };
    }
  }

  private async connect(): Promise<void> {
    this.drop();
    const mine = this.generation;
    if (this.pairingActive) return;

    let saved: SavedPhone | null;
    try {
      saved = await this.deps.storage.load();
    } catch {
      // As while the phone is locked. What was read before is still right.
      saved = this.saved;
    }
    if (mine !== this.generation) return;
    if (!saved) {
      this.unpaired('idle');
      return;
    }
    this.adopt(saved);
    if (this.state.link === 'idle' || this.state.link === 'offline' || this.state.link === 'desktop-unavailable' || this.state.link === 'relay-unavailable' || this.state.link === 'quota-exceeded' || this.state.link === 'replaced') {
      this.set({ link: 'connecting', can: [] });
    }

    await readyNoise();
    if (mine !== this.generation) return;

    const pairing = saved.pairing;
    const desktopPub = decodeBase64UrlExact(pairing.desktopPublicKey, 32);
    const devicePub = decodeBase64UrlExact(pairing.devicePublicKey, 32);
    const deviceSec = decodeBase64UrlExact(pairing.deviceSecretKey, 32);
    if (!desktopPub || !devicePub || !deviceSec) {
      this.refused();
      return;
    }

    const { relayOrigin } = pairing;
    const ticketRes = await this.obtainPhoneTicket(pairing, relayOrigin);
    if (mine !== this.generation) return;
    if (!ticketRes.ok) {
      if (ticketRes.outcome === 'refused') {
        this.refused();
        return;
      }
      this.lost(ticketRes.outcome);
      return;
    }

    const versions = ownVersions(pairing.protocolVersion);
    let hs: NoiseHandshake | null = createSessionHandshake({
      role: 'phone',
      opening: writeOpening(versions),
      routeId: pairing.routeId,
      channelId: pairing.channelId,
      localStatic: { publicKey: devicePub, secretKey: deviceSec },
      remoteStaticPublicKey: desktopPub
    });

    let socket: ReturnType<ConnectionDeps['socket']>;
    try {
      const wsUrl = `${toWsOrigin(relayOrigin)}/v1/ws/phone?route=${encodeURIComponent(pairing.routeId)}`;
      socket = this.deps.socket(wsUrl, [RELAY_SUBPROTOCOL, `ticket.${ticketRes.ticket}`]);
    } catch {
      hs.destroy();
      hs = null;
      this.lost('relay-unavailable');
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;

    let wsOpened = false;
    let welcomed = false;

    this.limitHandshake(HANDSHAKE_TIMEOUT_MS, () => {
      if (mine !== this.generation || welcomed) return;
      hs?.destroy();
      hs = null;
      this.lost(wsOpened ? 'desktop-unavailable' : (this.isOffline() ? 'offline' : 'relay-unavailable'));
    });
    const join = this.joinParts(() => this.lost('desktop-unavailable'));

    const queue = (run: () => void | Promise<void>): void => {
      this.inbox = this.inbox
        .then(() => (mine === this.generation ? run() : undefined))
        .catch(() => {
          if (mine === this.generation) {
            this.lost(wsOpened ? 'desktop-unavailable' : (this.isOffline() ? 'offline' : 'relay-unavailable'));
          }
        });
    };

    socket.onopen = () => queue(() => {
      wsOpened = true;
      if (socket.protocol && socket.protocol !== RELAY_SUBPROTOCOL) {
        this.lost('relay-unavailable');
        return;
      }
      const hello = textEncoder.encode(
        JSON.stringify({
          type: 'hello',
          innerProtocol: PHONE_PROTOCOL,
          minInnerProtocol: MIN_PHONE_PROTOCOL
        })
      );
      socket.send(writeOpening(versions, hs!.writeMessage(hello)));
    });

    socket.onmessage = (event) => queue(async () => {
      if (typeof event.data === 'string') {
        if (event.data === RELAY_HEARTBEAT_PONG) return;
        return;
      }

      const bytes = await this.read(event.data);
      // Another connection may have begun meanwhile.
      if (!bytes || mine !== this.generation) return;

      if (!this.session) {
        try {
          const alone = readAnswer(hs!, versions, bytes);
          if (alone) {
            hs!.destroy();
            hs = null;
            if (alone.update) this.noCommonVersion(alone.update);
            else this.lost('desktop-unavailable');
            return;
          }
          this.session = hs!.split();
          hs = null;
        } catch {
          hs?.destroy();
          hs = null;
          this.cutOff();
        }
        return;
      }

      let raw: unknown;
      try {
        const part = this.session.decrypt(bytes);
        if (this.question) this.question.heard = true;
        const pt = join(part);
        if (!pt) return;
        raw = JSON.parse(textDecoder.decode(pt));
      } catch {
        this.lost('desktop-unavailable');
        return;
      }

      const m = readFromOffice(raw);
      if (!m) {
        this.lost('desktop-unavailable');
        return;
      }
      const gotWelcome = await this.receive(m);
      if (gotWelcome) welcomed = true;
    });

    socket.onclose = (ev) => queue(() => {
      hs?.destroy();
      hs = null;
      const code = ev?.code;
      if (code === 4003 || code === 4004) {
        this.refused();
        return;
      }
      if (code === 4001) {
        // The relay's word alone. Once a minute, so that two apps with one pairing don't keep pushing each other off.
        this.replaced();
        this.retryLater(PHONE_LIMITS.relayBackoffMaxMs);
        return;
      }
      if (code === 1000 && wsOpened && !this.session) {
        this.cutOff();
        return;
      }
      if (this.state.closed) {
        this.lost('closed');
        return;
      }
      if (!wsOpened) {
        this.lost(this.isOffline() ? 'offline' : 'relay-unavailable');
        return;
      }
      this.lost(this.isOffline() ? 'offline' : 'desktop-unavailable');
    });

    socket.onerror = () => {
      // Finalized on close.
    };
  }

  private stopWatching(): void {
    this.deps.clock.clearTimeout(this.askTimer);
    this.askTimer = null;
    this.question = null;
  }

  /**
   * A desktop that crashed or lost its network closes nothing, and a relay can hold back what it says. So a visible
   * phone asks every 90 seconds, and only the answer to its latest question shows that the desktop is there and that
   * everything said before has arrived: the encryption keeps the order. Other messages may be old, and change nothing here.
   */
  private watch(from: number): void {
    this.stopWatching();
    if (!this.visible || this.state.link !== 'connected') return;
    this.askTimer = this.deps.clock.setTimeout(() => this.ask(true), timeLeft(from, ASK_MS, this.deps.clock.now()));
  }

  /** `again`: a phone that was frozen while it waited may ask once more. */
  private ask(again: boolean): void {
    this.question = { id: `${STILL_THERE}${++this.questions}`, at: this.deps.clock.now(), heard: false };
    this.awaitAnswer(this.question, ANSWER_MS, again);
    this.say({ t: 'opened', alert: this.question.id });
  }

  /** `limitMs` counts from the question. */
  private awaitAnswer(question: NonNullable<PhoneConnection['question']>, limitMs: number, again: boolean): void {
    const { clock } = this.deps;
    this.askTimer = clock.setTimeout(() => {
      if (again && clock.now() - question.at > limitMs + FROZEN_MS) this.ask(false);
      else if (limitMs < BUSY_ANSWER_MS && (question.heard || this.wholeTimer !== null)) this.awaitAnswer(question, BUSY_ANSWER_MS, again);
      else this.lost(this.isOffline() ? 'offline' : 'desktop-unavailable');
    }, timeLeft(question.at, limitMs, clock.now()));
  }

  /** The desktop was there when it was asked. Nothing says it still is. */
  private answered({ at }: NonNullable<PhoneConnection['question']>): void {
    // Too late, though the timer hasn't run yet. It decides.
    if (this.deps.clock.now() - at > BUSY_ANSWER_MS) return;
    this.set({ lastContact: at });
    this.watch(at);
  }

  private lost(reason: Exclude<Link, 'idle' | 'connecting' | 'connected' | 'refused' | 'replaced' | 'removed'>, waitMs?: number): void {
    this.drop();
    if (!this.saved) return;
    this.set({ link: this.state.closed ? 'closed' : reason, can: [] });
    this.retryLater(waitMs);
  }

  /**
   * On the relay's word alone nothing is deleted: a hostile or misconfigured one could wipe every phone.
   * It's tried again at the slowest pace. What the desktop said last is older news than this.
   */
  private refused(): void {
    this.drop();
    if (!this.saved) return;
    this.set({ link: 'refused', closed: null, can: [] });
    this.retryLater(PHONE_LIMITS.relayBackoffMaxMs);
  }

  /** Another connection has this one's place. On the desktop's word the phone waits for its person. */
  private replaced(): void {
    this.drop();
    this.set({ link: 'replaced', can: [] });
  }

  /** Nothing is wrong but that nobody has unlocked the phone. Whoever does sees the app come to the front, and that connects at once. */
  private locked(): void {
    this.drop();
    this.set({ link: 'connecting', can: [] });
    this.retryLater(PHONE_LIMITS.relayBackoffMaxMs);
  }

  /** A lost connection like any other, but for the text, and for the pace: an update takes a while. */
  private noCommonVersion(update: Update): void {
    this.set({ update });
    this.lost('desktop-unavailable', PHONE_LIMITS.relayBackoffMaxMs);
  }

  /**
   * A new connection ended before its handshake was done: the desktop closed it, or its first frame
   * didn't fit. The relay drops a late frame meant for a connection that was replaced, so this one was
   * meant for this connection. It can still be passing, so try once without waiting.
   */
  private cutOff(): void {
    if (this.retriedAtOnce) {
      this.lost('desktop-unavailable');
      return;
    }
    this.retriedAtOnce = true;
    void this.connect();
  }

  private retryLater(waitMs = computeJitteredBackoffMs(this.attempts++, this.deps.random)): void {
    if (this.retryTimer || !this.saved) return;
    this.retryTimer = this.deps.clock.setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, waitMs);
  }

  /** All its parts in one go. Without one of them the rest are useless, and so is the connection. */
  private say(m: FromPhone): boolean {
    const { socket, session } = this;
    if (!socket || !session) return false;
    try {
      for (const part of splitMessage(textEncoder.encode(JSON.stringify(m)))) socket.send(session.encrypt(part));
      return true;
    } catch {
      this.lost('desktop-unavailable');
      return false;
    }
  }

  // ── Inner Office Protocol (`X5`) ───────────────────────────────────────────

  /**
   * Shows the desktop that this is the phone it paired with, and no copy of what that phone saved.
   * Not awaited by the inbox: signing can take seconds, and the connection can end meanwhile.
   */
  private async signIn(hello: Extract<FromOffice, { t: 'hello' }>, version: number): Promise<void> {
    const mine = this.generation;
    const { pairingId, deviceId } = this.saved!.pairing;
    const text = signedText({ office: hello.office, run: hello.run, nonce: hello.nonce, device: deviceId });
    let sig: Uint8Array;
    try {
      sig = await this.deps.keys.signIdentity(pairingId, statement('identity', this.session!.handshakeHash, text));
    } catch (error) {
      if (mine !== this.generation) return;
      // The chip may be willing later, so the pairing stays. A locked phone isn't even a refusal.
      if (isLocked(error)) this.locked();
      else this.refused();
      return;
    }
    if (mine !== this.generation) return;
    this.signedInAt = this.deps.clock.now();
    this.say({ t: 'auth', v: version, minV: MIN_PHONE_PROTOCOL, device: deviceId, sig: encodeBase64Url(sig) });
  }

  private async receive(m: FromOffice): Promise<boolean> {
    switch (m.t) {
      case 'hello': {
        const negotiated = negotiatePhoneVersion({ v: m.v, minV: m.minV }, SUPPORTED_PHONE_PROTOCOL);
        if (negotiated === null) {
          this.noCommonVersion(updateFor({ min: m.minV ?? m.v, max: m.v }, SUPPORTED_PHONE_PROTOCOL));
          return false;
        }
        this.negotiatedVersion = negotiated;
        this.set({ lang: m.lang });
        void this.signIn(m, negotiated);
        return false;
      }
      case 'welcome': {
        if (!this.saved) {
          this.lost('desktop-unavailable');
          return false;
        }
        if (!verifyNegotiatedWelcome(m, this.negotiatedVersion, SUPPORTED_PHONE_PROTOCOL)) {
          this.noCommonVersion(null);
          return false;
        }
        this.endHandshakeLimit();
        this.attempts = 0;
        this.retriedAtOnce = false;
        this.n = m.n;
        // A later one, for changed permissions, answers nothing: it may be as old as any other message.
        const signedInAt = this.signedInAt;
        this.signedInAt = null;
        this.set({
          link: 'connected',
          update: null,
          closed: null,
          can: m.can,
          snapshot: m.snapshot,
          lang: m.snapshot.office.lang,
          offset: m.time - this.deps.clock.now(),
          alerts: m.alerts,
          ...(signedInAt !== null ? { lastContact: signedInAt } : {})
        });
        if (signedInAt !== null) this.watch(signedInAt);
        this.say({ t: 'front', visible: this.visible });
        if (this.tapped) this.say({ t: 'opened', alert: this.tapped });
        this.keep();
        return true;
      }
      case 'update': {
        const { snapshot } = this.state;
        if (m.n !== this.n + 1 || !snapshot) {
          this.set({ link: 'connecting', can: [] });
          void this.connect();
          return false;
        }
        this.n = m.n;
        const next = applied(snapshot, m.change);
        this.set({ snapshot: next, lang: next.office.lang });
        this.keep();
        return false;
      }
      case 'alerts':
        this.set({ alerts: m.alerts });
        return false;
      case 'beat':
        // Application-level beat loop removed for DO hibernation (`C-HIBERNATION`).
        return false;
      case 'bye':
        if (m.why === 'removed') {
          await this.removed();
          return false;
        }
        if (m.why === 'version') {
          // Which end is too old was for this desktop's `hello` to say, and the connection didn't end there.
          this.noCommonVersion(null);
          return false;
        }
        if (m.why === 'replaced') {
          this.replaced();
          return false;
        }
        this.set({ closed: { why: m.why, at: this.deps.clock.now() }, can: [] });
        this.lost('closed');
        return false;
      case 'outcome':
        for (const cb of [...this.outcomes]) cb(m);
        return false;
      case 'outcomes':
        for (const one of m.outcomes) for (const cb of [...this.outcomes]) cb(one);
        return false;
      case 'open':
        if (m.alert === this.question?.id) {
          this.answered(this.question);
          return false;
        }
        if (m.alert !== this.tapped) return false;
        this.tapped = null;
        this.set({ opened: { alert: m.alert, ...(m.need ? { need: m.need } : {}), ...(m.job ? { job: m.job } : {}) } });
        return false;
      case 'no':
        return false;
    }
  }

  /** Saves the view without holding up the messages behind it: a write can stall. */
  private keep(): void {
    const { snapshot, can, lang, lastContact } = this.state;
    if (!this.saved || !snapshot || this.state.link !== 'connected') return;
    this.unkept = {
      pairingId: this.saved.pairing.pairingId,
      view: {
        snapshot: withoutActions(snapshot),
        can,
        lang: lang ?? snapshot.office.lang,
        at: lastContact ?? this.deps.clock.now()
      }
    };
    if (!this.keeping) void this.writeViews();
  }

  /** One write at a time. One that ends after its phone was forgotten saved nothing (`PhoneStorage.keep`), and says nothing. */
  private async writeViews(): Promise<void> {
    this.keeping = true;
    while (this.unkept) {
      const { pairingId, view } = this.unkept;
      this.unkept = null;
      let storage: PhoneView['storage'] = 'ok';
      try {
        await this.deps.storage.keep(pairingId, view);
      } catch {
        storage = 'refused';
      }
      if (this.saved?.pairing.pairingId !== pairingId) continue;
      if (storage === 'refused' || this.state.storage === 'refused') this.set({ storage });
    }
    this.keeping = false;
  }

  private unpaired(link: Link): void {
    this.saved = null;
    this.set({ ...nothing(), link, lang: this.state.lang, storage: this.state.storage });
  }

  /** Only for the desktop's own `bye`, which came encrypted. */
  private async removed(): Promise<void> {
    const pairingId = this.saved?.pairing.pairingId;
    this.drop();
    this.unkept = null;
    if (pairingId === undefined) return;
    let mine = true;
    try {
      mine = await this.deps.storage.forget(pairingId);
      // Only once the record is gone: without them the phone couldn't sign in, and hear again that it was removed.
      this.removeKeys(pairingId);
      if (this.stored === pairingId) this.stored = null;
      // An earlier try may have failed, or a write. This deleted all of it.
      if (mine && (this.state.storage === 'kept' || this.state.storage === 'refused')) this.set({ storage: 'ok' });
    } catch {
      this.notDeleted();
    }
    if (!mine) {
      void this.connect();
      return;
    }
    this.unpaired('removed');
  }

  private notDeleted(): boolean {
    if (this.stored !== null) this.set({ storage: 'kept' });
    return this.stored !== null;
  }

  // ── Visibility, Network, Commands & Alerts ─────────────────────────────────

  /**
   * Send `front` only on actual visibility transitions (`C-HIBERNATION`), and reconnect
   * when returning to the foreground to obtain a fresh snapshot before enabling controls.
   */
  front(visible: boolean): void {
    const transitioned = visible !== this.visible;
    const returned = visible && !this.visible;
    this.visible = visible;
    if (this.state.storage === 'unreadable') {
      if (visible) void this.readAgain();
      return;
    }
    if (this.pairingActive || !this.saved) return;
    if (this.state.link === 'removed') return;
    if (this.state.link === 'connected') {
      if (returned) {
        this.attempts = 0;
        void this.connect();
      } else if (transitioned) {
        this.stopWatching();
        this.say({ t: 'front', visible });
      }
      return;
    }
    if (visible) {
      this.attempts = 0;
      void this.connect();
    }
  }

  openAlert(alert: string): void {
    this.tapped = alert;
    this.set({ opened: null });
    if (this.state.link === 'connected') this.say({ t: 'opened', alert });
  }

  send(m: Extract<FromPhone, { t: 'command' | 'ask' }>): boolean {
    if (this.state.link !== 'connected' || !this.socket || !this.session) return false;
    return this.say(m);
  }

  onOutcome(cb: (m: CommandOutcome) => void): () => void {
    this.outcomes.add(cb);
    return () => { this.outcomes.delete(cb); };
  }

  /** After a pairing took the place of another. The callback must not throw. */
  onReplaced(cb: () => void): () => void {
    this.replacements.add(cb);
    return () => { this.replacements.delete(cb); };
  }

  /** Which pairing this is now. The computer chose the device ID and could use one again; the key is this phone's, new each time. */
  pairing(): Pick<SavedPairing, 'deviceId' | 'devicePublicKey'> | null {
    if (!this.saved) return null;
    const { deviceId, devicePublicKey } = this.saved.pairing;
    return { deviceId, devicePublicKey };
  }

  kept(): SentCommand[] { return this.saved?.open ?? []; }

  async keepOpen(open: SentCommand[]): Promise<void> {
    if (!this.saved) return;
    this.saved = { ...this.saved, open };
    await this.deps.storage.keepOpen(this.saved.pairing.pairingId, open);
  }

  /** Returns the number it's sent with. `alerts.n` in the view is that number once the computer has taken it. */
  setAlerts(kinds: AlertKind[], subscription: PushSubscriptionJSON | null): number {
    const n = ++this.alertsSent;
    if (this.state.link === 'connected') this.say({ t: 'alerts', n, kinds, subscription });
    return n;
  }

  online(): void {
    const { link } = this.state;
    if (!this.pairingActive && this.saved && link !== 'connected' && link !== 'replaced' && link !== 'removed') {
      this.attempts = 0;
      void this.connect();
    }
  }

  offline(): void {
    const { link } = this.state;
    if (this.pairingActive || !this.saved || link === 'removed' || link === 'replaced') return;
    this.drop();
    this.set({ link: 'offline', can: [] });
  }

  async forget(): Promise<void> {
    // Nobody was shown what this would delete.
    if (this.state.storage === 'unreadable') return;
    this.stagedInvitation = null;
    this.pairingActive = false;
    this.drop();
    this.unkept = null;
    try {
      await this.deps.storage.forget();
    } catch {
      if (this.notDeleted()) {
        void this.connect();
        return;
      }
    }
    // By now it can be one that was still being saved when this was asked.
    if (this.stored !== null) this.removeKeys(this.stored);
    this.stored = null;
    this.set({ storage: 'ok' });
    this.unpaired('idle');
  }

  stop(): void {
    this.stopped = true;
    this.deps.clock.clearTimeout(this.readTimer);
    this.readTimer = null;
    this.drop();
  }
}
