import { DurableObject } from 'cloudflare:workers';
import { type Refusal, type Usage, decideRegistration, readLimits, usedPercent, utcDay, warningsDue } from './admission';
import type { RelayEnv } from './env';
import { emitMetric } from './metrics';

interface DayRow extends Record<string, SqlStorageValue> {
  registrations: number;
  worker: number;
  object: number;
  rows: number;
  warned: number;
}

/** One for the whole relay: today's registrations and an estimate of today's use. Holds no plain address. */
export class AdmissionDO extends DurableObject<RelayEnv> {
  constructor(ctx: DurableObjectState, env: RelayEnv) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS days (
        day TEXT PRIMARY KEY,
        registrations INTEGER NOT NULL DEFAULT 0,
        worker INTEGER NOT NULL DEFAULT 0,
        object INTEGER NOT NULL DEFAULT 0,
        rows INTEGER NOT NULL DEFAULT 0,
        warned INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS registrations (
        day TEXT NOT NULL,
        address_hash TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS registrations_by_address ON registrations (address_hash);
    `);
  }

  /** Admits and counts a registration, or says why not. An IPv6 one has a second row, for its /48. */
  register(addressHash: string, networkHash: string | null): Refusal | null {
    const now = Date.now();
    const day = utcDay(now);
    const today = this.readDay(day);
    const registeredBy = (hash: string) => this.ctx.storage.sql
      .exec<{ at: number }>('SELECT at FROM registrations WHERE address_hash = ? AND day = ?', hash, day)
      .toArray()
      .map((row) => row.at);
    const refusal = decideRegistration({
      now,
      fromAddress: registeredBy(addressHash),
      fromNetwork: networkHash ? registeredBy(networkHash).length : 0,
      registrationsToday: today.registrations,
      usage: today,
      limits: readLimits(this.env)
    });
    if (refusal) return refusal;
    const started = this.startDay(day);
    let rowsWritten = 0;
    for (const hash of networkHash ? [addressHash, networkHash] : [addressHash]) {
      rowsWritten += this.ctx.storage.sql.exec(
        'INSERT INTO registrations (day, address_hash, at) VALUES (?, ?, ?)',
        day,
        hash,
        now
      ).rowsWritten;
    }
    this.ctx.storage.sql.exec(
      'UPDATE days SET registrations = registrations + 1, object = object + 1, rows = rows + ? WHERE day = ?',
      started + rowsWritten + 1, // this update is a row too
      day
    );
    return null;
  }

  /** Adds a sampled report of use, and logs each warning threshold the first time a day reaches it. */
  report(used: Usage): void {
    const day = utcDay(Date.now());
    const started = this.startDay(day);
    this.ctx.storage.sql.exec(
      'UPDATE days SET worker = worker + ?, object = object + ?, rows = rows + ? WHERE day = ?',
      used.worker,
      used.object + 1, // this report is a request too, and this update a row
      used.rows + started + 1,
      day
    );
    const today = this.readDay(day);
    const due = warningsDue(usedPercent(today, readLimits(this.env)), today.warned);
    if (due.length === 0) return;
    this.ctx.storage.sql.exec('UPDATE days SET warned = ?, rows = rows + 1 WHERE day = ?', Math.max(...due), day);
    for (const percent of due) {
      emitMetric('budget_warning', {
        percent,
        workerRequests: today.worker,
        objectRequests: today.object,
        rowsWritten: today.rows
      });
    }
  }

  private readDay(day: string): DayRow {
    const rows = this.ctx.storage.sql
      .exec<DayRow>('SELECT registrations, worker, object, rows, warned FROM days WHERE day = ?', day)
      .toArray();
    return rows[0] ?? { registrations: 0, worker: 0, object: 0, rows: 0, warned: 0 };
  }

  /** Makes the day's row, and with it deletes every earlier day. Returns the rows that took. */
  private startDay(day: string): number {
    const made = this.ctx.storage.sql.exec('INSERT OR IGNORE INTO days (day) VALUES (?)', day);
    if (made.rowsWritten === 0) return 0;
    const days = this.ctx.storage.sql.exec('DELETE FROM days WHERE day <> ?', day);
    const registrations = this.ctx.storage.sql.exec('DELETE FROM registrations WHERE day <> ?', day);
    return made.rowsWritten + days.rowsWritten + registrations.rowsWritten;
  }
}
