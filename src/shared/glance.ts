/** The office in one line, for the tray icon while the window is hidden. No imports but types, so a test can run it. */
import type { Job } from './jobs';

export interface Glance {
  working: number;
  /** People stopped at a prompt or a question, until somebody answers. */
  needYou: number;
  /** Jobs not delivered yet. */
  jobs: number;
}

const AT_WORK = new Set(['working', 'thinking', 'compacting']);
const STOPPED = new Set(['waiting', 'blocked', 'looping']);

export function glance(agents: ReadonlyArray<{ id: string; status: string }>, jobs: readonly Job[]): Glance {
  const open = jobs.filter((j) => j.state === 'open');
  // A question on the board can outlast the turn that asked it, so its owner may look idle.
  const need = new Set(agents.filter((a) => STOPPED.has(a.status)).map((a) => a.id));
  for (const job of open) for (const p of job.pieces) if (p.question && p.state === 'blocked') need.add(p.owner ?? p.id);
  return { working: agents.filter((a) => AT_WORK.has(a.status) && !need.has(a.id)).length, needYou: need.size, jobs: open.length };
}

/** What another process sent, made safe to show. */
export function readGlance(v: unknown): Glance {
  const g = (v ?? {}) as Record<string, unknown>;
  const n = (x: unknown): number => (typeof x === 'number' && Number.isInteger(x) && x > 0 ? Math.min(x, 999) : 0);
  return { working: n(g.working), needYou: n(g.needYou), jobs: n(g.jobs) };
}
