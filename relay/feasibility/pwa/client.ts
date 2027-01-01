import { PHONE_LIMITS } from '../../../src/shared/phone/limits';
import {
  type NoiseHandshake,
  type NoiseKeyPair,
  type NoiseSession,
  createPairingHandshake,
  createSessionHandshake,
  generateStaticKeyPair,
  readyNoise
} from '../../../src/shared/phone/noise';
import {
  ownVersions, readOpening, versionsRepeated, writeOpening
} from '../../../src/shared/phone/channel';
import {
  RELAY_HEARTBEAT_PING,
  RELAY_HEARTBEAT_PONG,
  RELAY_PROTOCOL_VERSION,
  RELAY_SUBPROTOCOL,
  decodeBase64UrlExact,
  encodeBase64Url
} from '../../../src/shared/phone/relayProtocol';
import { parseRelayInvitation, type RelayInvitation } from '../invitation';

const VERSIONS = ownVersions(RELAY_PROTOCOL_VERSION);
const OPENING = writeOpening(VERSIONS);

function readAnswer(hs: NoiseHandshake, bytes: Uint8Array): void {
  const opening = readOpening(bytes);
  if (!opening || !versionsRepeated(hs.readMessage(opening.handshake), opening.versions)) {
    throw new Error('Incompatible desktop protocol version');
  }
}

export interface FeasibilityPairingRecord {
  schemaVersion: 1;
  routeId: string;
  desktopPublicKeyB64u: string;
  channelId: string;
  devicePublicKeyB64u: string;
  deviceSecretKeyB64u: string;
  renewalToken: string;
  relayOrigin: string;
  pairedAt: number;
}

export interface FeasibilityStore {
  loadPairing(): Promise<FeasibilityPairingRecord | null>;
  savePairing(record: FeasibilityPairingRecord): Promise<void>;
  clearPairing(): Promise<void>;
  loadRelayOrigin(): Promise<string | null>;
  saveRelayOrigin(origin: string): Promise<void>;
}

export type FeasibilityPhase =
  | 'idle'
  | 'pairing'
  | 'paired'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface FeasibilityState {
  phase: FeasibilityPhase;
  paired: boolean;
  pairingVerificationCode: string | null;
  sessionVerificationCode: string | null;
  pongCount: number;
  lastPingRttMs: number | null;
  lastEchoRttMs: number | null;
  reconnectAttempt: number;
  nextRetryMs: number | null;
  lastError: string | null;
}

export interface EchoAck {
  rttMs: number;
  seq: number;
  serverAt: number;
  text: string;
}

export interface ProbeMessage {
  seq: number;
  sentAt: number;
  text: string;
}

export interface WebSocketLike {
  binaryType: string;
  readonly readyState: number;
  readonly protocol?: string;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (ev: { code?: number; reason?: string }) => void): void;
  addEventListener(type: 'error', listener: (ev: unknown) => void): void;
}

export interface FeasibilityClientOptions {
  relayOrigin: string;
  store: FeasibilityStore;
  fetchFn?: typeof fetch;
  createWebSocket?: (url: string, protocols: string[]) => WebSocketLike;
  randomFn?: () => number;
  onStateChange?: (state: FeasibilityState) => void;
  onLog?: (message: string) => void;
  onProbe?: (probe: ProbeMessage) => void;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function perfNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

async function toUint8Array(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }
  return null;
}

/**
 * Capture a QR invitation from the current URL and immediately strip the
 * fragment with `replaceState` before any network activity (`X1` / `C-LOGGING`).
 */
export function captureAndStripInvitation(
  href: string,
  replaceState: (url: string) => void,
  options: { allowInsecureLocalhost?: boolean } = {}
): { invitation: RelayInvitation | null; error: string | null; hadFragment: boolean } {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { invitation: null, error: 'Malformed page URL', hadFragment: false };
  }
  if (!url.hash || url.hash.length <= 1) {
    return { invitation: null, error: null, hadFragment: false };
  }
  replaceState(url.pathname + url.search);
  const parsed = parseRelayInvitation(href, options);
  if (!parsed.ok) {
    return { invitation: null, error: parsed.error, hadFragment: true };
  }
  return { invitation: parsed.value, error: null, hadFragment: true };
}

