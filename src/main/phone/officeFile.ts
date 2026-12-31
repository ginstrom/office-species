/**
 * `<userData>/phone/office.json`: whether phone access is on, and where. It is
 * not sealed, since nothing in it grants anything: a phone is let in only by the
 * sealed list beside it (./devices). Folder 0700, file 0600.
 */
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export interface OwnCertificateChoice { name: string; chainFile: string; keyFile: string }

export interface OfficeFile {
  on: boolean;
  address?: string;
  /** Kept from the first time, since phones know the office by it. */
  port?: number;
  officeId?: string;
  own?: OwnCertificateChoice;
  /** Phones also answer Codex and helpers while somebody is at the computer. */
  always?: true;
}

export const isOwnChoice = (v: unknown): v is OwnCertificateChoice => {
  const o = v as OwnCertificateChoice | null;
  return typeof o === 'object' && o !== null && [o.name, o.chainFile, o.keyFile].every((s) => typeof s === 'string' && s.length > 0 && s.length <= 4096);
};

const nameOf = (dir: string): string => join(dir, 'office.json');

/** Off when there is no file. A damaged one is set aside. */
export function readOfficeFile(dir: string, now: number, log: (line: string) => void): OfficeFile {
  let text: string;
  try {
    text = readFileSync(nameOf(dir), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log('[phone] the phone settings could not be read');
    return { on: false };
  }
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    if (typeof v !== 'object' || v === null || typeof v.on !== 'boolean') throw new Error('not ours');
    return {
      on: v.on,
      ...(typeof v.address === 'string' ? { address: v.address } : {}),
      ...(Number.isInteger(v.port) && (v.port as number) > 0 && (v.port as number) < 65536 ? { port: v.port as number } : {}),
      ...(typeof v.officeId === 'string' ? { officeId: v.officeId } : {}),
      ...(isOwnChoice(v.own) ? { own: { name: v.own.name, chainFile: v.own.chainFile, keyFile: v.own.keyFile } } : {}),
      ...(v.always === true ? { always: true as const } : {})
    };
  } catch {
    log('[phone] the phone settings were damaged; they were set aside');
    try { renameSync(nameOf(dir), `${nameOf(dir)}.unreadable-${now}`); } catch { /* left where it is */ }
    return { on: false };
  }
}

export function writeOfficeFile(dir: string, file: OfficeFile): boolean {
  const to = nameOf(dir);
  const temp = `${to}.tmp`;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    rmSync(temp, { force: true });
    const fd = openSync(temp, 'w', 0o600);
    try {
      writeSync(fd, JSON.stringify(file));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, to);
    return true;
  } catch {
    return false;
  }
}

export const removeOfficeFile = (dir: string): void => rmSync(nameOf(dir), { force: true });
