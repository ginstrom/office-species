/**
 * A HIVE'S PRIVATE FILES: what the app and the engines run or trust.
 *
 * Every sandboxed agent may write the whole hive folder: its mail, the board and its notes are there. The hook
 * scripts, the launchers, the hook socket and each agent's engine settings used to be there too, and the engines run
 * hooks outside the sandbox. So an agent could replace the script that carries a person's answer to its own
 * permission request. They are now in a folder of their own for each hive, `<base>/<hash of the hive's path>`, which is
 * no agent's to write. Base is `~/.office-species`: short, because a socket's path has a limit, and the same for every
 * install and floor of this user, because Codex sessions are in here and a hive can be opened by either.
 *
 *   hive, id       the hive this belongs to, and a random ID that the hive has a copy of (`leftBehind`)
 *   moving.json    what is still to be moved out of the hive, once (`takePrivatePlace`)
 *   moved          all of it was
 *   hooks.sock     where the hook script talks to the app
 *   bin/           the scripts; bin/runtime/ is last on each agent's PATH
 *   agents/<id>/   settings.json, .codex (CODEX_HOME), and the other engines' settings and plugins
 */
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, chmodSync, constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { hookSockTooLong, shortHookSockPath } from '../core/hookSockPlace';

/** The real path, so that a hive is the same one through a link. What isn't there yet is taken as it is written. */
function realPath(path: string): string {
  const full = resolve(path);
  try { return realpathSync.native(full); } catch { return dirname(full) === full ? full : join(realPath(dirname(full)), basename(full)); }
}

/** With no base (a test's hive) the folder is beside the hive. */
export function privateRootOf(hiveRoot: string, base: string | null): string {
  return base ? join(base, createHash('sha256').update(realPath(hiveRoot)).digest('hex').slice(0, 8)) : `${resolve(hiveRoot)}.private`;
}

/** The hook socket of a hive, on macOS and Linux. Only a very long home folder's name puts it in the temp folder, which
 *  a sandboxed Codex agent may write. */
export function hiveSockPath(hiveRoot: string, base: string | null): string {
  const own = join(privateRootOf(hiveRoot, base), 'hooks.sock');
  return hookSockTooLong(own) ? shortHookSockPath(realPath(hiveRoot)) : own;
}

/** Null for an ID that is not a plain name. The registry, where IDs are read, is a file that agents can write. */
export function privateAgentDir(privateRoot: string, id: string): string | null {
  return id && id !== '.' && id !== '..' && basename(id) === id && !id.includes('\\') ? join(privateRoot, 'agents', id) : null;
}

/** What an agent's folder in the hive held for its engine. Only sessions, databases and sign-ins come along: an agent
 *  could have put anything here, and the rest is what an engine runs or obeys (settings, hooks, plugins, packages, saved
 *  approvals). OpenCode's folder held nothing else. Crush's (`.crush-data`) is one file with its sign-ins in among settings
 *  that it obeys, so it isn't taken either, and the person signs in again. */
interface Store {
  files: RegExp;
  /** Folders, and the files they may hold. */
  folders: Record<string, RegExp>;
}
const STORES: Record<string, Store> = {
  '.codex': {
    files: /^(?:auth\.json|\.credentials\.json|history\.jsonl|session_index\.jsonl|installation_id|[a-z_]+_\d+\.sqlite(?:-wal|-shm)?)$/,
    // The pid files say which daemon of an older version to stop (codexDaemons.ts).
    folders: { sessions: /\.jsonl(?:\.zst)?$/, archived_sessions: /\.jsonl(?:\.zst)?$/, memories: /\.md$/, 'app-server-daemon': /^daemon(?:-updater)?\.pid$/ }
  },
  '.pi-agent': { files: /^auth\.json$/, folders: { sessions: /\.jsonl$/ } }
};
/** The folder that an engine can't start without, if the hive had one. */
const STORE_OF: Record<string, string> = { codex: '.codex', pi: '.pi-agent' };
/** What is written new at each start. */
const ENGINE_SETTINGS = ['settings.json', '.gemini-hive', '.cursor-hive', 'crush.json', 'hive-identity.md'];
/** The scripts and launchers that were in the hive's bin folder. */
const OLD_BIN = ['cth-hook.cjs', 'hive-proxy.cjs', 'hive-node', 'hive-node.cmd', 'hive-compact.cjs', 'md-limits.cjs', 'md-models.cjs', 'agy-hook.cjs', 'grok-hook.cjs', 'runtime'];

