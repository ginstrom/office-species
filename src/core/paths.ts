/**
 * WHERE THE OFFICE KEEPS ITS FILES.
 *
 * config.json and about twenty stores live in `userData/data`. The folder above
 * it, Electron's `userData`, is Chromium's: its caches, cookies and storage. So
 * the one folder to back up is ours, and a store asks for `officeData()`, never
 * for `userData`. The app registers Electron's answer once at start (src/main/electronPaths.ts, the first import of main).
 *
 * A module that needs the folder asks `officePaths()`; it never imports
 * electron for it. Asking before a host registered is a wiring fault and
 * says so, rather than guessing a folder and writing a second config there.
 */
import { basename, join } from 'node:path';

export interface OfficePaths {
  /** Electron's folder for this user: Chromium's files, `floors/`, and ours in
   *  `data/`. It is what tells one install or floor from another. Read on every
   *  use, so a host may move it (a floor's own data dir). */
  userData(): string;
  /** Where the logs go. */
  logs(): string;
  /** A file or folder the program ships beside its code: `kg.cjs`,
   *  `kg-core.cjs`, `skills`, `md-slack-reply.cjs` (the Slack reply helper an
   *  agent runs). The app answers from its resources folder when packaged and
   *  from the repo in a dev run. */
  bundled(name: BundledName): string;
}

export type BundledName = 'kg.cjs' | 'kg-core.cjs' | 'skills' | 'models' | 'md-slack-reply.cjs';

/** Our folder in a `userData`: this one's, or the main install's for a floor. */
export const dataFolder = (userData: string): string => join(userData, 'data');

/** config.json and the stores. */
export const officeData = (): string => dataFolder(officePaths().userData());

/**
 * Electron's own answer on a Mac is `~/Library/Logs/<app>`, the same for every
 * floor, so each floor gets a folder in it. Elsewhere it is `userData/logs`,
 * which each floor has already. So does a run told to keep to its own folder.
 */
export function logsFolder(o: { platform: string; userData: string; appLogs: () => string; floor: boolean; ownFolder: boolean }): string {
  if (o.platform !== 'darwin' || o.ownFolder) return join(o.userData, 'logs');
  return o.floor ? join(o.appLogs(), 'floors', basename(o.userData)) : o.appLogs();
}

let registered: OfficePaths | null = null;

/** Called once by the host at start, before anything reads the config. */
export function setOfficePaths(paths: OfficePaths | null): void {
  registered = paths;
}

export function officePaths(): OfficePaths {
  if (!registered) throw new Error('office paths are not set: the host must call setOfficePaths() before the config or a store is read');
  return registered;
}

