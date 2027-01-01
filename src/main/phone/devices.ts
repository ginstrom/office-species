/**
 * THE PHONES THAT ARE LET IN, and the invitations that let one in.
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
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { SecretCipher } from '../../core/secrets';
import type { SecretUse } from '../../core/sealedSecrets';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import type { AlertKind, Permission, PhoneKind } from '../../shared/phone/protocol';
import { modeOf, readKeySet, type PhoneKeySet } from '../../shared/phone/phoneKeys';
import { decodeBase64UrlExact, writeInvitation } from '../../shared/phone/relayProtocol';
import { relayTag } from './origins';
import { createSealedStore } from '../sealedStore';
import { REMOTE_APPROVALS } from './remoteApprovals';
import { REMOTE_INSTRUCTIONS } from './remoteInstructions';

export interface PhoneDevice {
  id: string; name: string; kind: PhoneKind; publicKey: string; can: Permission[]; pairedAt: number; lastSeen?: number;
  alerts: { kinds: AlertKind[]; subscription: PushSubscriptionJSON | null; stopped: boolean };
  channelId: string;
  /** The phone's hardware keys, pinned when the person confirmed it. */
  keys: PhoneKeySet;
  renewalTokenHash?: string;
}
export interface PhoneRelayConfig {
  version: 3;
  routeId: string;
  desktopPublicKey: string;
  desktopSecretKey: string;
  desktopToken: string;
  relayOrigin: string;
  /** Channels of phones that are gone here, which the relay still counts because it hasn't been told. */
  pendingRevokes?: string[];
}
/** A route given up here by a full reset, which the relay still serves because it hasn't been told. */
export type OwedReset = Pick<PhoneRelayConfig, 'relayOrigin' | 'routeId' | 'desktopToken'>;
export interface PhoneKeys {
  push?: { publicKey: string; privateKey: string };
  relay?: PhoneRelayConfig;
}
export type DeviceChange = {
  id: string;
  what: 'added' | 'permissions' | 'removed' | 'alerts' | 'name';
  /** With `added`: the names of the phones that went for it, if any did. */
  replaced?: string[];
};

export interface DeviceStore {
  /** `unreadable`: the system encrypts, but won't let the app open its files (wrong mode or owner). */
  state(): 'ready' | 'no-sealing' | 'unreadable' | 'damaged';
  list(): PhoneDevice[];
  get(id: string): PhoneDevice | undefined;
  /** Replaces any active invitation, and drops a pending candidate. */
  /** `url` is the QR code's text (`writeInvitation`). */
  newInvitation(pairingTicket: string, lang: string): { url: string; secret: Uint8Array; until: number };
  /** No invitation works and no request waits. */
  endCode(): void;
  /** For a phone that has proved it holds its identity key: `confirm` pins exactly these keys. */
  beginCandidate(phone: { publicKey: string; kind: PhoneKind; verificationCode: string; keys: PhoneKeySet }): { request: string; check: string } | null;
  waiting(): { request: string; check: string; kind: PhoneKind } | null;
  confirm(request: string, name: string, options?: { replaceId?: string }): PhoneDevice | null;
  decline(request: string): void;
  /** The most the person can give this phone: what the build allows, and its keys are good for. Undefined for no phone. */
  grantable(id: string): Permission[] | undefined;
  /** False for more than `grantable`. */
  permit(id: string, can: Permission[]): boolean;
  rename(id: string, name: string): boolean;
  setAlerts(id: string, a: PhoneDevice['alerts']): void;
  seen(id: string, at: number): void;
  remove(id: string): boolean;
  /** False when it is not saved yet. */
  removeAll(): boolean;
  /** A removed phone, a permission taken away or a reset holds here, and the file doesn't have it yet. */
  owesSave(): boolean;
  /** Tries that save again. False while it is still owed. */
  saveOwed(): boolean;
  /** Clears pending invitations, revokes all devices, and clears relay config on full reset. The relay is owed the reset. */
  rotateRelay(): void;
  /** Empty while the file can't be opened. */
  pendingResets(): OwedReset[];
  /** The relay has reset the route, or doesn't know it. */
  resetSent(routeId: string): void;
  /** Only for a full reset the person asked for: renames files the system won't open. A locked keyring leaves them. */
  setUnreadableAside(): void;
  /** A registration at other addresses than `only` was on file and was dropped with its phones, and there is none since. */
  dropped(): boolean;
  keys(): PhoneKeys;
  setKeys(k: PhoneKeys): void;
  /** For a channel the relay knows and this office doesn't. Removing a phone already does this. */
  oweRevoke(channelId: string): boolean;
  /** The relay on this route has dropped the channel. */
  revokeSent(routeId: string, channelId: string): void;
  onChange(cb: (e: DeviceChange) => void): () => void;
  /** The folder is about to go: drops what is in memory, and never reads or writes it again. */
  close(): void;
}