/** An agent's sessions are still in the hive, so it can't start: its engine would open an empty home. */
export class EngineFilesNotMoved extends Error {
  readonly name = 'EngineFilesNotMoved';
}

/** `name` is null while the folder can't be read: what's in it is still to be listed. `where` is what was in the way. */
interface Item { id: string; store: string; name: string | null; where?: string }
type Named = Item & { name: string };
const HIVE_ID = '.private-id';

const kind = (path: string): 'folder' | 'file' | 'link' | 'other' | null => {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return st ? st.isDirectory() ? 'folder' : st.isFile() ? 'file' : st.isSymbolicLink() ? 'link' : 'other' : null;
};
const names = (dir: string): string[] => (kind(dir) === 'folder' ? readdirSync(dir) : []);
const text = (path: string): string | null => { try { return kind(path) === 'file' ? readFileSync(path, 'utf8') : null; } catch { return null; } };

/** Whole or not at all, and never through a link that is there. */
export function replaceFile(path: string, content: string): void {
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx' });
  try { renameSync(tmp, path); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

/** Links stay links, and pipes and sockets are left out. */
const copyTree = (from: string, to: string): void => cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter: (p) => kind(p) !== 'other' });

/** Everything in the hive that is to be moved. */
function listItems(hiveRoot: string): Item[] {
  const agents = join(hiveRoot, 'agents');
  return names(agents).filter((id) => privateAgentDir('', id) && kind(join(agents, id)) === 'folder').flatMap((id) => Object.keys(STORES).flatMap((store) => {
    try { return listStore(hiveRoot, id, store); } catch (e) { return [{ id, store, name: null, where: inTheWay(e, join(agents, id, store)) }]; }
  }));
}
function listStore(hiveRoot: string, id: string, store: string): Item[] {
  const { files, folders } = STORES[store];
  return names(join(hiveRoot, 'agents', id, store)).filter((name) => files.test(name) || Object.hasOwn(folders, name)).map((name) => ({ id, store, name }));
}

/** The file or folder that a person has to look at, after `e`. */
function inTheWay(e: unknown, tried: string): string {
  const { path = tried, dest } = e as NodeJS.ErrnoException & { dest?: string };
  const shut = [dirname(path), path, ...(dest ? [dirname(dest)] : [])].find((p) => {
    try { accessSync(p, constants.R_OK | constants.W_OK | (kind(p) === 'folder' ? constants.X_OK : 0)); return false; } catch (why) { return (why as NodeJS.ErrnoException).code !== 'ENOENT'; }
  });
  return shut ?? path;
}

/** A link the app made, which puts an agent's sessions where usage tools look: `~/.codex/<kind>/office-species/<hive>/<id>`. */
function isOwnLink(path: string, { id, store, name }: Named): boolean {
  if (store !== '.codex' || !/^(?:archived_)?sessions$/.test(name)) return false;
  try {
    const root = realpathSync(join(homedir(), '.codex', name, 'office-species'));
    const target = realpathSync(resolve(dirname(path), readlinkSync(path)));
    return basename(target) === id && dirname(dirname(target)) === root && /^[0-9a-f]{12}$/.test(basename(dirname(target)));
  } catch { return false; }
}

/** Delete what isn't a plain file with a name that `may` be there. A file with a second name is made a copy: the other
 *  name may be where an agent writes. */
function keepPlain(path: string, may: RegExp): void {
  const what = kind(path);
  if (what === 'folder' && basename(path) !== '.git') { for (const name of readdirSync(path)) keepPlain(join(path, name), may); return; }
  if (what !== 'file' || !may.test(basename(path))) { rmSync(path, { recursive: true, force: true }); return; }
  if (lstatSync(path).nlink < 2) return;
  const copy = `${path}.${randomUUID()}.tmp`;
  copyFileSync(path, copy);
  renameSync(copy, path);
}

