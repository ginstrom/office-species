/**
 * Codex's list of sessions, after its home was moved.
 *
 * `codex resume` opens the file that `state_<n>.sqlite` names for the session, by its full path, and looks nowhere else
 * (tried on 0.180.0: "no rollout found"). So when an agent's CODEX_HOME moves, out of the hive or with it to a new
 * office folder, each path that led to a session in the old one is written again for the new one.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** What this needs of better-sqlite3, and of node:sqlite in the tests. */
export type OpenSqliteToWrite = (path: string) => {
  prepare(sql: string): { all(...params: unknown[]): unknown[]; run(...params: unknown[]): unknown };
  close(): void;
};

const IN_A_HOME = /^.*[\\/]\.codex[\\/]((?:archived_)?sessions[\\/].+)$/;

/** Answers how many sessions it found again. Throws when the database can't be read. */
export function followCodexHome(home: string, open: OpenSqliteToWrite): number {
  let found = 0;
  for (const name of readdirSync(home).filter((n) => /^state_\d+\.sqlite$/.test(n))) {
    const db = open(join(home, name));
    try {
      if (!db.prepare("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'rollout_path'").all().length) continue;
      for (const { id, rollout_path: was } of db.prepare('SELECT id, rollout_path FROM threads').all() as { id: unknown; rollout_path: unknown }[]) {
        const inside = typeof was === 'string' && IN_A_HOME.exec(was)?.[1];
        const now = inside && join(home, inside);
        if (!now || now === was || !existsSync(now)) continue;
        db.prepare('UPDATE threads SET rollout_path = ? WHERE id = ?').run(now, id);
        found += 1;
      }
    } finally { db.close(); }
  }
  return found;
}
