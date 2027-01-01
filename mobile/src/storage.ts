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
 * On Android also `pairings`, the same IDs again: a read there gives null for an entry it can't decrypt, as if it
 * had never been. Our Android app has no backup. An iPhone's documents are in it, its cache folder can be emptied,
 * and the Keychain gives null only for what isn't there, so there is no such file.
 *
 * Writing `os-pairings` is what makes a pairing the current one, or ends it. Whatever a crash leaves
 * beside it is deleted at the next start. A list that is lost ends nothing. A read that fails rejects the call: it never means "no pairing".
 *
 * The libraries' errors name the entry or the file, and so the pairing: only their codes leave this file.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, bytesToUtf8, hexToBytes, managedNonce, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { withoutActions, type PhonePrefs, type PhoneStorage, type SavedPairing, type SavedView } from '../../src/shared/phoneClient/storage';
import { removeHardwareKeys } from './hardwareKeys';

export interface AppStorage extends PhoneStorage {
  /** Before the first hardware key of a pairing is made: without this, nobody finds it again. */
  noteKeys(pairingId: string): Promise<void>;
}

const failed = (code: string) => Object.assign(new Error(`storage: ${code}`), { code });
const codeOnly = (e: unknown): Error => {
  const code = (e as { code?: unknown } | null)?.code;
  return failed(typeof code === 'string' ? code : 'UNKNOWN');
};