export interface DeviceStoreDeps {
  /** `<userData>/phone`. */
  dir: string;
  /** The host's cipher, asked on every use. */
  cipher: () => SecretCipher;
  /** `safeStorage.getSelectedStorageBackend()` on Linux; nothing elsewhere. */
  backend?: () => string | undefined;
  /** False: nothing can be given, and no grant on file is shown to anything that asks. */
  remoteInstructions?: boolean;
  /** The same for 'approve' alone. */
  remoteApprovals?: boolean;
  /** Nothing on file about another relay is taken: not its registration, its phones or a reset it is owed. */
  only?: { relayOrigin: string };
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
/** Unknown channels are named by the relay, so it can't grow the file without end. Removed phones are always kept. */
const UNKNOWN_REVOKES_MAX = 20;

/** A name as it is shown: no control or direction changing characters. */
const cleanName = (name: string): string => name.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim().slice(0, NAME_MAX).trim();

/** By the bytes: the last character has bits to spare, so one key can be written more than one way. */
export const samePublicKey = (a: string, b: string): boolean => Buffer.from(a, 'base64url').equals(Buffer.from(b, 'base64url'));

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
/** Version 2 is from before phones had hardware keys. It is read only to give its route back. */
const isRelayConfig = (v: unknown): v is Omit<PhoneRelayConfig, 'version'> & { version: 2 | 3 } =>
  isRecord(v)
  && (v.version === 2 || v.version === 3)
  && isNonEmptyString(v.routeId)
  && isNonEmptyString(v.desktopPublicKey)
  && isNonEmptyString(v.desktopSecretKey)
  && isNonEmptyString(v.desktopToken)
  && isNonEmptyString(v.relayOrigin)
  && (v.pendingRevokes === undefined || (Array.isArray(v.pendingRevokes) && v.pendingRevokes.every(isNonEmptyString)));

const isOwedReset = (v: unknown): v is OwedReset =>
  isRecord(v) && isNonEmptyString(v.relayOrigin) && isNonEmptyString(v.routeId) && isNonEmptyString(v.desktopToken);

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
  const remoteInstructions = deps.remoteInstructions ?? REMOTE_INSTRUCTIONS;
  const file = join(deps.dir, 'secrets.json');
  const keyFile = join(deps.dir, 'secret-store.key');
  const cipher = (): SecretCipher => (deps.backend?.() === undefined ? deps.cipher() : ownSealOnly(deps.cipher()));
  const sealed = createSealedStore({ secretsFile: file, keyFile, cipher, now });

  let devices: PhoneDevice[] = [];
  let keys: PhoneKeys = {};
  /** Beside the keys, so that no new keys drop them. */
  let resets: OwedReset[] = [];
  let loaded = false;
  let closed = false;
  let damaged = false;
  let elsewhere = false;
  /** Something was taken away that the file still holds. */
  let unsaved = false;
  /** Of `unsaved`: a phone, a permission or the route, and not just alerts or what the relay has been told. */
  let owed = false;
  /** Every phone was removed before the file could be opened. */
  let wipe = false;
  let wipeRelay = false;
  let failureLoggedAt = -Infinity;
  let invitation: { until: number } | null = null;
  let pending: { request: string; check: string; kind: PhoneKind; publicKey: string; keys: PhoneKeySet; until: number } | null = null;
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

