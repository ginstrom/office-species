/**
 * The file behind the command gate, `commands.jsonl`: one line a row, appended
 * and flushed, the last line for an ID being the one that counts. At the start
 * it is written again without the old rows, and whatever was still acknowledged
 * becomes unknown: it never runs again.
 *
 * It holds no message text. It isn't sealed, and nothing in it grants anything.
 */
import { closeSync, copyFileSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import type { Command, RefusedWhy, Stage } from '../../shared/phone/protocol';

export interface CommandRow {
  device: string; id: string; at: number; name: string;
  /** Missing for an ID that was only asked about. */
  a?: Command['a'];
  on?: string;
  /** An approval: the tool, the answer, and which action it was for, as a hash. */
  tool?: string; decision?: 'allow' | 'deny'; digest?: string;
  /** Its answer reached the engine. */
  handed?: boolean;
  stage: Stage; reason?: RefusedWhy;
  /** Who had answered first, and when. */
  by?: 'desktop' | 'phone'; byAt?: string;
  /** The message to the bear that it sent. */
  mail?: string;
  /** Which question it answers, as a hash: the question's own words stay out. */
  asked?: string;
  /** SHA-256 hex digest of canonical command fields (`X8`); never stores raw text. */
  payloadHash?: string;
}

const DAY = 86_400_000;
/** More from one phone in a day than a person could send. Past it, nothing runs and nothing more is kept. */
const PER_DAY = 2000;
const keyOf = (device: string, id: string): string => `${device}\n${id}`;

export interface CommandRecord {
  get(device: string, id: string): CommandRow | undefined;
  /** Saves them, flushed to disk. False: they're not saved, and not remembered either. */
  put(rows: CommandRow[]): boolean;
  /** Remembers a row that couldn't be saved, for as long as the app runs. */
  hold(row: CommandRow): void;
  full(device: string): boolean;
  all(): IterableIterator<CommandRow>;
  /** Nothing is written after this. */
  close(): void;
}

/**
 * The rows the record shows, the newest first. Refused ones have their own limit,
 * so that a phone that isn't allowed can't push out what was really done.
 */
export function recordRows(rows: Iterable<CommandRow>, now: number): CommandRow[] {
  const since = now - PHONE_LIMITS.recordDays * DAY;
  let others = 0;
  let refused = 0;
  return [...rows]
    .filter((row) => row.a !== undefined && row.at > since)
    .sort((a, b) => b.at - a.at)
    .filter((row) => (row.stage === 'refused' ? ++refused <= PHONE_LIMITS.recordRefusedMax : ++others <= PHONE_LIMITS.recordMax));
}

const lines = (rows: Iterable<CommandRow>): string => [...rows].map((row) => `${JSON.stringify(row)}\n`).join('');

function write(file: string, flags: 'a' | 'w', text: string): void {
  const fd = openSync(file, flags, 0o600);
  try {
    // A write may take only part of it, on a disk that is nearly full.
    const data = Buffer.from(text);
    for (let done = 0; done < data.length;) {
      const wrote = writeSync(fd, data, done, data.length - done);
      if (!(wrote > 0)) throw new Error('short write');
      done += wrote;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const oneOf = <T extends string>(all: Record<T, true>) => (v: unknown): boolean => typeof v === 'string' && Object.prototype.hasOwnProperty.call(all, v);
const text = (v: unknown): boolean => typeof v === 'string';
const optional = (check: (v: unknown) => boolean) => (v: unknown): boolean => v === undefined || check(v);

/** Every field, as the record shows and sends them. The file isn't sealed: anything could be in it. */
const FIELDS: Record<keyof CommandRow, (v: unknown) => boolean> = {
  device: text, id: text, name: text,
  at: (v) => typeof v === 'number' && Number.isFinite(v),
  a: optional(oneOf<Command['a']>({ 'tell-bear': true, answer: true, steer: true, pause: true, resume: true, stop: true, 'go-on': true, approve: true, reply: true })),
  stage: oneOf<Stage>({ acknowledged: true, applied: true, refused: true, unknown: true }),
  reason: optional(oneOf<RefusedWhy>({
    expired: true, answered: true, gone: true, changed: true, 'not-permitted': true, 'not-available': true,
    invalid: true, problems: true, failed: true, 'never-arrived': true, paused: true, gated: true
  })),
  by: optional(oneOf<'desktop' | 'phone'>({ desktop: true, phone: true })),
  decision: optional(oneOf<'allow' | 'deny'>({ allow: true, deny: true })),
  handed: optional((v) => typeof v === 'boolean'),
  tool: optional(text), digest: optional(text), on: optional(text), byAt: optional(text), mail: optional(text), asked: optional(text), payloadHash: optional(text)
};

const isRow = (row: unknown): row is CommandRow =>
  !!row && typeof row === 'object' && Object.entries(FIELDS).every(([field, check]) => check((row as Record<string, unknown>)[field]));

export function createCommandRecord({ file, now, log }: { file: string; now: () => number; log: (line: string) => void }): CommandRecord {
  const rows = new Map<string, CommandRow>();
  /** A failed append may have left half a line behind. */
  let torn = false;
  let closed = false;

  function setAside(how: (from: string, to: string) => void): void {
    try {
      how(file, `${file}.unreadable-${now()}`);
      log('[phone] the record of commands was damaged, and was set aside');
    } catch {
      log('[phone] the record of commands could not be read');
    }
  }

  function load(): void {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') setAside(renameSync);
      return;
    }
    let damaged = false;
    for (const line of text.split('\n')) {
      if (!line) continue;
      let row: unknown;
      try { row = JSON.parse(line); } catch { /* counted below */ }
      if (isRow(row)) rows.set(keyOf(row.device, row.id), row);
      else damaged = true;
    }
    if (damaged) setAside(copyFileSync);

    // IDs are kept for a day however many there are, and the newest for 30 days up to a limit,
    // so that none runs twice. What the record shows is kept as well.
    const shown = new Set(recordRows(rows.values(), now()));
    const newest = [...rows.values()].sort((a, b) => b.at - a.at);
    const kept = newest.filter((row, i) => shown.has(row) || now() - row.at < DAY || (i < PHONE_LIMITS.recordMax && now() - row.at < PHONE_LIMITS.recordDays * DAY));
    rows.clear();
    for (const row of kept.reverse()) {
      if (row.stage === 'acknowledged') row.stage = 'unknown';
      rows.set(keyOf(row.device, row.id), row);
    }
    try {
      write(`${file}.tmp`, 'w', lines(rows.values()));
      renameSync(`${file}.tmp`, file);
    } catch {
      log('[phone] the record of commands could not be written again');
    }
  }

  load();

  const hold = (row: CommandRow): void => { rows.set(keyOf(row.device, row.id), row); };

  return {
    get: (device, id) => rows.get(keyOf(device, id)),
    put(added) {
      if (closed) return false;
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        write(file, 'a', `${torn ? '\n' : ''}${lines(added)}`);
        torn = false;
      } catch {
        torn = true;
        log('[phone] the record of commands could not be saved');
        return false;
      }
      added.forEach(hold);
      return true;
    },
    hold,
    full(device) {
      let today = 0;
      for (const row of rows.values()) if (row.device === device && now() - row.at < DAY) today++;
      return today >= PER_DAY;
    },
    all: () => rows.values(),
    close() { closed = true; }
  };
}