/** What is written before it becomes `file`. */
const next = (file: File) => new File(`${file.uri}.new`);
/** A move over a file deletes that file first. Died in between, the new one is whole and the only one. */
async function finishMove(file: File): Promise<void> {
  const left = next(file);
  if (!file.exists && left.exists) await left.move(file);
}
async function replace(file: File, bytes: Uint8Array): Promise<void> {
  await finishMove(file);
  const made = next(file);
  await made.write(bytes);
  await made.move(file, { overwrite: true });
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
const ANDROID = () => Platform.OS === 'android';
/** Never written. */
const NOTHING = 'os-nothing';
/**
 * Rejects when something written isn't on the disk. Android's `setItemAsync` doesn't say so, and reads come from
 * memory. `deleteItemAsync` does say so, also for a name that isn't there: it first writes what an earlier write left.
 */
async function written(): Promise<void> {
  if (ANDROID()) await remove(NOTHING);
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

function toPairings(v: unknown): Pairings | null {
  if (!isRecord(v)) return null;
  return {
    current: typeof v.current === 'string' ? v.current : null,
    ids: Array.isArray(v.ids) ? v.ids.filter((id) => typeof id === 'string') : []
  };
}

// The second place, on Android. There is no file when there are no IDs.
const copyFile = () => new File(Paths.document, 'pairings');

async function readCopy(): Promise<Pairings | null> {
  if (!ANDROID()) return null;
  await finishMove(copyFile());
  if (!copyFile().exists) return null;
  const bytes = await copyFile().bytes();
  try {
    return toPairings(JSON.parse(bytesToUtf8(bytes)));
  } catch {
    return null;
  }
}

function deleteCopy(): void {
  for (const file of [next(copyFile()), copyFile()]) if (file.exists) file.delete();
}

async function writeCopy(pairings: Pairings): Promise<void> {
  if (!ANDROID()) return;
  if (pairings.ids.length) await replace(copyFile(), utf8ToBytes(JSON.stringify(pairings)));
  else deleteCopy();
}

/** The copy first: it is read only when the list is lost, and must not be older than it. */
async function writePairings(pairings: Pairings): Promise<void> {
  await writeCopy(pairings);
  await write(PAIRINGS, pairings);
}

/** Before deleting: a copy that can't be written must not keep the secrets. What it says then is put right later. */
async function writeBeforeErasing(pairings: Pairings): Promise<void> {
  await writeCopy(pairings).catch(() => undefined);
  await write(PAIRINGS, pairings);
}

async function readPairings(): Promise<Pairings> {
  return toPairings(await read(PAIRINGS)) ?? (await readCopy()) ?? { current: null, ids: [] };
}

/** Makes a lost list again from the copy, or the copy from the list, if a crash came between the two. */
async function matchCopy(): Promise<void> {
  if (!ANDROID()) return;
  const list = toPairings(await read(PAIRINGS));
  const copy = await readCopy();
  if (!list) {
    if (copy) await write(PAIRINGS, copy);
  } else if (JSON.stringify(list) !== JSON.stringify(copy)) {
    // Deleted first: on a full disk there is then none, which ends nothing, instead of a wrong one.
    deleteCopy();
    await writeCopy(list);
  }
}

/**
 * After a write that failed: makes `old` the list again. Rejects while a read could still give the other one.
 * That `old` can't reach the disk is no failure: the one that failed isn't there either, and the next write brings it.
 */
async function putBack(old: Pairings): Promise<void> {
  const same = async () => JSON.stringify(toPairings(await read(PAIRINGS))) === JSON.stringify(old);
  await tryAll([
    // Deleted first, as in `matchCopy`.
    () => { if (ANDROID()) deleteCopy(); },
    async () => { if (!(await same())) await SecureStore.setItemAsync(PAIRINGS, JSON.stringify(old), OPTIONS); }
  ]);
  await writeCopy(old).catch(() => undefined);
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
/** Bound to its pairing: another's file doesn't open. */
const cipher = (key: Uint8Array, id: string) => managedNonce(xchacha20poly1305)(key, utf8ToBytes(`office-species-view-v1\n${id}`));

async function readViewKey(id: string): Promise<Uint8Array | null> {
  const v = await read(viewKeyEntry(id));
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? hexToBytes(v) : null;
}

/** A view is never worth losing the pairing over: whatever is wrong with it, there is none. */
async function readView(id: string): Promise<SavedView | undefined> {
  try {
    const key = await readViewKey(id);
    if (!key) return undefined;
    await finishMove(viewFile(id));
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
  await replace(viewFile(id), bytes);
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
  ...[viewFile(id), next(viewFile(id))].map((file) => () => { if (file.exists) file.delete(); }),
  () => remove(openEntry(id)),
  () => removeHardwareKeys(id)
]);

/**
 * Everything that isn't the current pairing's, or `spared`. What can't be deleted stays listed, for the next start.
 * So do the `unfinished`: a key of theirs may still come.
 */
async function eraseOthers({ current, ids }: Pairings, unfinished: ReadonlySet<string> = new Set(), spared: string | null = null): Promise<void> {
  const others = ids.filter((id) => id !== current && id !== spared);
  if (!others.length) return;
  const left = new Set(ids);
  await tryAll([
    ...others.map((id) => async () => {
      await erase(id);
      if (!unfinished.has(id)) left.delete(id);
    }),
    () => writePairings({ current, ids: [...left] })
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
  if (ANDROID()) deleteCopy();
  await remove(PAIRINGS);
  marker.create();
  // On iOS `create` doesn't say when it failed. What is saved now would be cleared at the next start.
  if (!marker.exists) throw failed('NO_MARKER');
}

// ── Preferences ──────────────────────────────────────────────────────────────

/**
 * Alerts were agreed to for one office, so they are saved with the ID of its pairing and count for no other. That is
 * what ends them, at the moment another pairing becomes the current one or none is. Without a pairing there are none.
 */
type PrefsEntry = PhonePrefs & { alertsFor?: string };

async function readPrefs(): Promise<PhonePrefs> {
  const v = await read(PREFS);
  if (!isRecord(v)) return {};
  const { alertsOptIn, alertsFor, ...rest } = v as PrefsEntry;
  return alertsFor !== undefined && alertsFor === (await readPairings()).current ? { ...rest, alertsOptIn } : rest;
}

async function writePrefs({ alertsOptIn, ...rest }: PhonePrefs): Promise<void> {
  const { current } = await readPairings();
  const entry: PrefsEntry = alertsOptIn === undefined || current === null ? rest : { ...rest, alertsOptIn, alertsFor: current };
  await write(PREFS, entry);
}

/** What is left in the entry of alerts that have ended. */
async function dropOldAlerts(): Promise<void> {
  const v = await read(PREFS);
  if (isRecord(v) && v.alertsFor !== undefined && v.alertsFor !== (await readPairings()).current) await writePrefs(await readPrefs());
}

export function createStorage(): AppStorage {
  let ready = false;
  /** The pairing whose keys were noted last in this run, until one is saved. */
  let making: string | null = null;
  /** All whose keys were noted in this run and that weren't saved. Nothing says when the last key was made. */
  const unfinished = new Set<string>();
  /** The list from before a save that was rejected, until it is put back. */
  let undo: Pairings | null = null;
  let last: Promise<unknown> = Promise.resolve();

  async function undoSave(): Promise<void> {
    if (!undo) return;
    await putBack(undo);
    undo = null;
  }

  /** One call at a time, each after the clearing that this start owes. */
  function turn<T>(work: () => Promise<T>): Promise<T> {
    const mine = last.then(async () => {
      if (!ready) {
        await clearDeletedApp();
        // If it can't now, what is there is still right.
        await matchCopy().catch(() => undefined);
        const pairings = await readPairings();
        // Left by a crash. If it can't be deleted now, it is still listed for the next start.
        await tryAll([() => eraseOthers(pairings), dropOldAlerts]).catch(() => undefined);
        ready = true;
      }
      await undoSave();
      return work();
    }).catch((e: unknown) => { throw codeOnly(e); });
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
    await writePairings(noted);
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
      const old = await note(id);
      await write(pairingEntry(id), pairing);
      const now = { current: id, ids: old.ids };
      try {
        await writePairings(now);
      } catch (e) {
        // Rejected is not saved, also in memory: what the caller does next must not end the old one.
        undo = old;
        await undoSave().catch(() => undefined);
        throw e;
      }
      making = null;
      unfinished.delete(id);
      // The new one is saved, whatever becomes of the old one: that is tried again at the next start.
      await tryAll([() => eraseOthers(now, unfinished), dropOldAlerts]).catch(() => undefined);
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
      // Named and not listed: the list was lost. Listed first, so that the next start goes on with it.
      const unlisted = id !== undefined && !ids.includes(id);
      if (id !== undefined && current !== null && current !== id) {
        if (!unlisted) return false;
        await writeBeforeErasing({ current, ids: [...ids, id] });
        await erase(id);
        await writePairings({ current, ids });
        return false;
      }
      const none = { current: null, ids: unlisted ? [...ids, id] : ids };
      if (current !== null || unlisted) await writeBeforeErasing(none);
      // Naming one leaves another that is being paired alone. Naming none ends that too.
      await tryAll([() => eraseOthers(none, unfinished, id === undefined || id === making ? null : making), dropOldAlerts]);
      return true;
    }),

    loadPrefs: () => turn(readPrefs),
    savePrefs: (prefs) => turn(async () => writePrefs({ ...(await readPrefs()), ...prefs })),

    noteKeys: (id) => turn(async () => {
      await note(id);
      making = id;
      unfinished.add(id);
    })
  };
}
