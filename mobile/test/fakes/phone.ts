/**
 * The phone under `PhoneStorage`: its Keychain and its files, which outlive the app's process.
 * Every change is one step, and the process can die at any of them. Modelled on the native code of
 * expo-secure-store 58.0.4 and expo-file-system 58.0.18: on iOS a move over a file deletes it first.
 *
 * Which of the two phones it is, `Platform.OS` says. Android's entries are `SharedPreferences`: a change is made in
 * memory and then the whole file is written. When that write fails, the change stays in memory, `setItemAsync` says
 * nothing and `deleteItemAsync` rejects. The next one writes everything again, also if it changes nothing itself.
 * One that changes nothing when nothing is behind writes nothing, and so can't fail.
 * A read there of an entry it can't decrypt deletes that entry and gives null, as if it had never been.
 */
import { Platform } from 'react-native';

const android = () => Platform.OS === 'android';

export class Died extends Error {}
/** As the native modules fail: with a code, and a text that names the entry or the file. */
const failure = (code: string, name: string) => Object.assign(new Error(`${code}: it went wrong for '${name}'`), { code });

export const phone = {
  entries: new Map<string, string>(),
  /** Android: the entries as last written. `restart` reads them again. */
  disk: new Map<string, string>(),
  /** Android: a change in memory isn't on the disk. */
  behind: false,
  options: [] as unknown[],
  files: new Map<string, Uint8Array>(),
  hardwareKeys: new Set<string>(),
  /** What happened, in order. */
  did: [] as string[],
  locked: false,
  /** Reads of entries and files that fail, by part of the name. */
  unreadable: null as string | null,
  /** Android: the names of entries whose Keystore key doesn't fit any more, until they are written again. */
  undecryptable: new Set<string>(),
  /** Changes that fail, by part of what would be in `did`. */
  refuses: null as string | ((what: string) => boolean) | null,
  /** Changes left before the process dies. */
  steps: Infinity,
  /** iOS's `createFile` doesn't say when it fails. */
  createsNothing: false,
  /** Changes left before the disk is full. */
  room: Infinity,
  /** What a full disk refuses: everything, or only the entries (a small file may still fit). */
  full: 'all' as 'all' | 'entries'
};

export function newPhone(): void {
  phone.entries.clear();
  phone.disk.clear();
  phone.undecryptable.clear();
  phone.files.clear();
  phone.hardwareKeys.clear();
  phone.options = [];
  phone.did = [];
  Object.assign(phone, { behind: false, locked: false, unreadable: null, refuses: null, steps: Infinity, createsNothing: false, room: Infinity, full: 'all' });
}

/** The app's process ends and starts: on Android, what never reached the disk is gone. */
export function restart(): void {
  if (!android()) return;
  phone.entries = new Map(phone.disk);
  phone.behind = false;
}

/** Deleting the iPhone app takes its files and leaves the Keychain. */
export const deleteApp = (): void => phone.files.clear();

export function change(what: string, apply: () => void, half?: () => void): void {
  if (phone.steps <= 0) {
    if (phone.steps === 0) half?.();
    phone.steps = -1;
    throw new Died();
  }
  const { refuses } = phone;
  if (typeof refuses === 'function' ? refuses(what) : refuses && what.includes(refuses)) throw failure('REFUSED', what);
  phone.steps--;
  phone.room--;
  phone.did.push(what);
  apply();
}

function read<T>(name: string, get: () => T): T {
  if (phone.steps < 0) throw new Died();
  if (phone.unreadable && name.includes(phone.unreadable)) throw failure('READ_FAILED', name);
  return get();
}
function unlocked(): void {
  if (phone.locked) throw failure('ERR_KEY_CHAIN', 'any');
}

/** Android's `commit()`. */
function commit(): boolean {
  if (!phone.behind) return true;
  if (phone.room < 0) return false;
  phone.disk = new Map(phone.entries);
  phone.behind = false;
  return true;
}
/** Half of the file is there, and the call fails. */
function needsRoom(): void {
  if (phone.room < 0 && phone.full === 'all') throw failure('ENOSPC', 'the file');
}

export const secureStore = {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  async getItemAsync(key: string, options: unknown) {
    phone.options.push(options);
    unlocked();
    return read(key, () => {
      if (android() && phone.undecryptable.delete(key)) {
        phone.entries.delete(key);
        phone.behind = true;
        if (!commit()) throw failure('ERR_DELETE', key);
      }
      return phone.entries.get(key) ?? null;
    });
  },
  async setItemAsync(key: string, value: string, options: unknown) {
    if (!/^[\w.-]+$/.test(key)) throw new Error('Invalid key');
    phone.options.push(options);
    unlocked();
    change(`set ${key}`, () => {
      if (!android() && phone.room < 0) throw failure('ERR_KEY_CHAIN', key);
      phone.entries.set(key, value);
      phone.behind = true;
      phone.undecryptable.delete(key);
      commit();
    });
  },
  async deleteItemAsync(key: string, options: unknown) {
    phone.options.push(options);
    change(`delete ${key}`, () => {
      if (phone.entries.delete(key)) phone.behind = true;
      if (!commit() && android()) throw failure('ERR_DELETE', key);
    });
  }
};

class File {
  uri: string;
  constructor(dir: string, name?: string) { this.uri = name === undefined ? dir : `${dir}/${name}`; }
  get name() { return this.uri.slice(this.uri.lastIndexOf('/') + 1); }
  get exists() { return !phone.unreadable?.includes('file:') && phone.files.has(this.uri); }
  create() {
    if (phone.files.has(this.uri)) throw failure('ERR_DESTINATION_ALREADY_EXISTS', this.uri);
    change(`create ${this.uri}`, () => { needsRoom(); if (!phone.createsNothing) phone.files.set(this.uri, new Uint8Array()); });
  }
  delete() {
    if (!phone.files.has(this.uri)) throw failure('ERR_UNABLE_TO_DELETE', this.uri);
    change(`delete ${this.uri}`, () => phone.files.delete(this.uri));
  }
  async bytes() {
    return read(this.uri, () => {
      const bytes = phone.files.get(this.uri);
      if (!bytes) throw failure('ERR_NO_FILE', this.uri);
      return bytes.slice();
    });
  }
  async write(bytes: Uint8Array) {
    const half = () => phone.files.set(this.uri, bytes.slice(0, bytes.length / 2));
    change(`write ${this.uri}`, () => {
      half();
      needsRoom();
      phone.files.set(this.uri, bytes.slice());
    }, half);
  }
  async move(to: File, options?: { overwrite?: boolean }) {
    const bytes = phone.files.get(this.uri);
    if (!bytes) throw failure('ERR_NO_FILE', this.uri);
    if (phone.files.has(to.uri)) {
      if (!options?.overwrite) throw failure('ERR_DESTINATION_ALREADY_EXISTS', this.uri);
      change(`delete ${to.uri}`, () => phone.files.delete(to.uri));
    }
    change(`move ${this.uri}`, () => { phone.files.set(to.uri, bytes); phone.files.delete(this.uri); });
    this.uri = to.uri;
  }
}
class Directory {
  constructor(public uri: string) {}
  list() {
    return read(this.uri, () => [...phone.files.keys()].filter((f) => f.startsWith(`${this.uri}/`)).map((f) => new File(f)));
  }
}
export const fileSystem = { File, Directory, Paths: { document: 'file:documents', cache: 'file:caches' } };