/** Compute jittered exponential backoff strictly bounded within [1s, 60s]. */
export function computeJitteredBackoffMs(attempt: number, randomFn: () => number = Math.random): number {
  const min = PHONE_LIMITS.relayBackoffMinMs;
  const max = PHONE_LIMITS.relayBackoffMaxMs;
  const safeAttempt = Math.max(0, Math.min(10, Math.floor(attempt)));
  const exp = Math.min(max, min * Math.pow(2, safeAttempt));
  const r = Math.min(1, Math.max(0, randomFn()));
  const jittered = Math.round(exp * (0.5 + 0.5 * r));
  return Math.min(max, Math.max(min, jittered));
}

declare const __DEFAULT_RELAY_ORIGIN__: string | undefined;

export function deriveDefaultRelayOrigin(pageOrigin: string): string {
  if (typeof __DEFAULT_RELAY_ORIGIN__ === 'string' && __DEFAULT_RELAY_ORIGIN__.length > 0) {
    return __DEFAULT_RELAY_ORIGIN__;
  }
  try {
    const url = new URL(pageOrigin);
    if (url.hostname.startsWith('phone-staging.')) {
      return `${url.protocol}//relay-staging.${url.hostname.slice('phone-staging.'.length)}`;
    }
    if (url.hostname.startsWith('phone.')) {
      return `${url.protocol}//relay.${url.hostname.slice('phone.'.length)}`;
    }
    if (url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) {
      return `http://${url.hostname}:8787`;
    }
  } catch {
    // fallback below
  }
  return 'https://relay-staging.officespecies.com';
}

export class MemoryFeasibilityStore implements FeasibilityStore {
  private pairing: FeasibilityPairingRecord | null = null;
  private relayOrigin: string | null = null;

  async loadPairing(): Promise<FeasibilityPairingRecord | null> {
    return this.pairing ? { ...this.pairing } : null;
  }

  async savePairing(record: FeasibilityPairingRecord): Promise<void> {
    this.pairing = { ...record };
  }

  async clearPairing(): Promise<void> {
    this.pairing = null;
  }

  async loadRelayOrigin(): Promise<string | null> {
    return this.relayOrigin;
  }

  async saveRelayOrigin(origin: string): Promise<void> {
    this.relayOrigin = origin;
  }
}

export class IndexedDbFeasibilityStore implements FeasibilityStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('office-species-feasibility', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('pairing')) {
          db.createObjectStore('pairing');
        }
        if (!db.objectStoreNames.contains('prefs')) {
          db.createObjectStore('prefs');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });
    return this.dbPromise;
  }

  private async get<T>(storeName: string, key: string): Promise<T | null> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
    });
  }

  private async put(storeName: string, key: string, value: unknown): Promise<void> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('IndexedDB write failed'));
    });
  }

  private async del(storeName: string, key: string): Promise<void> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('IndexedDB delete failed'));
    });
  }

  async loadPairing(): Promise<FeasibilityPairingRecord | null> {
    const rec = await this.get<FeasibilityPairingRecord>('pairing', 'current');
    if (!rec || rec.schemaVersion !== 1) return null;
    return rec;
  }

  async savePairing(record: FeasibilityPairingRecord): Promise<void> {
    await this.put('pairing', 'current', record);
  }

  async clearPairing(): Promise<void> {
    await this.del('pairing', 'current');
  }

  async loadRelayOrigin(): Promise<string | null> {
    return this.get<string>('prefs', 'relayOrigin');
  }

  async saveRelayOrigin(origin: string): Promise<void> {
    await this.put('prefs', 'relayOrigin', origin);
  }
}