  /** The files that are there and that their mode or owner keeps from us. Waiting doesn't help with those. */
  function refused(): string[] {
    return [file, keyFile].filter((name) => {
      try {
        closeSync(openSync(name, 'r'));
        return false;
      } catch (e) {
        return ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '');
      }
    });
  }

  /** What the file holds, or null when there is a file and it is not wholly ours. */
  function read(): { devices: PhoneDevice[]; keys: PhoneKeys; resets: OwedReset[] } | null {
    try {
      if (!lstatSync(file, { throwIfNoEntry: false })) return { devices: [], keys: {}, resets: [] };
      // Both are written together, with one stamp: anything else has been changed.
      const phones: unknown = JSON.parse(sealed.get(DEVICES, USE) ?? '');
      const office: unknown = JSON.parse(sealed.get(KEYS, USE) ?? '');
      if (!isRecord(phones) || !isRecord(office) || typeof phones.stamp !== 'string' || phones.stamp !== office.stamp) return null;
      const { devices: list } = phones;
      if (!Array.isArray(list) || list.length > PHONE_LIMITS.phones || !list.every(isDevice) || !isRecord(office.keys)) return null;
      if (office.keys.relay !== undefined && !isRelayConfig(office.keys.relay)) return null;
      const { resets: onFile = [] } = office;
      if (!Array.isArray(onFile) || !onFile.every(isOwedReset)) return null;
      const { only } = deps;
      const owed = only ? onFile.filter((r) => r.relayOrigin === only.relayOrigin) : onFile;
      if (owed.length < onFile.length) unsaved = true;
      const { push, relay, chain } = office.keys as PhoneKeys & { chain?: unknown };
      // 0.1.x served phones itself: it kept its certificate keys here (`chain`), and its phones have no channel.
      const withChannel = list.filter((d) => d.channelId);
      const phonesHere = withChannel.filter((d) => readKeySet(d.keys));
      const old = chain !== undefined || phonesHere.length < list.length;
      if (old) unsaved = true;
      if (old && !relay) {
        log('[phone] the phones and keys of an older version were removed');
        return { devices: [], keys: {}, resets: owed };
      }
      if (only && relay && relay.relayOrigin !== only.relayOrigin) {
        elsewhere = true;
        unsaved = true;
        log('[phone] a registration at another relay was removed with its phones');
        return { devices: [], keys: {}, resets: owed };
      }
      if (relay && (relay as { version: number }).version !== 3) {
        unsaved = true;
        log('[phone] the registration and phones of an older version were removed');
        return { devices: [], keys: {}, resets: [...owed, { relayOrigin: relay.relayOrigin, routeId: relay.routeId, desktopToken: relay.desktopToken }] };
      }
      const registered: PhoneKeys = { ...(push ? { push } : {}), ...(relay ? { relay } : {}) };
      const keyless = withChannel.filter((d) => !phonesHere.includes(d)).map((d) => d.channelId);
      return { devices: phonesHere, keys: owing(keyless, registered), resets: owed };
    } catch {
      return null;
    }
  }

  /** Writes both values. A failure is logged once a minute at most. */
  function write(nextDevices: PhoneDevice[], nextKeys: PhoneKeys): boolean {
    if (closed) return false;
    let ok = false;
    if (loaded && sealing()) {
      try {
        mkdirSync(deps.dir, { recursive: true, mode: 0o700 });
        chmodSync(deps.dir, 0o700);
        const stamp = randomBytes(12).toString('base64url');
        ok = sealed.setMany([
          { ref: DEVICES, use: USE, plaintext: JSON.stringify({ stamp, devices: nextDevices }) },
          { ref: KEYS, use: USE, plaintext: JSON.stringify({ stamp, keys: nextKeys, ...(resets.length ? { resets } : {}) }) }
        ], []).ok;
      } catch { /* reported below */ }
    }
    if (ok) {
      damaged = false;
      unsaved = false;
      owed = false;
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
    if (closed || !sealing()) return false;
    if (!loaded) {
      if (!readable()) return false;
      const got = read();
      // The keyring can lock between the first look and the read.
      if (!got && !sealing()) return false;
      loaded = true;
      if (got) ({ devices, keys, resets } = got);
      else {
        damaged = true;
        setAside();
      }
      if (wipe && devices.length > 0) {
        keys = owing(devices.map((d) => d.channelId));
        devices = [];
        unsaved = true;
        owed = true;
      }
      if (wipeRelay) dropRelay();
      wipe = false;
      wipeRelay = false;
    }
    if (unsaved) write(devices, keys);
    return true;
  }

  /** Gives up the route, and keeps what tells the relay so. Not saved yet. */
  function dropRelay(): void {
    if (!keys.relay) return;
    const { relay, ...rest } = keys;
    keys = rest;
    resets = [...resets, { relayOrigin: relay.relayOrigin, routeId: relay.routeId, desktopToken: relay.desktopToken }];
    unsaved = true;
    owed = true;
  }

  /** The keys, with these channels to be revoked at the relay. */
  function owing(channels: string[], of: PhoneKeys = keys): PhoneKeys {
    if (!of.relay || channels.length === 0) return of;
    return { ...of, relay: { ...of.relay, pendingRevokes: [...new Set([...(of.relay.pendingRevokes ?? []), ...channels])] } };
  }

  /** For what takes away: it holds now, and is saved now or at the next chance. */
  function takeAway(next: PhoneDevice[]): boolean {
    devices = next;
    unsaved = true;
    return write(devices, keys);
  }

  function emit(what: DeviceChange['what'], id: string, replaced: string[] = []): void {
    for (const cb of [...listeners]) {
      try { cb({ id, what, ...(replaced.length ? { replaced } : {}) }); } catch { log('[phone] a listener for phone changes failed'); }
    }
  }

  const find = (id: string): PhoneDevice | undefined => {
    ready();
    return devices.find((d) => d.id === id);
  };
  const most = ({ keys: pinned }: PhoneDevice): Permission[] => {
    const mode = modeOf(pinned);
    if (!remoteInstructions || mode === 'view-only') return [];
    return remoteApprovals && mode === 'full' ? ['command', 'approve'] : ['command'];
  };
  /** A copy of the phone, with the permissions that count in this build and for its keys. */
  const shown = (device: PhoneDevice): PhoneDevice => {
    const may = most(device);
    return { ...structuredClone(device), can: device.can.filter((p) => may.includes(p)) };
  };
  const replaced = (next: PhoneDevice): PhoneDevice[] => devices.map((d) => (d.id === next.id ? next : d));

  function endCode(): void {
    invitation = null;
    pending = null;
  }

  function clearExpiredInvitation(): void {
    const t = now();
    if (invitation && t >= invitation.until) invitation = null;
    if (pending && t >= pending.until) pending = null;
  }

  return {
    state: () => (!ready() ? (refused().length > 0 && sealing() ? 'unreadable' : 'no-sealing') : damaged ? 'damaged' : 'ready'),
    list: () => {
      ready();
      return devices.map(shown);
    },
    get: (id) => {
      const device = find(id);
      return device && shown(device);
    },

    endCode,

    /** `url` is the QR code's text (`writeInvitation`). */
  newInvitation(pairingTicket, lang) {
      endCode();
      const secret = generatePairingSecretBytes();
      if (!ready()) return { url: '', secret, until: now() };
      if (!keys.relay) throw new Error('Relay config is required to create an invitation');
      const url = writeInvitation({
        tag: relayTag(keys.relay.relayOrigin),
        routeId: keys.relay.routeId,
        pairingTicket,
        desktopPublicKey: keys.relay.desktopPublicKey,
        pairingSecret: secret,
        lang
      });
      const until = now() + PHONE_LIMITS.codeMs;
      invitation = { until };
      return { url, secret, until };
    },

    beginCandidate(phone) {
      if (!ready()) return null;
      clearExpiredInvitation();
      if (!invitation || pending !== null) return null;
      if (!isRecord(phone) || !isNonEmptyString(phone.publicKey) || !decodeBase64UrlExact(phone.publicKey)) return null;
      if (phone.kind !== 'ios' && phone.kind !== 'android' && phone.kind !== 'other') return null;
      if (typeof phone.verificationCode !== 'string' || !/^\d{4,8}$/.test(phone.verificationCode)) return null;
      const keys = readKeySet(phone.keys);
      if (!keys) return null;
      pending = {
        request: randomBytes(16).toString('base64url'),
        check: phone.verificationCode,
        kind: phone.kind,
        publicKey: phone.publicKey,
        keys,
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
        channelId: randomBytes(12).toString('base64url'), keys: pending.keys
      };
      const next = [...others, device];
      const nextKeys = owing(old.map((d) => d.channelId));
      if (!write(next, nextKeys)) return null;
      devices = next;
      keys = nextKeys;
      pending = null;
      invitation = null;
      for (const { id } of old) {
        log('[phone] removed');
        emit('removed', id);
      }
      log('[phone] paired');
      emit('added', device.id, old.map((d) => d.name));
      return structuredClone(device);
    },

    decline(request) {
      if (pending?.request === request) {
        pending = null;
        invitation = null;
      }
    },

    grantable(id) {
      const device = find(id);
      return device && most(device);
    },

    permit(id, can) {
      const device = find(id);
      if (!device) return false;
      const may = most(device);
      if (!can.every((p) => may.includes(p))) return false;
      // Approving needs commanding. Taking 'command' away takes both; asking for 'approve' alone gives nothing.
      if (!can.includes('command') && can.includes('approve') && !device.can.includes('command')) return false;
      const want: Permission[] = !can.includes('command') ? [] : can.includes('approve') ? ['command', 'approve'] : ['command'];
      const changed = want.join() !== device.can.join();
      const narrows = want.every((p) => device.can.includes(p));
      const next = replaced({ ...device, can: want });
      if (narrows && changed) owed = true;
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
      const device = find(id);
      if (!device) return false;
      keys = owing([device.channelId]);
      owed = true;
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
      owed = true;
      keys = owing(gone.map((d) => d.channelId));
      const ok = takeAway([]);
      for (const { id } of gone) {
        log('[phone] removed');
        emit('removed', id);
      }
      return ok;
    },

    owesSave: () => !closed && (owed || wipe || wipeRelay),

    saveOwed() {
      ready();
      return !(owed || wipe || wipeRelay);
    },

    rotateRelay() {
      endCode();
      if (!ready() && !loaded) {
        wipe = true;
        wipeRelay = true;
        return;
      }
      const gone = devices;
      dropRelay();
      if (gone.length > 0 || unsaved) {
        takeAway([]);
      }
      log('[phone] rotated relay');
      for (const { id } of gone) {
        emit('removed', id);
      }
    },

    pendingResets() {
      ready();
      return structuredClone(resets);
    },

    resetSent(routeId) {
      ready();
      const left = resets.filter((r) => r.routeId !== routeId);
      if (left.length === resets.length) return;
      resets = left;
      takeAway(devices);
    },

    setUnreadableAside() {
      if (closed || !sealing()) return;
      const names = refused();
      // Nothing opens the phones without their key, so they go with it.
      if (names.includes(keyFile) && !names.includes(file) && existsSync(file)) names.unshift(file);
      for (const name of names) {
        const base = `${name}.set-aside-${now()}`;
        let to = base;
        for (let n = 1; existsSync(to); n++) to = `${base}-${n}`;
        try {
          renameSync(name, to);
          log('[phone] a file the system would not open was set aside');
        } catch {
          log('[phone] a file the system would not open could not be set aside');
          return;
        }
      }
    },

    dropped() {
      ready();
      return elsewhere && !keys.relay;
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

    oweRevoke(channelId) {
      ready();
      const owed = keys.relay?.pendingRevokes ?? [];
      if (!keys.relay || owed.includes(channelId) || owed.length >= UNKNOWN_REVOKES_MAX) return false;
      keys = owing([channelId]);
      takeAway(devices);
      return true;
    },

    revokeSent(routeId, channelId) {
      ready();
      if (keys.relay?.routeId !== routeId || !keys.relay.pendingRevokes?.includes(channelId)) return;
      const { pendingRevokes, ...relay } = keys.relay;
      const left = pendingRevokes.filter((c) => c !== channelId);
      keys = { ...keys, relay: { ...relay, ...(left.length ? { pendingRevokes: left } : {}) } };
      takeAway(devices);
    },

    onChange(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },

    close() {
      closed = true;
      endCode();
      devices = [];
      keys = {};
      resets = [];
      listeners.clear();
    }
  };
}
