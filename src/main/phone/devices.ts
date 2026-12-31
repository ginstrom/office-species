/**
 * THE PHONES THAT ARE LET IN, and the codes that let one in.
 *
 * `<userData>/phone/secrets.json` is a sealed store (../sealedStore.ts) of its
 * own, with its own key file and a use of its own, so nothing sealed elsewhere
 * can be put here. All phones are ONE value and the office's keys another, so
 * an agent that writes the file cannot drop or bring back a single phone. Both
 * carry the same random stamp, new at each save, so it cannot pair an older
 * value with a current one either.
 *
 * While the app runs, memory is the truth: the file is read once and every save
 * writes both values. Anything that grants (a phone, a permission, new keys)
 * takes effect only once it is saved. Anything that takes away holds at once,
 * saved or not, and is saved at the next chance.
 *
 * What this does not stop: a whole older copy of the file, put back, is taken at
 * the next start, with whatever phones and permissions it held then. Nothing the
 * app can write is out of an agent's reach, so there is nowhere to keep a counter.
 * Nor can it stop a program of the same user that reads an unlocked keyring, where
 * the system lets it: that one can seal whatever the app can.
 *
 * Electron free: the folder, the cipher and the clock are handed in.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { SecretCipher } from '../../core/secrets';
import type { SecretUse } from '../../core/sealedSecrets';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import type { AlertKind, Permission, PhoneKind } from '../../shared/phone/protocol';
import { decodeBase64UrlExact, encodeRelayInvitation } from '../../shared/phone/relayProtocol';
import { createSealedStore } from '../sealedStore';
import { REMOTE_APPROVALS } from './remoteApprovals';

export interface PhoneDevice {
  id: string; name: string; kind: PhoneKind; publicKey: string; can: Permission[]; pairedAt: number; lastSeen?: number;
  alerts: { kinds: AlertKind[]; subscription: PushSubscriptionJSON | null; stopped: boolean };
  channelId: string;
  renewalTokenHash?: string;
}
export interface PhoneRelayConfig {
  version: 2;
  routeId: string;
  desktopPublicKey: string;
  desktopSecretKey: string;
  desktopToken: string;
  relayOrigin: string;
  pwaOrigin: string;
}
export interface PhoneKeys {
  push?: { publicKey: string; privateKey: string };
  relay?: PhoneRelayConfig;
}
export type DeviceChange = { id: string; what: 'added' | 'permissions' | 'removed' | 'alerts' | 'name' };

export interface DeviceStore {
  state(): 'ready' | 'no-sealing' | 'damaged';
  list(): PhoneDevice[];
  get(id: string): PhoneDevice | undefined;
  /** Replaces any other code, and drops a request that is waiting. */
  newCode(): { code: string; until: number };
  /** Replaces any active invitation or code, and drops a pending candidate. */
  newInvitation(pairingTicket: string, lang: string): { url: string; secret: Uint8Array; until: number };
  /** No code or invitation works and no request waits. */
  endCode(): void;
  tryCode(code: string, phone: { publicKey: string; kind: PhoneKind; nonce: string }): { request: string; check: string } | null;
  beginCandidate(phone: { publicKey: string; kind: PhoneKind; verificationCode: string }): { request: string; check: string } | null;
  waiting(): { request: string; check: string; kind: PhoneKind } | null;
  confirm(request: string, name: string, options?: { replaceId?: string }): PhoneDevice | null;
  decline(request: string): void;
  permit(id: string, can: Permission[]): boolean;
  rename(id: string, name: string): boolean;
  setAlerts(id: string, a: PhoneDevice['alerts']): void;
  seen(id: string, at: number): void;
  remove(id: string): boolean;
  /** False when it is not saved yet. */
  removeAll(): boolean;
  /** Clears pending invitations, revokes all devices, and clears relay config on full reset. */
  rotateRelay(): void;
  keys(): PhoneKeys;
  setKeys(k: PhoneKeys): void;
  onChange(cb: (e: DeviceChange) => void): () => void;
}

export interface DeviceStoreDeps {
  /** `<userData>/phone`. */
  dir: string;
  /** The host's cipher, asked on every use. */
  cipher: () => SecretCipher;
  /** `safeStorage.getSelectedStorageBackend()` on Linux; nothing elsewhere. */
  backend?: () => string | undefined;
  /** False: 'approve' can't be given, and one on file isn't shown to anything that asks. */
  remoteApprovals?: boolean;
  now?: () => number;
  log?: (line: string) => void;
}

