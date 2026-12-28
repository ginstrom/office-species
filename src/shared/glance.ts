/** The office in one line, for the tray icon while the window is hidden. No imports but types, so a test can run it. */
import type { Job } from './jobs';

export interface Glance {
  working: number;
  /** People stopped at a prompt or a question, until somebody answers. */
  needYou: number;
  /** Jobs not delivered yet. */
  jobs: number;
}

export const AT_WORK = new Set(['working', 'thinking', 'compacting']);
export const STOPPED = new Set(['waiting', 'blocked', 'looping']);

export function glance(agents: ReadonlyArray<{ id: string; status: string }>, jobs: readonly Job[]): Glance {
  const open = jobs.filter((j) => j.state === 'open');
  // A question on the board can outlast the turn that asked it, so its owner may look idle.
  const need = new Set(agents.filter((a) => STOPPED.has(a.status)).map((a) => a.id));
  // So does one the bear stopped on.
  for (const job of open) if (job.asks) need.add(job.asks.by);
  for (const job of open) for (const p of job.pieces) if (p.question && p.state === 'blocked') need.add(p.owner ?? p.id);
  return { working: agents.filter((a) => AT_WORK.has(a.status) && !need.has(a.id)).length, needYou: need.size, jobs: open.length };
}