/** Pi runs a key that starts with "!" as a command. */
const runsACommand = (json: string): boolean => {
  try {
    let runs = false;
    JSON.parse(json, (_key, value) => { if (typeof value === 'string' && value.trimStart().startsWith('!')) runs = true; return value; });
    return runs;
  } catch { return true; }
};

/** Move one item. It is looked over where no agent can change it any more, and only then put in its place. */
function moveItem(hiveRoot: string, own: string, item: Named): void {
  const from = join(hiveRoot, 'agents', item.id, item.store, item.name);
  const to = join(privateAgentDir(own, item.id)!, item.store, item.name);
  const incoming = join(own, 'incoming', item.id, item.store, item.name);
  if (kind(to)) return;
  // Each folder on the way is a real one, or it could lead to another agent's files.
  const there = [join(hiveRoot, 'agents'), dirname(dirname(from)), dirname(from)].every((dir) => kind(dir) === 'folder') && kind(from);
  if (there) {
    rmSync(incoming, { recursive: true, force: true });
    mkdirSync(dirname(incoming), { recursive: true });
    try { renameSync(from, incoming); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      // Another disk. What is left of a copy that was cut off is deleted above.
      copyTree(from, incoming);
    }
  }
  if (!kind(incoming)) return;
  const { files, folders } = STORES[item.store];
  const may = files.test(item.name) ? files : folders[item.name];
  if (!(kind(incoming) === 'link' && isOwnLink(incoming, item))) {
    if (kind(incoming) !== (may === files ? 'file' : 'folder')) rmSync(incoming, { recursive: true, force: true });
    else keepPlain(incoming, may);
    if (item.store === '.pi-agent' && may === files && runsACommand(text(incoming) ?? '')) rmSync(incoming, { force: true });
  }
  if (!kind(incoming)) { console.warn(`[hive] ${from} was not taken: it isn't what an engine writes there`); return; }
  mkdirSync(dirname(to), { recursive: true });
  renameSync(incoming, to);
  // Only there still if it was copied.
  try { rmSync(from, { recursive: true, force: true }); } catch { /* never read again */ }
}

/**
 * A hive folder that was moved by hand: its private folder still has the old path's name. The ID in the hive is only a
 * hint, since agents can write it. So the hive that the folder names must also be gone, every agent in the folder must
 * be in this hive, and this hive must have nothing of its own. If in doubt, nothing is taken.
 */
function leftBehind(hiveRoot: string, base: string, own: string): string | null {
  const id = text(join(hiveRoot, HIVE_ID));
  if (!id || !existsSync(base)) return null;
  const ids = names(join(hiveRoot, 'agents'));
  const known = names(base).map((name) => join(base, name)).filter((dir) => /^[0-9a-f]{8}$/.test(basename(dir)) && dir !== own && text(join(dir, 'id')) === id);
  if (!known.length) return null;
  const right = known.filter((dir) => {
    const hive = text(join(dir, 'hive'));
    const has = names(join(dir, 'agents'));
    return !!hive && !existsSync(hive) && has.length > 0 && has.every((agent) => ids.includes(agent));
  });
  if (known.length === 1 && right.length === 1 && !listItems(hiveRoot).length) return right[0];
  console.warn(`[hive] ${known.join(', ')} may hold this hive's earlier sessions, but that isn't certain, so they were not taken`);
  return null;
}

const told = new Set<string>();
function complain(what: string, e: unknown): void {
  if (told.has(what)) return;
  told.add(what);
  console.error(`[hive] ${what} could not be moved out of the hive:`, e);
}

/** The hive and its private folder have the same ID. */
function shareId(hiveRoot: string, own: string, fresh = false): void {
  const id = (!fresh && text(join(own, 'id'))) || randomUUID();
  if (text(join(own, 'id')) !== id) replaceFile(join(own, 'id'), id);
  if (text(join(hiveRoot, HIVE_ID)) === id) return;
  try { replaceFile(join(hiveRoot, HIVE_ID), id); } catch (e) { complain('the ID', e); }
}