const USE: SecretUse = { kind: 'phone' };
const DEVICES = 'phone:devices';
const KEYS = 'phone:keys';
const PROBE = 'phone-store-probe';
const NAME_MAX = 40;
const SEEN_SAVE_MS = 60_000;
const FAILURE_LOG_MS = 60_000;

/** A name as it is shown: no control or direction changing characters. */
const cleanName = (name: string): string => name.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim().slice(0, NAME_MAX).trim();

/** The four digits both screens show (contracts.md, P1). */
const checkDigits = (publicKey: string, nonce: string): string => {
  const digest = createHash('sha256').update(Buffer.from(publicKey, 'base64url')).update(Buffer.from(nonce, 'base64url')).digest();
  return String(digest.readUInt32BE(0) % 10_000).padStart(4, '0');
};

/** By the bytes: the last character has bits to spare, so one key can be written more than one way. */
export const samePublicKey = (a: string, b: string): boolean => Buffer.from(a, 'base64url').equals(Buffer.from(b, 'base64url'));

const sameCode = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const generatePairingSecretBytes = (): Uint8Array => {
  let secret: Uint8Array;
  do {
    secret = new Uint8Array(randomBytes(32));
  } while (secret.every((b) => b === 0));
  return secret;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isDevice = (v: unknown): v is PhoneDevice =>
  isRecord(v)
  && typeof v.id === 'string'
  && typeof v.name === 'string'
  && typeof v.publicKey === 'string'
  && Array.isArray(v.can)
  && isRecord(v.alerts)
  && (v.channelId === undefined || typeof v.channelId === 'string')
  && (v.renewalTokenHash === undefined || typeof v.renewalTokenHash === 'string');
const isRelayConfig = (v: unknown): v is PhoneRelayConfig =>
  isRecord(v)
  && v.version === 2
  && isNonEmptyString(v.routeId)
  && isNonEmptyString(v.desktopPublicKey)
  && isNonEmptyString(v.desktopSecretKey)
  && isNonEmptyString(v.desktopToken)
  && isNonEmptyString(v.relayOrigin)
  && isNonEmptyString(v.pwaOrigin);

/**
 * On Linux (where there is a `backend`), `decryptString` picks its key by the
 * ciphertext's own prefix, and two of those keys are no secret: `v10` is fixed
 * in Chromium, and an empty password is tried after the keyring's. So only what
 * the system would seal itself, byte for byte, is opened. Chromium's IV there is
 * fixed, which makes that the same bytes each time.
 */
function ownSealOnly(host: SecretCipher): SecretCipher {
  return {
    available: () => host.available(),
    encrypt: (text) => host.encrypt(text),
    decrypt: (bytes) => {
      const text = host.decrypt(bytes);
      if (!host.encrypt(text).equals(bytes)) throw new Error('not sealed by this system');
      return text;
    }
  };
}

export function createDeviceStore(deps: DeviceStoreDeps): DeviceStore {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(line));
  const remoteApprovals = deps.remoteApprovals ?? REMOTE_APPROVALS;
  const file = join(deps.dir, 'secrets.json');
  const keyFile = join(deps.dir, 'secret-store.key');
  const cipher = (): SecretCipher => (deps.backend?.() === undefined ? deps.cipher() : ownSealOnly(deps.cipher()));
  const sealed = createSealedStore({ secretsFile: file, keyFile, cipher, now });

  let devices: PhoneDevice[] = [];
  let keys: PhoneKeys = {};
  let loaded = false;
  let damaged = false;
  /** Something was taken away that the file still holds. */
  let unsaved = false;
  /** Every phone was removed before the file could be opened. */
  let wipe = false;
  let wipeRelay = false;
  let failureLoggedAt = -Infinity;
  let code: { code: string; until: number; tries: number } | null = null;
  let invitation: { until: number } | null = null;
  let pending: { request: string; check: string; kind: PhoneKind; publicKey: string; until?: number } | null = null;
  let seenSavedAt = -Infinity;
  const listeners = new Set<(e: DeviceChange) => void>();

  /** Whether the system really encrypts, right now. A keychain that does not answer does not. */
  function sealing(): boolean {
    try {
      const host = deps.cipher();
      return host.available() && deps.backend?.() !== 'basic_text' && host.decrypt(host.encrypt(PROBE)) === PROBE;
    } catch {
      return false;
    }
  }

  function setAside(): void {
    const base = `${file}.unreadable-${now()}`;
    let to = base;
    for (let n = 1; existsSync(to); n++) to = `${base}-${n}`;
    try {
      renameSync(file, to);
      chmodSync(to, 0o600);
      log('[phone] the file of paired phones could not be opened; it was set aside');
    } catch {
      log('[phone] the file of paired phones could not be opened or set aside');
    }
  }

  /** False when the system won't let the files be read now. That says nothing about what is in them. */
  function readable(): boolean {
    for (const name of [file, keyFile]) {
      try {
        closeSync(openSync(name, 'r'));
      } catch (e) {
        if (['EACCES', 'EPERM', 'EIO', 'EBUSY', 'EMFILE', 'ENFILE'].includes((e as NodeJS.ErrnoException).code ?? '')) return false;
      }
    }
    return true;
  }

  /** What the file holds, or null when there is a file and it is not wholly ours. */
  function read(): { devices: PhoneDevice[]; keys: PhoneKeys } | null {
    try {
      if (!lstatSync(file, { throwIfNoEntry: false })) return { devices: [], keys: {} };
      // Both are written together, with one stamp: anything else has been changed.
      const phones: unknown = JSON.parse(sealed.get(DEVICES, USE) ?? '');
      const office: unknown = JSON.parse(sealed.get(KEYS, USE) ?? '');
      if (!isRecord(phones) || !isRecord(office) || typeof phones.stamp !== 'string' || phones.stamp !== office.stamp) return null;
      const { devices: list } = phones;
      if (!Array.isArray(list) || list.length > PHONE_LIMITS.phones || !list.every(isDevice) || !isRecord(office.keys)) return null;
      if (office.keys.relay !== undefined && !isRelayConfig(office.keys.relay)) return null;
      const { push, relay, chain } = office.keys as PhoneKeys & { chain?: unknown };
      // 0.1.x served phones itself: it kept its certificate keys here (`chain`), and its phones have no channel.
      const phonesHere = list.filter((d) => d.channelId);
      const old = chain !== undefined || phonesHere.length < list.length;
      if (old) unsaved = true;
      if (old && !relay) {
        log('[phone] the phones and keys of an older version were removed');
        return { devices: [], keys: {} };
      }
      return { devices: phonesHere, keys: { ...(push ? { push } : {}), ...(relay ? { relay } : {}) } };
    } catch {
      return null;
    }
  }

  /** Writes both values. A failure is logged once a minute at most. */
  function write(nextDevices: PhoneDevice[], nextKeys: PhoneKeys): boolean {
    let ok = false;
    if (loaded && sealing()) {
      try {
        mkdirSync(deps.dir, { recursive: true, mode: 0o700 });
        chmodSync(deps.dir, 0o700);
        const stamp = randomBytes(12).toString('base64url');
        ok = sealed.setMany([
          { ref: DEVICES, use: USE, plaintext: JSON.stringify({ stamp, devices: nextDevices }) },
          { ref: KEYS, use: USE, plaintext: JSON.stringify({ stamp, keys: nextKeys }) }
        ], []).ok;
      } catch { /* reported below */ }
    }
    if (ok) {
      damaged = false;
      unsaved = false;
      failureLoggedAt = -Infinity;
    } else if (now() - failureLoggedAt >= FAILURE_LOG_MS) {
      failureLoggedAt = now();
      log('[phone] the paired phones could not be saved');
    }
    return ok;
  }

  /**
   * Read once, at the first moment the system can open it, and write what was
   * taken away and is not saved yet. True when the system can encrypt.
   */
  function ready(): boolean {
    if (!sealing()) return false;
    if (!loaded) {
      if (!readable()) return false;
      const got = read();
      // The keyring can lock between the first look and the read.
      if (!got && !sealing()) return false;
      loaded = true;
      if (got) ({ devices, keys } = got);
      else {
        damaged = true;
        setAside();
      }
      if (wipe && devices.length > 0) {
        devices = [];
        unsaved = true;
      }
      if (wipeRelay && keys.relay !== undefined) {
        const nextKeys = { ...keys };
        delete nextKeys.relay;
        keys = nextKeys;
        unsaved = true;
      }
      wipe = false;
      wipeRelay = false;
    }
    if (unsaved) write(devices, keys);
    return true;
  }

  /** For what takes away: it holds now, and is saved now or at the next chance. */
  function takeAway(next: PhoneDevice[]): boolean {
    devices = next;
    unsaved = true;
    return write(devices, keys);
  }

  function emit(what: DeviceChange['what'], id: string): void {
    for (const cb of [...listeners]) {
      try { cb({ id, what }); } catch { log('[phone] a listener for phone changes failed'); }
    }
  }

  const find = (id: string): PhoneDevice | undefined => {
    ready();
    return devices.find((d) => d.id === id);
  };
  /** A copy of the phone, with the permissions that count in this build. */
  const shown = (device: PhoneDevice): PhoneDevice => {
    const copy = structuredClone(device);
    return remoteApprovals ? copy : { ...copy, can: copy.can.filter((p) => p !== 'approve') };
  };
  const replaced = (next: PhoneDevice): PhoneDevice[] => devices.map((d) => (d.id === next.id ? next : d));

  function endCode(): void {
    code = null;
    invitation = null;
    pending = null;
  }

  function clearExpiredInvitation(): void {
    const t = now();
    if (invitation && t >= invitation.until) invitation = null;
    if (pending?.until !== undefined && t >= pending.until) pending = null;
  }

  return {
    state: () => (!ready() ? 'no-sealing' : damaged ? 'damaged' : 'ready'),
    list: () => {
      ready();
      return devices.map(shown);
    },
    get: (id) => {
      const device = find(id);
      return device && shown(device);
    },

    endCode,

    newCode() {
      endCode();
      const digits = String(randomInt(10 ** PHONE_LIMITS.codeDigits)).padStart(PHONE_LIMITS.codeDigits, '0');
      if (!ready()) return { code: digits, until: now() };
      code = { code: digits, until: now() + PHONE_LIMITS.codeMs, tries: 0 };
      return { code: digits, until: code.until };
    },

    newInvitation(pairingTicket, lang) {
      endCode();
      const secret = generatePairingSecretBytes();
      if (!ready()) return { url: '', secret, until: now() };
      if (!keys.relay) throw new Error('Relay config is required to create an invitation');
      const url = encodeRelayInvitation({
        origin: keys.relay.pwaOrigin,
        routeId: keys.relay.routeId,
        pairingTicket,
        desktopPublicKey: keys.relay.desktopPublicKey,
        pairingSecret: secret,
        lang
      }, { allowInsecureLocalhost: true });
      const until = now() + PHONE_LIMITS.codeMs;
      invitation = { until };
      return { url, secret, until };
    },

    tryCode(entered, phone) {
      if (!ready() || !code) return null;
      if (now() >= code.until) {
        code = null;
        return null;
      }
      code.tries++;
      if (!sameCode(entered, code.code)) {
        if (code.tries >= PHONE_LIMITS.codeTries) code = null;
        return null;
      }
      code = null;
      // A phone that is already listed takes its own place again.
      if (devices.filter((d) => !samePublicKey(d.publicKey, phone.publicKey)).length >= PHONE_LIMITS.phones) return null;
      pending = { request: randomBytes(16).toString('base64url'), check: checkDigits(phone.publicKey, phone.nonce), kind: phone.kind, publicKey: phone.publicKey };
      return { request: pending.request, check: pending.check };
    },

    beginCandidate(phone) {
      if (!ready()) return null;
      clearExpiredInvitation();
      if (!invitation || pending !== null) return null;
      if (!isRecord(phone) || !isNonEmptyString(phone.publicKey) || !decodeBase64UrlExact(phone.publicKey)) return null;
      if (phone.kind !== 'ios' && phone.kind !== 'android' && phone.kind !== 'other') return null;
      if (typeof phone.verificationCode !== 'string' || !/^\d{4,8}$/.test(phone.verificationCode)) return null;
      pending = {
        request: randomBytes(16).toString('base64url'),
        check: phone.verificationCode,
        kind: phone.kind,
        publicKey: phone.publicKey,
        until: invitation.until
      };
      return { request: pending.request, check: pending.check };
    },

    waiting() {
      clearExpiredInvitation();
      return pending ? { request: pending.request, check: pending.check, kind: pending.kind } : null;
    },

    confirm(request, name, options) {
      clearExpiredInvitation();
      const clean = cleanName(name);
      if (!ready() || !pending || pending.request !== request || !clean) return null;
      const replaceId = options?.replaceId;
      if (replaceId !== undefined && (!isNonEmptyString(replaceId) || !devices.some((d) => d.id === replaceId))) return null;
      const { publicKey } = pending;
      const isReplaced = (d: PhoneDevice): boolean => d.id === replaceId || samePublicKey(d.publicKey, publicKey);
      const others = devices.filter((d) => !isReplaced(d));
      if (others.length >= PHONE_LIMITS.phones) return null;
      const old = devices.filter(isReplaced);
      const device: PhoneDevice = {
        id: randomBytes(12).toString('base64url'), name: clean, kind: pending.kind, publicKey: pending.publicKey,
        can: [], pairedAt: now(), alerts: { kinds: [], subscription: null, stopped: false },
        channelId: randomBytes(12).toString('base64url')
      };
      const next = [...others, device];
      if (!write(next, keys)) return null;
      devices = next;
      pending = null;
      invitation = null;
      for (const { id } of old) {
        log('[phone] removed');
        emit('removed', id);
      }
      log('[phone] paired');
      emit('added', device.id);
      return structuredClone(device);
    },

    decline(request) {
      if (pending?.request === request) {
        pending = null;
        invitation = null;
      }
    },

    permit(id, can) {
      const device = find(id);
      if (!device || !can.every((p) => p === 'command' || p === 'approve')) return false;
      if (!remoteApprovals && can.includes('approve')) return false;
      // Approving needs commanding. Taking 'command' away takes both; asking for 'approve' alone gives nothing.
      if (!can.includes('command') && can.includes('approve') && !device.can.includes('command')) return false;
      const want: Permission[] = !can.includes('command') ? [] : can.includes('approve') ? ['command', 'approve'] : ['command'];
      const changed = want.join() !== device.can.join();
      const narrows = want.every((p) => device.can.includes(p));
      const next = replaced({ ...device, can: want });
      const ok = narrows ? takeAway(next) : write(next, keys);
      if (ok) devices = next;
      if (changed && (ok || narrows)) {
        log(`[phone] permitted: ${want.join(', ') || 'read only'}`);
        emit('permissions', id);
      }
      return ok;
    },

    rename(id, name) {
      const device = find(id);
      const clean = cleanName(name);
      if (!device || !clean) return false;
      const next = replaced({ ...device, name: clean });
      if (!write(next, keys)) return false;
      devices = next;
      log('[phone] renamed');
      emit('name', id);
      return true;
    },

    setAlerts(id, alerts) {
      const device = find(id);
      if (!device) return;
      takeAway(replaced({ ...device, alerts: structuredClone(alerts) }));
      emit('alerts', id);
    },

    seen(id, at) {
      const device = find(id);
      if (!device) return;
      devices = replaced({ ...device, lastSeen: at });
      if (at - seenSavedAt >= SEEN_SAVE_MS && write(devices, keys)) seenSavedAt = at;
    },

    remove(id) {
      if (!find(id)) return false;
      const ok = takeAway(devices.filter((d) => d.id !== id));
      log('[phone] removed');
      emit('removed', id);
      return ok;
    },

    removeAll() {
      endCode();
      if (!ready() && !loaded) {
        wipe = true;
        return false;
      }
      const gone = devices;
      const ok = takeAway([]);
      for (const { id } of gone) {
        log('[phone] removed');
        emit('removed', id);
      }
      return ok;
    },

    rotateRelay() {
      endCode();
      if (!ready() && !loaded) {
        wipe = true;
        wipeRelay = true;
        return;
      }
      const gone = devices;
      if (keys.relay !== undefined) {
        const nextKeys = { ...keys };
        delete nextKeys.relay;
        keys = nextKeys;
        unsaved = true;
      }
      if (gone.length > 0 || unsaved) {
        takeAway([]);
      }
      log('[phone] rotated relay');
      for (const { id } of gone) {
        emit('removed', id);
      }
    },

    keys: () => {
      ready();
      return structuredClone(keys);
    },
    setKeys(next) {
      // Loaded first, so that the phones on file are written back with the keys.
      ready();
      const copy = structuredClone(next);
      if (write(devices, copy)) keys = copy;
    },

    onChange(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    }
  };
}
