/**
 * When the office's jokes turn up. Only the deciding is here: Bobs.ts, Rounds.ts,
 * MondayNotice.ts and OfficeFloor.tsx do the drawing.
 */
import type { SpeciesId } from '@shared/species';

export interface Tile { x: number; y: number }

// ─── The Bobs ───────────────────────────────────────────────────────────────

export type Level = 'healthy' | 'steering' | 'constrained' | 'stopped';
const SEVERITY: Record<Level, number> = { healthy: 0, steering: 1, constrained: 2, stopped: 3 };

/** Who needs auditing most. They stay where they are unless somebody else is worse. */
export function whoToAudit(levels: ReadonlyMap<string, Level>, now: string | null): string | null {
  let worst = now !== null && levels.has(now) ? now : null;
  for (const [id, level] of levels) if (worst === null || SEVERITY[level] > SEVERITY[levels.get(worst)!]) worst = id;
  return worst;
}

/** Two places to stand by a desk, one on each side if there's room. */
export function besideDesk(desk: Tile, free: (x: number, y: number) => boolean): [Tile, Tile] | null {
  const near: Tile[] = [];
  for (let y = desk.y - 2; y <= desk.y + 2; y++) for (let x = desk.x - 3; x <= desk.x + 3; x++) {
    if ((x !== desk.x || y !== desk.y) && free(x, y)) near.push({ x, y });
  }
  // A step in front of the desk, so they don't cover who they've come to see.
  const cost = (t: Tile, side: number): number => Math.abs(t.x - (desk.x + side)) * 2 + Math.abs(t.y - (desk.y + 1)) + (t.x === desk.x ? 3 : 0);
  const best = (side: number, not?: Tile): Tile | undefined =>
    near.filter((t) => !not || Math.abs(t.x - not.x) + Math.abs(t.y - not.y) > 1).sort((a, b) => cost(a, side) - cost(b, side))[0];
  const left = best(-1);
  const right = left && best(1, left);
  return left && right ? [left, right] : null;
}

// ─── The basement ───────────────────────────────────────────────────────────
//
// Nobody is told they're moving there. With nothing to do for a couple of hours,
// somebody's desk is simply found to be downstairs, and it's back upstairs when
// there's work again. The pig is already there.

export const LIVES_DOWNSTAIRS: SpeciesId = 'pig';
export const IDLE_BEFORE_MOVING_MS = 2 * 60 * 60_000;

export class Idleness {
  private readonly since = new Map<string, number>();

  /** Take note of how somebody is. Returns how long they've had nothing to do. */
  see(agent: string, status: string, now: number): number {
    if (status !== 'idle' && status !== 'success') { this.since.delete(agent); return 0; }
    const from = this.since.get(agent);
    if (from === undefined) { this.since.set(agent, now); return 0; }
    return now - from;
  }

  keep(present: ReadonlySet<string>): void { for (const id of this.since.keys()) if (!present.has(id)) this.since.delete(id); }
}

/** Which way somebody's desk is due to move, if at all. */
export function moveDesk(species: SpeciesId, downstairs: boolean, status: string, idleMs: number): 'down' | 'up' | null {
  if (species === LIVES_DOWNSTAIRS) return null;
  if (!downstairs) return idleMs >= IDLE_BEFORE_MOVING_MS ? 'down' : null;
  // Overflow seating on a full floor counts as downstairs too, and working people get the first desk that's free.
  return ['working', 'thinking', 'waiting', 'compacting'].includes(status) ? 'up' : null;
}

// ─── Monday ─────────────────────────────────────────────────────────────────

const MONDAY = 1;
export interface Mission { enabled: boolean; weekly?: { days: number[] } }

export const mondayMatters = (missions: readonly Mission[], today: number): boolean =>
  today === MONDAY || missions.some((m) => m.enabled && m.weekly?.days.includes(MONDAY));