function makeFolder(own: string, base: string | null): void {
  for (const dir of base ? [base, own] : [own]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
}

/**
 * Make the hive's private folder. The first time, move there what the hive still holds. What that is gets listed once:
 * whatever lies at the old places later was put there by an agent, and is never read. An item that can't be moved is
 * tried again the next time, and a folder that can't be read is listed when it can. Only its own agent waits for it, on
 * that engine. Answers the items that are left.
 */
export function takePrivatePlace(hiveRoot: string, base: string | null): Item[] {
  const own = privateRootOf(hiveRoot, base);
  if (existsSync(join(own, 'moved'))) { shareId(hiveRoot, own); return []; }
  if (base && !existsSync(own)) {
    try {
      const old = leftBehind(hiveRoot, base, own);
      if (old) renameSync(old, own);
    } catch (e) { console.warn('[hive] could not tell whether this hive was moved here, so no earlier sessions were taken:', e); }
  }
  makeFolder(own, base);
  mkdirSync(join(own, 'agents'), { recursive: true });
  replaceFile(join(own, 'hive'), realPath(hiveRoot));
  shareId(hiveRoot, own);
  if (existsSync(join(own, 'moved'))) return [];

  const list = join(own, 'moving.json');
  const was = text(list);
  // Written down before anything is moved, and again when there's less to do.
  let saved = was ?? '';
  const save = (now: Item[]): void => { const json = JSON.stringify(now); if (json !== saved) replaceFile(list, saved = json); };
  const items = (was === null ? listItems(hiveRoot) : JSON.parse(was) as Item[]).flatMap((item) => {
    if (item.name !== null) return [item];
    const folder = join(hiveRoot, 'agents', item.id, item.store);
    try { return listStore(hiveRoot, item.id, item.store); } catch (e) { complain(folder, e); return [{ ...item, where: inTheWay(e, folder) }]; }
  });
  save(items);
  const left = items.flatMap((item): Item[] => {
    if (item.name === null) return [item];
    try { moveItem(hiveRoot, own, { ...item, name: item.name }); return []; } catch (e) {
      const path = join(hiveRoot, 'agents', item.id, item.store, item.name);
      complain(path, e);
      return [{ ...item, where: inTheWay(e, path) }];
    }
  });
  // Nothing reads these any more, so one that can't be deleted holds nothing up.
  const old = [...names(join(hiveRoot, 'agents')).filter((id) => kind(join(hiveRoot, 'agents', id)) === 'folder').flatMap((id) => ENGINE_SETTINGS.map((name) => join('agents', id, name))),
    ...(kind(join(hiveRoot, 'bin')) === 'folder' ? OLD_BIN.map((name) => join('bin', name)) : []), 'hooks.sock'];
  for (const name of old) { try { rmSync(join(hiveRoot, name), { recursive: true, force: true }); } catch (e) { complain(name, e); } }
  if (left.length) { save(left); return left; }
  writeFileSync(join(own, 'moved'), '', 'utf8');
  for (const name of ['moving.json', 'incoming']) rmSync(join(own, name), { recursive: true, force: true });
  return [];
}

/** What an agent's engine needs that is still to be moved, if anything. */
export const waitsFor = (left: Item[], id: string, provider: string | undefined): Item | undefined =>
  left.find((item) => item.id === id && item.store === STORE_OF[provider ?? '']);

/** The hive was copied to a new home: its private files are copied too, and the old ones stay with the old copy. */
export function copyPrivatePlace(fromHive: string, toHive: string, base: string | null): void {
  const from = privateRootOf(fromHive, base);
  const to = privateRootOf(toHive, base);
  if (!existsSync(from) || from === to) return;
  // An office was there before: its files are kept under another name.
  if (existsSync(to)) renameSync(to, `${to}.${Date.now()}`);
  makeFolder(to, base);
  copyTree(from, to);
  chmodSync(to, 0o700);
  replaceFile(join(to, 'hive'), realPath(toHive));
  shareId(toHive, to, true);
}
