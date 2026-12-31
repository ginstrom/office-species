import { DurableObject } from 'cloudflare:workers';
import { type Refusal, type Usage, decideRegistration, readLimits, usedPercent, utcDay, warningsDue } from './admission';
import type { RelayEnv } from './env';
import { emitMetric } from './metrics';

interface DayRow extends Record<string, SqlStorageValue> {
  registrations: number;
  worker: number;
  object: number;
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
        warned INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS registrations (
        day TEXT NOT NULL,
        address_hash TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS registrations_by_address ON registrations (address_hash);
    `);
  }

  /** Admits and counts a registration, or says why not. */
  register(addressHash: string): Refusal | null {
    const now = Date.now();
    const day = utcDay(now);
    const today = this.readDay(day);
    const fromAddress = this.ctx.storage.sql
      .exec<{ at: number }>('SELECT at FROM registrations WHERE address_hash = ? AND day = ?', addressHash, day)
      .toArray()
      .map((row) => row.at);
    const refusal = decideRegistration({
      now,
      fromAddress,
      registrationsToday: today.registrations,
      usage: today,
      limits: readLimits(this.env)
    });
    if (refusal) return refusal;
    this.startDay(day);
    this.ctx.storage.sql.exec('UPDATE days SET registrations = registrations + 1, object = object + 1 WHERE day = ?', day);
    this.ctx.storage.sql.exec('INSERT INTO registrations (day, address_hash, at) VALUES (?, ?, ?)', day, addressHash, now);
    return null;
  }

  /** Adds a sampled report of use, and logs each warning threshold the first time a day reaches it. */
  report(used: Usage): void {
    const day = utcDay(Date.now());
    this.startDay(day);
    this.ctx.storage.sql.exec(
      'UPDATE days SET worker = worker + ?, object = object + ? WHERE day = ?',
      used.worker,
      used.object + 1, // this report is a request too
      day
    );
    const today = this.readDay(day);
    const due = warningsDue(usedPercent(today, readLimits(this.env)), today.warned);
    if (due.length === 0) return;
    this.ctx.storage.sql.exec('UPDATE days SET warned = ? WHERE day = ?', Math.max(...due), day);
    for (const percent of due) {
      emitMetric('budget_warning', { percent, workerRequests: today.worker, objectRequests: today.object });
    }
  }

  private readDay(day: string): DayRow {
    const rows = this.ctx.storage.sql
      .exec<DayRow>('SELECT registrations, worker, object, warned FROM days WHERE day = ?', day)
      .toArray();
    return rows[0] ?? { registrations: 0, worker: 0, object: 0, warned: 0 };
  }

  /** Makes the day's row, and with it deletes every earlier day. */
  private startDay(day: string): void {
    const made = this.ctx.storage.sql.exec('INSERT OR IGNORE INTO days (day) VALUES (?)', day);
    if (made.rowsWritten === 0) return;
    this.ctx.storage.sql.exec('DELETE FROM days WHERE day <> ?', day);
    this.ctx.storage.sql.exec('DELETE FROM registrations WHERE day <> ?', day);
  }
}
