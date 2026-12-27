/** What the pages show, worked out from the snapshot. No React, so tests run it in Node. */
import type { PieceState } from '../shared/jobs';
import type { Need } from '../shared/attention';
import type { PhoneAgent, PhoneJob, PhoneQuestion, PhoneSnapshot } from '../shared/phone/protocol';
import type { Opened, PhoneView } from './connection';
import { hrefOf } from './routes';
import type { PhonePlatform } from './platform/types';

const HAS_WORK = new Set<PieceState>(['assigned', 'working', 'blocked']);
/** Finished jobs listed before "show all". */
const RECENT = 10;

const newestFirst = (at: (j: PhoneJob) => string) => (a: PhoneJob, b: PhoneJob): number => at(b).localeCompare(at(a));

export interface HomeLists { waiting: Need[]; cutOff: PhoneJob[]; active: PhoneJob[]; recent: PhoneJob[]; earlier: PhoneJob[] }

export function homeLists({ needs, jobs }: Pick<PhoneSnapshot, 'needs' | 'jobs'>): HomeLists {
  const open = jobs.filter((j) => j.state === 'open').sort(newestFirst((j) => j.openedAt));
  const closed = jobs.filter((j) => j.state !== 'open').sort(newestFirst((j) => j.closedAt ?? j.openedAt));
  const recent = closed.filter((j) => j.state === 'delivered' || j.state === 'failed').slice(0, RECENT);
  return {
    waiting: [...needs].sort((a, b) => a.since - b.since),
    cutOff: open.filter((j) => j.stopped),
    active: open.filter((j) => !j.stopped),
    recent,
    earlier: closed.filter((j) => !recent.includes(j))
  };
}

/** The IDs of whoever has work on a job. */
export function atWork(job: PhoneJob): string[] {
  const owners = job.pieces.filter((p) => HAS_WORK.has(p.state)).flatMap((p) => (p.owner ? [p.owner] : []));
  return [...new Set(owners.length || !job.by ? owners : [job.by])];
}

/** A temp who has left is still known by the job's own list. */
export function nameOf(agents: readonly PhoneAgent[], id: string | undefined, job?: PhoneJob): string {
  if (!id) return '';
  return agents.find((a) => a.id === id)?.name ?? job?.names?.[id] ?? id;
}

export function questionOf(questions: readonly PhoneQuestion[], need: Need): PhoneQuestion | undefined {
  const wanted = need.question;
  if (!wanted) return undefined;
  const found = questions.filter((q) => q.taskId === wanted.taskId && JSON.stringify(q.ref) === JSON.stringify(wanted.ref));
  // Somebody else may have asked for the agent whose work waits, so one match alone is taken as it is.
  return found.find((q) => q.agent === need.agent) ?? (found.length === 1 ? found[0] : undefined);
}

/** May a code be used here? One used where the app can't stay would be wasted. */
export const mayPair = ({ state }: ReturnType<PhonePlatform['install']>): boolean => state === 'ready' || state === 'optional';

/** What the app's icon should count, or null to leave it as it is. */
export function badgeFor({ ready, device, link, snapshot }: PhoneView): number | null {
  if (ready && device === null) return 0;
  return link === 'connected' ? snapshot?.people ?? 0 : null;
}

/**
 * Where a tapped alert leads: what still needs you, or else the job, which says
 * how it went. A thing with neither leads to the page that says it's gone.
 * Nothing named (several things at once) leads home.
 */
export function openTarget({ need, job }: Opened, { needs, jobs }: Pick<PhoneSnapshot, 'needs' | 'jobs'>): string {
  const waiting = needs.find((n) => n.id === need);
  if (waiting?.approval) return hrefOf('approval', waiting.approval);
  if (waiting) return waiting.kind === 'question' ? hrefOf('question', waiting.id) : waiting.agent ? hrefOf('agent', waiting.agent) : '#/';
  if (job && (jobs.some((j) => j.id === job) || !need)) return hrefOf('job', job);
  return need ? hrefOf('question', need) : '#/';
}
