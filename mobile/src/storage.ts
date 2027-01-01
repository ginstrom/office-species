/**
 * What the phone keeps (`PhoneStorage`).
 *
 * In the Keychain or Android's Keystore-encrypted preferences (expo-secure-store), for this device only:
 * - `os-pairings`: the current pairing's ID, and every ID that may still have something saved or a hardware key.
 *   Neither store can list what's in it, so an ID is written here first and leaves last.
 * - `os-pairing-<id>`, `os-open-<id>`, `os-view-key-<id>`: what belongs to one pairing.
 * - `os-prefs`.
 *
 * In files: the last view, encrypted, in the cache folder, which no backup includes; and an empty marker.
 *
 * Writing `os-pairings` is what makes a pairing the current one, or ends it. Whatever a crash leaves
 * beside it is deleted at the next start. A read that fails rejects the call: it never means "no pairing".
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, bytesToUtf8, hexToBytes, managedNonce, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { withoutActions, type PhonePrefs, type SavedView } from '../../src/shared/phoneClient/storage';
import type { PhoneStorage, SavedPairing } from './contract';
import { removeHardwareKeys } from './hardwareKeys';

export interface AppStorage extends PhoneStorage {
  /** Before the first hardware key of a pairing is made: without this, nobody finds it again. */
  noteKeys(pairingId: string): Promise<void>;
}

interface Pairings { current: string | null; ids: string[] }

const PAIRINGS = 'os-pairings';
const PREFS = 'os-prefs';
const MARKER = 'installed';
const pairingEntry = (id: string) => `os-pairing-${id}`;
const openEntry = (id: string) => `os-open-${id}`;
const viewKeyEntry = (id: string) => `os-view-key-${id}`;

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  keychainService: 'office-species'
};
const remove = (name: string) => SecureStore.deleteItemAsync(name, OPTIONS);
/** Never written. */
const NOTHING = 'os-nothing';
/**
 * Rejects when something written isn't on the disk. Android's `setItemAsync` doesn't say so, and reads come from
 * memory. `deleteItemAsync` does say so, also for a name that isn't there: it first writes what an earlier write left.
 */
async function written(): Promise<void> {
  if (Platform.OS === 'android') await remove(NOTHING);
}
async function write(name: string, value: unknown): Promise<void> {
  await SecureStore.setItemAsync(name, JSON.stringify(value), OPTIONS);
  await written();
}
/** Null when there is none, or none that makes sense. Rejects when it can't be read. */
async function read(name: string): Promise<unknown> {
  const text = await SecureStore.getItemAsync(name, OPTIONS);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readPairings(): Promise<Pairings> {
  const v = await read(PAIRINGS);
  if (!isRecord(v)) return { current: null, ids: [] };
  return {
    current: typeof v.current === 'string' ? v.current : null,
    ids: Array.isArray(v.ids) ? v.ids.filter((id) => typeof id === 'string') : []
  };
}

const TEXTS = ['routeId', 'relayOrigin', 'desktopPublicKey', 'deviceId', 'channelId', 'devicePublicKey', 'deviceSecretKey', 'renewalToken'] as const;
async function readPairing(id: string): Promise<SavedPairing | null> {
  const v = await read(pairingEntry(id));
  const good = isRecord(v) && v.schemaVersion === 3 && v.pairingId === id &&
    TEXTS.every((field) => typeof v[field] === 'string' && v[field] !== '') &&
    Number.isInteger(v.protocolVersion) && typeof v.pairedAt === 'number' && typeof v.name === 'string' &&
    (v.channelTicket === undefined || typeof v.channelTicket === 'string') &&
    (v.channelTicketExpiresAt === undefined || typeof v.channelTicketExpiresAt === 'number') &&
    (v.mode === 'full' || v.mode === 'limited' || v.mode === 'view-only');
  return good ? (v as unknown as SavedPairing) : null;
}

// ── The last view ────────────────────────────────────────────────────────────

const viewFile = (id: string) => new File(Paths.cache, `last-view-${id}`);
const newViewFile = (id: string) => new File(Paths.cache, `last-view-${id}.new`);
/** Bound to its pairing: another's file doesn't open. */
const cipher = (key: Uint8Array, id: string) => managedNonce(xchacha20poly1305)(key, utf8ToBytes(`office-species-view-v1\n${id}`));

async function readViewKey(id: string): Promise<Uint8Array | null> {
  const v = await read(viewKeyEntry(id));
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? hexToBytes(v) : null;
}

/** iOS deletes the old file before it moves the new one. Died in between, the new one is whole and the only one. */
async function finishMove(id: string): Promise<void> {
  const left = newViewFile(id);
  if (!viewFile(id).exists && left.exists) await left.move(viewFile(id));
}

/** A view is never worth losing the pairing over: whatever is wrong with it, there is none. */
async function readView(id: string): Promise<SavedView | undefined> {
  try {
    const key = await readViewKey(id);
    if (!key) return undefined;
    await finishMove(id);
    if (!viewFile(id).exists) return undefined;
    return JSON.parse(bytesToUtf8(cipher(key, id).decrypt(await viewFile(id).bytes()))) as SavedView;
  } catch {
    return undefined;
  }
}

async function writeView(id: string, view: SavedView): Promise<void> {
  let key = await readViewKey(id);
  if (!key) {
    key = randomBytes(32);
    await write(viewKeyEntry(id), bytesToHex(key));
  } else await written();
  const kept: SavedView = { snapshot: withoutActions(view.snapshot), can: view.can, lang: view.lang, at: view.at };
  const bytes = cipher(key, id).encrypt(utf8ToBytes(JSON.stringify(kept)));
  await finishMove(id);
  const next = newViewFile(id);
  await next.write(bytes);
  await next.move(viewFile(id), { overwrite: true });
}

// ── Deleting ─────────────────────────────────────────────────────────────────

/** Does all of them, each whatever became of the one before, and then rejects if one failed. */
async function tryAll(steps: (() => unknown)[]): Promise<void> {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      errors.push(e);
    }
  }
  if (errors.length) throw errors[0];
}