function toWsOrigin(httpOrigin: string): string {
  const url = new URL(httpOrigin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.origin;
}

export class FeasibilityPhoneClient {
  private relayOrigin: string;
  private readonly store: FeasibilityStore;
  private readonly fetchFn: typeof fetch;
  private readonly createWebSocket: (url: string, protocols: string[]) => WebSocketLike;
  private readonly randomFn: () => number;
  private readonly onStateChange?: (state: FeasibilityState) => void;
  private readonly onLog?: (message: string) => void;
  public onProbe?: (probe: ProbeMessage) => void;

  private pairing: FeasibilityPairingRecord | null = null;
  private ws: WebSocketLike | null = null;
  private session: NoiseSession | null = null;
  private activeTicket: { ticket: string; expiresAt: number } | null = null;
  private autoReconnect = false;
  private manualDisconnect = false;
  private connecting = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private echoSeq = 0;

  private pendingPings: Array<{
    sentAtPerf: number;
    resolve: (res: { rttMs: number; pongCount: number }) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private pendingEchoes = new Map<
    string,
    {
      sentAtPerf: number;
      resolve: (ack: EchoAck) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private state: FeasibilityState = {
    phase: 'idle',
    paired: false,
    pairingVerificationCode: null,
    sessionVerificationCode: null,
    pongCount: 0,
    lastPingRttMs: null,
    lastEchoRttMs: null,
    reconnectAttempt: 0,
    nextRetryMs: null,
    lastError: null
  };

  constructor(opts: FeasibilityClientOptions) {
    this.relayOrigin = new URL(opts.relayOrigin).origin;
    this.store = opts.store;
    this.fetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init));
    this.createWebSocket = opts.createWebSocket ?? ((url, protocols) => new WebSocket(url, protocols));
    this.randomFn = opts.randomFn ?? Math.random;
    this.onStateChange = opts.onStateChange;
    this.onLog = opts.onLog;
    this.onProbe = opts.onProbe;
  }

  getState(): FeasibilityState {
    return { ...this.state };
  }

  getRelayOrigin(): string {
    return this.relayOrigin;
  }

  async setRelayOrigin(origin: string): Promise<void> {
    this.relayOrigin = new URL(origin).origin;
    await this.store.saveRelayOrigin(this.relayOrigin);
  }

  enableAutoReconnect(enabled: boolean): void {
    this.autoReconnect = enabled;
    if (!enabled && this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private log(msg: string): void {
    this.onLog?.(msg);
  }

  private updateState(patch: Partial<FeasibilityState>): void {
    this.state = { ...this.state, ...patch };
    this.onStateChange?.(this.getState());
  }

  async init(): Promise<FeasibilityPairingRecord | null> {
    await readyNoise();
    const savedOrigin = await this.store.loadRelayOrigin();
    if (savedOrigin) {
      try {
        this.relayOrigin = new URL(savedOrigin).origin;
      } catch {
        // ignore invalid stored origin
      }
    }
    this.pairing = await this.store.loadPairing();
    this.updateState({ paired: this.pairing !== null });
    return this.pairing;
  }

  async connectWithInvitation(invitation: RelayInvitation): Promise<{
    pairingVerificationCode: string;
    sessionVerificationCode: string;
    pairing: FeasibilityPairingRecord;
  }> {
    await readyNoise();
    await this.disconnect(false);
    this.manualDisconnect = false;
    this.updateState({
      phase: 'pairing',
      lastError: null,
      pairingVerificationCode: null,
      sessionVerificationCode: null
    });

    const deviceKeys = generateStaticKeyPair();
    const hs = createPairingHandshake({
      role: 'phone',
      opening: OPENING,
      routeId: invitation.routeId,
      localStatic: deviceKeys,
      remoteStaticPublicKey: invitation.desktopPublicKey,
      pairingSecret: invitation.pairingSecret
    });

    const wsUrl = `${toWsOrigin(this.relayOrigin)}/v1/ws/phone?route=${encodeURIComponent(invitation.routeId)}`;
    const pairWs = this.createWebSocket(wsUrl, [RELAY_SUBPROTOCOL, `ticket.${invitation.pairingTicket}`]);
    pairWs.binaryType = 'arraybuffer';

    try {
      const pairedPayload = await this.runPairingExchange(pairWs, hs, (code) => {
        this.updateState({ pairingVerificationCode: code });
        this.log(`Pairing verification code ready (${code})`);
      });

      const record: FeasibilityPairingRecord = {
        schemaVersion: 1,
        routeId: invitation.routeId,
        desktopPublicKeyB64u: invitation.desktopPublicKeyB64u,
        channelId: pairedPayload.channelId,
        devicePublicKeyB64u: encodeBase64Url(deviceKeys.publicKey),
        deviceSecretKeyB64u: encodeBase64Url(deviceKeys.secretKey),
        renewalToken: pairedPayload.renewalToken,
        relayOrigin: this.relayOrigin,
        pairedAt: Date.now()
      };

      await this.store.savePairing(record);
      this.pairing = record;
      const pairingCode = this.state.pairingVerificationCode ?? '';
      this.updateState({ phase: 'paired', paired: true });
      this.log('Pairing credentials received; switching to Noise KK session channel');

      try {
        pairWs.close(1000, 'pairing complete');
      } catch {
        // ignore
      }

      const sessionRes = await this.connectPaired(pairedPayload.phoneTicket, pairedPayload.expiresAt);
      return {
        pairingVerificationCode: pairingCode,
        sessionVerificationCode: sessionRes.verificationCode,
        pairing: record
      };
    } catch (err) {
      hs.destroy();
      try {
        pairWs.close(1000, 'pairing failed');
      } catch {
        // ignore
      }
      const message = err instanceof Error ? err.message : 'Pairing failed';
      this.updateState({ phase: 'error', lastError: message });
      throw err;
    }
  }

  private runPairingExchange(
    ws: WebSocketLike,
    hs: NoiseHandshake,
    onVerificationCode: (code: string) => void
  ): Promise<{ channelId: string; phoneTicket: string; expiresAt: number; renewalToken: string }> {
    return new Promise((resolve, reject) => {
      let step: 'await-msg2' | 'await-paired' | 'done' = 'await-msg2';
      let pairSession: NoiseSession | null = null;
      const timer = setTimeout(() => {
        if (step !== 'done') {
          pairSession?.destroy();
          reject(new Error('Pairing handshake timed out'));
        }
      }, 15_000);

      const fail = (err: Error) => {
        if (step === 'done') return;
        step = 'done';
        clearTimeout(timer);
        pairSession?.destroy();
        reject(err);
      };

      ws.addEventListener('open', () => {
        try {
          if (ws.protocol && ws.protocol !== RELAY_SUBPROTOCOL) {
            fail(new Error(`Unexpected subprotocol: ${ws.protocol}`));
            return;
          }
          const helloBytes = textEncoder.encode(
            JSON.stringify({ type: 'pair-hello' })
          );
          const msg1 = writeOpening(VERSIONS, hs.writeMessage(helloBytes));
          ws.send(msg1);
          this.log('Sent Noise IKpsk1 message 1');
        } catch (err) {
          fail(err instanceof Error ? err : new Error('Failed to send pairing message 1'));
        }
      });

      ws.addEventListener('message', async (ev) => {
        if (step === 'done') return;
        const bytes = await toUint8Array(ev.data);
        if (!bytes) return;
        try {
          if (step === 'await-msg2') {
            readAnswer(hs, bytes);
            pairSession = hs.split();
            const code = pairSession.verificationCode();
            onVerificationCode(code);
            step = 'await-paired';
            return;
          }
          if (step === 'await-paired' && pairSession) {
            const pt = pairSession.decrypt(bytes);
            const msg = JSON.parse(textDecoder.decode(pt)) as Record<string, unknown>;
            if (
              msg.type !== 'paired' ||
              typeof msg.channelId !== 'string' ||
              typeof msg.phoneTicket !== 'string' ||
              typeof msg.expiresAt !== 'number' ||
              typeof msg.renewalToken !== 'string'
            ) {
              fail(new Error('Malformed paired credential frame'));
              return;
            }
            step = 'done';
            clearTimeout(timer);
            pairSession.destroy();
            resolve({
              channelId: msg.channelId,
              phoneTicket: msg.phoneTicket,
              expiresAt: msg.expiresAt,
              renewalToken: msg.renewalToken
            });
          }
        } catch (err) {
          fail(err instanceof Error ? err : new Error('Pairing frame error'));
        }
      });

      ws.addEventListener('close', (ev) => {
        if (step !== 'done') {
          fail(new Error(`Pairing socket closed (${ev.code ?? 1006})`));
        }
      });

      ws.addEventListener('error', () => {
        if (step !== 'done') {
          fail(new Error('Pairing WebSocket error'));
        }
      });
    });
  }

  async connectPaired(
    initialTicket?: string,
    initialExpiresAt?: number
  ): Promise<{ verificationCode: string }> {
    await readyNoise();
    if (!this.pairing) {
      this.pairing = await this.store.loadPairing();
    }
    if (!this.pairing) {
      throw new Error('No paired installation stored');
    }

    await this.disconnect(false);
    this.manualDisconnect = false;
    this.connecting = true;
    this.updateState({ phase: 'connecting', lastError: null, nextRetryMs: null });

    try {
      const pairing = this.pairing;
      const desktopPub = decodeBase64UrlExact(pairing.desktopPublicKeyB64u, 32);
      const devicePub = decodeBase64UrlExact(pairing.devicePublicKeyB64u, 32);
      const deviceSec = decodeBase64UrlExact(pairing.deviceSecretKeyB64u, 32);
      if (!desktopPub || !devicePub || !deviceSec) {
        throw new Error('Corrupt stored device keys');
      }
      const localStatic: NoiseKeyPair = { publicKey: devicePub, secretKey: deviceSec };

      let ticket = initialTicket;
      let expiresAt = initialExpiresAt;
      if (!ticket || !expiresAt || expiresAt - Date.now() < 10_000) {
        if (this.activeTicket && this.activeTicket.expiresAt - Date.now() >= 10_000) {
          ticket = this.activeTicket.ticket;
          expiresAt = this.activeTicket.expiresAt;
        } else {
          const renewed = await this.renewPhoneTicket(pairing);
          ticket = renewed.ticket;
          expiresAt = renewed.expiresAt;
        }
      }
      if (this.manualDisconnect) {
        throw new Error('Disconnected');
      }
      this.activeTicket = { ticket, expiresAt };

      const hs = createSessionHandshake({
        role: 'phone',
        opening: OPENING,
        routeId: pairing.routeId,
        channelId: pairing.channelId,
        localStatic,
        remoteStaticPublicKey: desktopPub
      });

      const wsUrl = `${toWsOrigin(this.relayOrigin)}/v1/ws/phone?route=${encodeURIComponent(pairing.routeId)}`;
      const ws = this.createWebSocket(wsUrl, [RELAY_SUBPROTOCOL, `ticket.${ticket}`]);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      return await new Promise<{ verificationCode: string }>((resolve, reject) => {
        let handshakeDone = false;
        const timer = setTimeout(() => {
          if (!handshakeDone) {
            hs.destroy();
            try {
              ws.close(1000, 'kk handshake timeout');
            } catch {
              // ignore
            }
            reject(new Error('Noise KK handshake timed out'));
          }
        }, 15_000);

        const failHandshake = (err: Error) => {
          if (handshakeDone) return;
          handshakeDone = true;
          clearTimeout(timer);
          hs.destroy();
          if (!this.manualDisconnect) {
            this.updateState({ phase: 'error', lastError: err.message });
          }
          reject(err);
        };

        ws.addEventListener('open', () => {
          if (this.ws !== ws) return;
          try {
            if (ws.protocol && ws.protocol !== RELAY_SUBPROTOCOL) {
              failHandshake(new Error(`Unexpected subprotocol: ${ws.protocol}`));
              return;
            }
            const hello = textEncoder.encode(
              JSON.stringify({ type: 'hello' })
            );
            ws.send(writeOpening(VERSIONS, hs.writeMessage(hello)));
            this.log('WebSocket open; sent Noise KK message 1');
          } catch (err) {
            failHandshake(err instanceof Error ? err : new Error('Failed to send KK msg1'));
          }
        });

        ws.addEventListener('message', async (ev) => {
          if (this.ws !== ws) return;
          if (typeof ev.data === 'string') {
            if (ev.data === RELAY_HEARTBEAT_PONG) {
              const pending = this.pendingPings.shift();
              if (pending) {
                clearTimeout(pending.timer);
                const rttMs = Math.max(0, Math.round((perfNow() - pending.sentAtPerf) * 10) / 10);
                const pongCount = this.state.pongCount + 1;
                this.updateState({ pongCount, lastPingRttMs: rttMs });
                this.log(`Edge pong received (rtt=${rttMs}ms)`);
                pending.resolve({ rttMs, pongCount });
              }
            }
            return;
          }

          const bytes = await toUint8Array(ev.data);
          if (!bytes) return;

          if (!handshakeDone) {
            try {
              readAnswer(hs, bytes);
              const session = hs.split();
              this.session = session;
              handshakeDone = true;
              clearTimeout(timer);
              const code = session.verificationCode();
              this.updateState({
                phase: 'connected',
                paired: true,
                sessionVerificationCode: code,
                reconnectAttempt: 0,
                nextRetryMs: null,
                lastError: null
              });
              this.log(`Noise KK session established (code=${code})`);
              resolve({ verificationCode: code });
            } catch (err) {
              failHandshake(err instanceof Error ? err : new Error('Noise KK handshake failed'));
            }
            return;
          }

          this.handleSessionMessage(bytes);
        });

        ws.addEventListener('close', (ev) => {
          const isCurrent = this.ws === ws;
          if (isCurrent) {
            this.ws = null;
            this.clearSessionAndPending('Socket closed');
          }
          const code = ev.code ?? 1006;
          if (!handshakeDone) {
            failHandshake(new Error(`WebSocket closed during handshake (${code})`));
            if (isCurrent && !this.manualDisconnect && this.autoReconnect) {
              this.scheduleReconnect();
            }
            return;
          }
          if (!isCurrent) return;
          this.log(`WebSocket closed (code=${code})`);
          if (!this.manualDisconnect && this.autoReconnect) {
            this.scheduleReconnect();
          } else {
            this.updateState({ phase: 'disconnected' });
          }
        });

        ws.addEventListener('error', () => {
          if (this.ws !== ws) return;
          this.log('WebSocket transport error');
        });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection failed';
      if (!this.manualDisconnect) {
        this.updateState({ phase: 'error', lastError: msg });
      }
      throw err;
    } finally {
      this.connecting = false;
    }
  }

  private async renewPhoneTicket(
    pairing: FeasibilityPairingRecord
  ): Promise<{ ticket: string; expiresAt: number }> {
    this.log('Renewing phone WebSocket ticket');
    const res = await this.fetchFn(`${this.relayOrigin}/v1/tickets`, {
      method: 'POST',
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
    if (!res.ok) {
      throw new Error(`Ticket renewal failed (${res.status})`);
    }
    const json = (await res.json()) as { ticket?: string; expiresAt?: number };
    if (typeof json.ticket !== 'string' || typeof json.expiresAt !== 'number') {
      throw new Error('Malformed ticket renewal response');
    }
    return { ticket: json.ticket, expiresAt: json.expiresAt };
  }

  private handleSessionMessage(bytes: Uint8Array): void {
    if (!this.session) return;
    let msg: Record<string, unknown>;
    try {
      const pt = this.session.decrypt(bytes);
      msg = JSON.parse(textDecoder.decode(pt)) as Record<string, unknown>;
    } catch {
      this.log('Rejected tampered or out-of-order encrypted frame');
      this.ws?.close(1008, 'decrypt failed');
      return;
    }

    if (msg.type === 'echo-ack' && typeof msg.id === 'string') {
      const pending = this.pendingEchoes.get(msg.id);
      if (pending) {
        this.pendingEchoes.delete(msg.id);
        clearTimeout(pending.timer);
        const rttMs = Math.max(0, Math.round((perfNow() - pending.sentAtPerf) * 10) / 10);
        this.updateState({ lastEchoRttMs: rttMs });
        this.log(`Encrypted echo-ack received (rtt=${rttMs}ms)`);
        pending.resolve({
          rttMs,
          seq: typeof msg.seq === 'number' ? msg.seq : 0,
          serverAt: typeof msg.serverAt === 'number' ? msg.serverAt : Date.now(),
          text: typeof msg.text === 'string' ? msg.text : ''
        });
      }
      return;
    }

    if (msg.type === 'probe' && typeof msg.text === 'string') {
      const probe: ProbeMessage = {
        seq: typeof msg.seq === 'number' ? msg.seq : 0,
        sentAt: typeof msg.sentAt === 'number' ? msg.sentAt : Date.now(),
        text: msg.text
      };
      this.log(`Encrypted probe received (seq=${probe.seq})`);
      this.onProbe?.(probe);
    }
  }

  async sendEdgePing(timeoutMs = 5000): Promise<{ rttMs: number; pongCount: number }> {
    if (!this.ws || this.ws.readyState !== 1) {
      throw new Error('WebSocket not connected');
    }
    const ws = this.ws;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pendingPings.findIndex((p) => p.timer === timer);
        if (idx >= 0) this.pendingPings.splice(idx, 1);
        reject(new Error('Edge ping timed out'));
      }, timeoutMs);
      this.pendingPings.push({ sentAtPerf: perfNow(), resolve, reject, timer });
      ws.send(RELAY_HEARTBEAT_PING);
    });
  }

  async sendEncryptedEcho(text: string, timeoutMs = 5000): Promise<EchoAck> {
    if (!this.ws || this.ws.readyState !== 1 || !this.session) {
      throw new Error('Encrypted Noise KK session not connected');
    }
    this.echoSeq += 1;
    const seq = this.echoSeq;
    const id = `echo-${seq}-${Math.floor(this.randomFn() * 1e9)}`;
    const frame = textEncoder.encode(
      JSON.stringify({ type: 'echo', id, seq, sentAt: Date.now(), text })
    );
    const ciphertext = this.session.encrypt(frame);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingEchoes.delete(id);
        reject(new Error('Encrypted echo timed out'));
      }, timeoutMs);
      this.pendingEchoes.set(id, { sentAtPerf: perfNow(), resolve, reject, timer });
      this.ws!.send(ciphertext);
    });
  }

  async sendVisibilityFront(visible: boolean): Promise<void> {
    if (!this.ws || this.ws.readyState !== 1 || !this.session) return;
    const ciphertext = this.session.encrypt(
      textEncoder.encode(JSON.stringify({ type: 'front', visible }))
    );
    this.ws.send(ciphertext);
    this.log(`Visibility transition sent (visible=${visible})`);
  }

  async startAutoConnect(): Promise<void> {
    if (this.connecting) return;
    try {
      await this.connectPaired();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reconnect failed';
      if (!this.manualDisconnect) {
        this.updateState({ phase: 'error', lastError: msg });
        if (this.autoReconnect) {
          this.scheduleReconnect();
        }
      }
    }
  }

  triggerImmediateReconnectIfNeeded(): void {
    if (this.manualDisconnect || !this.pairing) return;
    if (this.connecting) return;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    void this.startAutoConnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.manualDisconnect || !this.pairing) return;
    const attempt = this.state.reconnectAttempt;
    const delayMs = computeJitteredBackoffMs(attempt, this.randomFn);
    this.updateState({
      phase: 'reconnecting',
      reconnectAttempt: attempt + 1,
      nextRetryMs: delayMs
    });
    this.log(`Scheduling reconnect attempt ${attempt + 1} in ${delayMs}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualDisconnect || !this.pairing) return;
      void this.connectPaired().catch((err) => {
        const msg = err instanceof Error ? err.message : 'Reconnect failed';
        this.updateState({ lastError: msg });
        if (!this.manualDisconnect && this.autoReconnect) {
          this.scheduleReconnect();
        }
      });
    }, delayMs);
  }

  private clearSessionAndPending(reason: string): void {
    if (this.session) {
      this.session.destroy();
      this.session = null;
    }
    while (this.pendingPings.length > 0) {
      const p = this.pendingPings.shift()!;
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    for (const [id, pending] of this.pendingEchoes.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pendingEchoes.delete(id);
    }
  }

  async disconnect(markManual = true): Promise<void> {
    if (markManual) {
      this.manualDisconnect = true;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
    }
    this.clearSessionAndPending('Disconnected');
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, 'client disconnect');
      } catch {
        // ignore
      }
    }
    if (markManual) {
      this.updateState({ phase: 'disconnected', nextRetryMs: null });
    }
  }

  async resetPairing(): Promise<void> {
    await this.disconnect(true);
    this.pairing = null;
    this.activeTicket = null;
    await this.store.clearPairing();
    this.updateState({
      phase: 'idle',
      paired: false,
      pairingVerificationCode: null,
      sessionVerificationCode: null,
      pongCount: 0,
      lastPingRttMs: null,
      lastEchoRttMs: null,
      reconnectAttempt: 0,
      nextRetryMs: null,
      lastError: null
    });
    this.log('Cleared stored pairing credentials');
  }
}
