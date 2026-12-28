/**
 * Which changes to a job the office acts out, and who does the acting. Only
 * recorded work gets here: a quiet terminal or a failed try has no event to show.
 */
import type { Job, JobEvent, JobState, JobPiece } from './jobs';

export type ActKind = 'handout' | 'pickup' | 'finish' | 'deliver';

export interface JobAct {
  seq: number;
  kind: ActKind;
  agent: string;
  /** What the work is called. */
  title: string;
}

/** The act for one event, or null. `boss` is the bear's agent ID. */
export function actFor(event: JobEvent, job: Job | undefined, boss: string | undefined): JobAct | null {
  if (!job) return null;
  const piece = job.pieces.find((p) => p.id === event.piece);
  const act = (kind: ActKind, agent: string | undefined, title: string): JobAct | null =>
    (agent ? { seq: event.seq, kind, agent, title: title || job.id } : null);
  switch (event.kind) {
    case 'assigned': {
      // Once a job, when the bear hands out the first of it.
      const first = job.events.find((e) => e.kind === 'assigned');
      if (first?.seq !== event.seq || event.agent === boss || (event.from && event.from !== boss)) return null;
      return act('handout', boss, job.title);
    }
    case 'taken': return act('pickup', event.agent, piece?.title ?? job.title);
    case 'finished': return act('finish', event.agent, piece?.title ?? job.title);
    case 'delivered':
      // Asked directly, a worker has already had its moment for finishing.
      if (job.by) return job.events.some((e) => e.kind === 'finished' && e.agent === job.by) ? null : act('finish', job.by, job.title);
      return act('deliver', event.agent ?? boss, job.title);
    default: return null;
  }
}

/** Where a job stands, for one label. */
export type JobStage = Exclude<JobState, 'open'> | 'asked' | 'waiting' | 'working' | 'blocked' | 'question' | 'finishing'
  /** The bear stopped and it waits for the person. */
  | 'reply';

export function stageOf(job: Job): JobStage {
  if (job.state !== 'open') return job.state;
  const live = job.pieces.filter((p) => p.state !== 'dropped');
  const some = (test: (p: JobPiece) => boolean | undefined): boolean => live.some((p) => test(p));
  if (some((p) => p.state === 'blocked' && p.question)) return 'question';
  if (job.asks) return 'reply';
  if (some((p) => p.state === 'blocked' || p.state === 'returned')) return 'blocked';
  if (some((p) => p.state === 'working')) return 'working';
  if (!live.length) return job.by ? 'waiting' : 'asked';
  return live.every((p) => p.state === 'finished') ? 'finishing' : 'waiting';
}