/** All of one pairing, its session key and renewal token first. It stays in `os-pairings` until nothing is left. */
const erase = (id: string): Promise<void> => tryAll([
  () => remove(pairingEntry(id)),
  () => remove(viewKeyEntry(id)),
  ...[viewFile(id), newViewFile(id)].map((file) => () => { if (file.exists) file.delete(); }),
  () => remove(openEntry(id)),
  () => removeHardwareKeys(id)
]);

/** Everything that isn't the current pairing's. What can't be deleted stays listed, for the next start. */
async function eraseOthers({ current, ids }: Pairings): Promise<void> {
  const others = ids.filter((id) => id !== current);
  if (!others.length) return;
  const left = new Set(ids);
  await tryAll([
    ...others.map((id) => async () => {
      await erase(id);
      left.delete(id);
    }),
    () => write(PAIRINGS, { current, ids: [...left] })
  ]);
}

/** An iPhone keeps the Keychain of a deleted app, and deletes its files. So without the marker, all there is is old. */
async function clearDeletedApp(): Promise<void> {
  const marker = new File(Paths.document, MARKER);
  // `exists` is also false when it can't tell. `list` throws then, on iOS, where it matters.
  if (marker.exists || new Directory(Paths.document).list().some((f) => f.name === MARKER)) return;
  const { ids } = await readPairings();
  await tryAll(ids.map((id) => () => erase(id)));
  await remove(PREFS);
  await remove(PAIRINGS);
  marker.create();
  // On iOS `create` doesn't say when it failed. What is saved now would be cleared at the next start.
  if (!marker.exists) throw new Error('The marker of this installation could not be made');
}

// ── Preferences ──────────────────────────────────────────────────────────────

async function readPrefs(): Promise<PhonePrefs> {
  const v = await read(PREFS);
  return isRecord(v) ? (v as PhonePrefs) : {};
}

/** Alerts were agreed to for one office. Before the change of pairing, so that no crash carries them over. */
async function endAlerts(): Promise<void> {
  const { alertsOptIn, ...rest } = await readPrefs();
  if (alertsOptIn !== undefined) await write(PREFS, rest);
}

export function createStorage(): AppStorage {
  let ready = false;
  let last: Promise<unknown> = Promise.resolve();

  /** One call at a time, each after the clearing that this start owes. */
  function turn<T>(work: () => Promise<T>): Promise<T> {
    const mine = last.then(async () => {
      if (!ready) {
        await clearDeletedApp();
        const pairings = await readPairings();
        // Left by a crash. If it can't be deleted now, it is still listed for the next start.
        await eraseOthers(pairings).catch(() => undefined);
        ready = true;
      }
      return work();
    });
    last = mine.catch(() => undefined);
    return mine;
  }

  /** Only if this pairing is still the one saved. */
  const ifCurrent = (id: string, work: () => Promise<void>) => turn(async () => {
    if ((await readPairings()).current === id) await work();
  });

  const note = async (id: string): Promise<Pairings> => {
    const { current, ids } = await readPairings();
    const noted = { current, ids: [...new Set([...ids, id])] };
    // Also when it is listed: that may be in memory only, after a write that failed.
    await write(PAIRINGS, noted);
    return noted;
  };

  return {
    load: () => turn(async () => {
      const { current } = await readPairings();
      const pairing = current === null ? null : await readPairing(current);
      if (!pairing) return null;
      const open = await read(openEntry(pairing.pairingId));
      const view = await readView(pairing.pairingId);
      return { pairing, ...(view ? { view } : {}), ...(Array.isArray(open) ? { open } : {}) };
    }),

    save: (pairing) => turn(async () => {
      const id = pairing.pairingId;
      const { ids } = await note(id);
      await write(pairingEntry(id), pairing);
      await endAlerts();
      const now = { current: id, ids };
      await write(PAIRINGS, now);
      // The new one is saved, whatever becomes of the old one: that is tried again at the next start.
      await eraseOthers(now).catch(() => undefined);
    }),

    keep: (id, view) => ifCurrent(id, () => writeView(id, view)),

    spendTicket: (id) => ifCurrent(id, async () => {
      const pairing = await readPairing(id);
      if (!pairing) return;
      const { channelTicket: _, channelTicketExpiresAt: __, ...rest } = pairing;
      await write(pairingEntry(id), rest);
    }),

    keepOpen: (id, open) => ifCurrent(id, () => write(openEntry(id), open)),

    forget: (id) => turn(async () => {
      const { current, ids } = await readPairings();
      if (id !== undefined && current !== null && current !== id) return false;
      await endAlerts();
      const none = { current: null, ids };
      if (current !== null) await write(PAIRINGS, none);
      await eraseOthers(none);
      return true;
    }),

    loadPrefs: () => turn(readPrefs),
    savePrefs: (prefs) => turn(async () => write(PREFS, { ...(await readPrefs()), ...prefs })),

    noteKeys: (id) => turn(async () => { await note(id); })
  };
}
