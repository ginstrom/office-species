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

export interface JobHeld {
  kind: 'approval' | 'terminal';
  agent: string;
  /** What was sent about the job hasn't reached them. */
  notTaken?: boolean;
  /** And can't: the office isn't open on the computer. */
  closed?: boolean;
  /** The held request, to be answered from a phone. */
  approval?: string;
  /** This job is what they're stopped on. false: they wait, and nothing says it's about this one. */
  sure: boolean;
  /** The bear is on another job, so this one comes after it. */
  queued: boolean;
}

/** At it now, as far as the job says: asked of them, or a piece they've started. */
const onIt = (job: PhoneJob, agent: string): boolean => job.state === 'open' && !job.stopped
  && (job.by === agent || job.pieces.some((p) => p.owner === agent && (p.state === 'working' || p.state === 'blocked')));

/**
 * What an open job waits for when whoever holds it is stopped at a question of its own: a request held for a
 * phone, or a prompt at the computer. A card's question is said by the job's stage already, a dropped request
 * has no prompt left, and an agent the guardrails stopped isn't asking.
 */
export function jobHeld(job: PhoneJob, { needs, agents, jobs }: Pick<PhoneSnapshot, 'needs' | 'agents' | 'jobs'>): JobHeld | null {
  if (job.state !== 'open' || job.stopped || job.stage === 'question' || job.stage === 'reply') return null;
  const bear = agents.find((a) => a.bear)?.id;
  // One asked of an agent directly is theirs; otherwise whoever has a piece, or else the bear.
  const working = job.by ? [job.by] : job.stage === 'asked' || job.stage === 'finishing' ? [] : atWork(job);
  const hands = [...(working.length ? working : bear ? [bear] : []), ...(job.turn && bear ? [bear] : [])];
  const theirs = needs.filter((n) => n.agent !== undefined && (hands.includes(n.agent) || ((n.why === 'not-taken' || n.why === 'office-closed') && n.job === job.id)));
  const need = theirs.find((n) => n.kind === 'approval' && n.approval) ?? theirs.find((n) => n.kind === 'terminal' && n.why !== 'dropped');
  if (!need) return null;
  const agent = need.agent!;
  // Only the bear says which job its turn is about. Anybody else is placed by having just the one.
  const sure = agent === bear ? !!job.turn : onIt(job, agent) && jobs.filter((j) => onIt(j, agent)).length === 1;
  return {
    kind: need.approval ? 'approval' : 'terminal', ...(need.why === 'not-taken' ? { notTaken: true } : {}), ...(need.why === 'office-closed' ? { closed: true } : {}), agent, ...(need.approval ? { approval: need.approval } : {}), sure,
    queued: job.stage === 'asked' && !job.by && agent === bear && !job.turn && jobs.some((j) => j.turn && j.state === 'open')
  };
}

export function questionOf(questions: readonly PhoneQuestion[], need: Need): PhoneQuestion | undefined {
  const wanted = need.question;
  if (!wanted) return undefined;
  const found = questions.filter((q) => q.taskId === wanted.taskId && JSON.stringify(q.ref) === JSON.stringify(wanted.ref));
  // Somebody else may have asked for the agent whose work waits, so one match alone is taken as it is.
  return found.find((q) => q.agent === need.agent) ?? (found.length === 1 ? found[0] : undefined);
}

/** May a code be used here? Any supported phone browser (including iOS Safari before Add to Home Screen) can pair. */
export const mayPair = ({ state }: ReturnType<PhonePlatform['install']>): boolean => state !== 'unsupported';

/** What the app's icon should count, or null to leave it as it is. */
export function badgeFor({ ready, device, link, snapshot }: PhoneView): number | null {
  if (ready && device === null) return 0;
  return link === 'connected' ? snapshot?.people ?? 0 : null;
}

/**
 * Where a tapped alert leads: what still needs you, or else the job, which says
 * how it went, or that the office was too large to show it. A thing with neither
 * leads to the page that says it's gone.
 * Nothing named (several things at once) leads home.
 */
export function openTarget({ need, job }: Opened, { needs, jobs, office }: Pick<PhoneSnapshot, 'needs' | 'jobs' | 'office'>): string {
  const waiting = needs.find((n) => n.id === need);
  if (waiting?.approval) return hrefOf('approval', waiting.approval);
  if (waiting?.reply && waiting.job) return hrefOf('job', waiting.job);
  if (waiting) return waiting.kind === 'question' ? hrefOf('question', waiting.id) : waiting.agent ? hrefOf('agent', waiting.agent) : '#/';
  if (job && (jobs.some((j) => j.id === job) || !need || office.left)) return hrefOf('job', job);
  return need ? hrefOf('question', need) : '#/';
}
