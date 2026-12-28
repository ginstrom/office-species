/**
 * A job's attempts, one level after another (docs/designs/cost-and-context.md,
 * 4.4 and 5.2): what is saved about them, and what the next temp and the asker
 * read. Pure. main/levelChains.ts decides, and main/levelGate.ts keeps the file.
 */
import { modelLabel } from './engine';
import type { Level, LevelEngine } from './levels';
import { costText, quoted } from './levelQuestion';
import { redactSecrets } from './redactSecrets';
import { WORKER_RESULTS, type WorkerResult } from './workerHistory';

export const SUMMARY_MAX = 2_000;
export const BECAUSE_MAX = 400;
export const RUNS_MAX = 20;
export const ATTEMPTS_MAX = 3;
const ENDED_KEPT = 200;
const ENDED_FOR_MS = 14 * 24 * 60 * 60_000;

export interface ChainAttempt {
  /** Its request id. The temp is `worker-<id>`. */
  id: string;
  /** The level asked for. */
  level: Level;
  /** The level it ran at, when that level's model was gone. */
  ran?: Level;
  /** What was passed, then what the engine says it used. */
  model?: string;
  effort?: string;
  startedAt: number;
  /** A person was asked before it started. */
  asked?: boolean;
  /** Its worktree, to find its branch again after a restart. */
  worktree?: { repo: string; folder: string; base: string };
  result?: WorkerResult;
  stuck?: boolean;
  /** The asker's words, when it sent the job up itself. */
  because?: string;
  summary?: string;
  runs?: number[];
  /** Absent when the app stopped before it could tell. */
  tokens?: number;
  usd?: number;
  /** It is torn down, and what it left is known. */
  settled?: boolean;
  branch?: string;
  /** Its folder, when that had to be kept. */
  folder?: string;
}

export type ChainState = 'running' | 'climbing' | 'asking' | 'ended';

export interface LevelChain {
  /** The id of the first request. */
  id: string;
  root: string;
  from: string;
  engine: LevelEngine;
  /** The app's own copy. The file is where agents can write. */
  request: Record<string, unknown>;
  tokenCap?: number;
  /** Claude's model for `normal` when the job started. */
  normalModel?: string;
  state: ChainState;
  attempts: ChainAttempt[];
  /** The attempt being prepared. Kept once the chain has ended without it. */
  next?: { id: string; level: Level };
  /** A person pressed Stop on one of its temps. Nothing more is started, not by its asker either. */
  stopped?: boolean;
  /** Why there is no other attempt. */
  reason?: string;
  /** When it last changed. */
  at: number;
}

const LEVELS: readonly unknown[] = ['routine', 'normal', 'hard'];
const STATES: readonly unknown[] = ['running', 'climbing', 'asking', 'ended'];
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._-]+$/.test(v);
const isAmount = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const optional = (v: unknown, type: string): boolean => v === undefined || typeof v === type;

function isAttempt(v: unknown): v is ChainAttempt {
  return isRecord(v) && isId(v.id) && LEVELS.includes(v.level) && (v.ran === undefined || LEVELS.includes(v.ran)) && isAmount(v.startedAt)
    && ['model', 'effort', 'because', 'summary', 'branch', 'folder'].every((k) => optional(v[k], 'string'))
    && ['asked', 'stuck', 'settled'].every((k) => optional(v[k], 'boolean'))
    && ['tokens', 'usd'].every((k) => v[k] === undefined || isAmount(v[k]))
    && (v.result === undefined || (WORKER_RESULTS as readonly unknown[]).includes(v.result))
    && (v.runs === undefined || Array.isArray(v.runs))
    && (v.worktree === undefined || (isRecord(v.worktree) && ['repo', 'folder', 'base'].every((k) => typeof (v.worktree as Record<string, unknown>)[k] === 'string')));
}

export function isChain(v: unknown): v is LevelChain {
  return isRecord(v) && isId(v.id) && typeof v.root === 'string' && isId(v.from) && (v.engine === 'claude' || v.engine === 'codex')
    && isRecord(v.request) && STATES.includes(v.state) && isAmount(v.at)
    && (v.tokenCap === undefined || isAmount(v.tokenCap)) && optional(v.normalModel, 'string') && optional(v.reason, 'string') && optional(v.stopped, 'boolean')
    && Array.isArray(v.attempts) && v.attempts.length > 0 && v.attempts.length <= ATTEMPTS_MAX && v.attempts.every(isAttempt)
    && (v.next === undefined ? v.state === 'running' || v.state === 'ended' : isRecord(v.next) && isId(v.next.id) && LEVELS.includes(v.next.level));
}

/** Without the ended ones that are 14 days old, or beyond the newest 200. */
export function keptChains(chains: readonly LevelChain[], now: number): LevelChain[] {
  const ended = chains.filter((c) => c.state === 'ended' && now - c.at < ENDED_FOR_MS).sort((a, b) => b.at - a.at);
  const kept = new Set(ended.slice(0, ENDED_KEPT));
  return chains.filter((c) => c.state !== 'ended' || kept.has(c));
}

/** `<id>`, `<id>-a2`, `<id>-a3`. */
export const attemptId = (chain: string, attempt: number): string => (attempt === 1 ? chain : `${chain}-a${attempt}`);

export const lastAttempt = (chain: LevelChain): ChainAttempt => chain.attempts[chain.attempts.length - 1];

/** The levels it has had, for `nextAttempt`. One whose model was gone ran at another, which has been had too. */
export const levelsUsed = (chain: LevelChain): Level[] =>
  chain.attempts.flatMap((a) => (a.ran && a.ran !== a.level ? [a.level, a.ran] : [a.level]));

export const tokensUsed = (chain: LevelChain): number => chain.attempts.reduce((sum, a) => sum + (a.tokens ?? 0), 0);

/** Does the asker get a report at its end? A single attempt that wasn't stuck ends as every temp does. */
export const reports = (chain: LevelChain): boolean => chain.attempts.length > 1 || chain.next !== undefined || lastAttempt(chain).stuck === true;

// ─── Text and numbers from an agent ──────────────────────────────────────────

/** An agent's text: no secrets, no control characters, cut. */
export function agentText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const text = redactSecrets(v).replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The run numbers in a message: positive whole numbers, each once, 20 at most. */
export function cleanRuns(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const runs = new Set<number>();
  for (const n of v) {
    if (runs.size >= RUNS_MAX) break;
    if (Number.isSafeInteger(n) && n > 0) runs.add(n as number);
  }
  return [...runs];
}

/** Behind `> ` from its second line on, so that no line of it can pass for one of the app's. */
const inOwnWords = (text: string): string => text.split('\n').join('\n> ');

const ranOn = (engine: LevelEngine, a: ChainAttempt): string =>
  `${a.level}, ${(a.model && modelLabel(engine, a.model)) || "the engine's own model"}, ${a.effort ? `effort ${a.effort}` : 'its default effort'}`;

const branchOf = (a: ChainAttempt): string => [a.branch, a.folder ? `its folder is still there: ${a.folder}` : ''].filter(Boolean).join(', ');

/** What the next temp is told about the ones before it. */
export function earlierAttempts(chain: LevelChain): string {
  return chain.attempts.map((a) => [
    `[EARLIER ATTEMPT] ${ranOn(chain.engine, a)}. ${a.because ? `${chain.from} sent the job up a level, because: ${quoted(a.because, BECAUSE_MAX)}` : 'It reported it was stuck.'}`,
    ...(a.summary ? [`What it tried: ${inOwnWords(a.summary)}`] : []),
    ...(branchOf(a) ? [`Its branch: ${branchOf(a)}`] : []),
    ...(a.runs?.length ? [`Runs: ${a.runs.join(', ')}. Read them with \`md-run show\`. Don't rerun the suite just to see the failure.`] : [])
  ].join('\n')).join('\n\n');
}

/** Told only to a temp that can climb. */
export const STUCK_RULE = '[IF YOU GET STUCK] Stop if the same check still fails after two real attempts, or if you can\'t explain the failure. '
  + 'Then send your done message with "stuck": true, what you tried as the body, and the numbers of your `md-run` runs as "runs": [12, 14]. '
  + 'The app starts the job again one level up with what you learned, so leave the job\'s card open and don\'t post an answer for the person.';

const ENDS: Record<WorkerResult, string> = {
  done: 'finished', 'token-cap': 'stopped at its token cap', idle: 'stopped after it went quiet',
  stopped: 'stopped by the human', exited: 'ended by itself before it reported done'
};
const endOf = (a: ChainAttempt): string => (a.stuck ? 'stuck' : a.result ? ENDS[a.result] : 'ended');

/** How the job ended without being finished, or null when its last attempt finished it. */
export function unfinished(chain: LevelChain): string | null {
  const last = lastAttempt(chain);
  if (chain.reason) return chain.reason;
  return last.result === 'done' && !last.stuck ? null : `the last one ${last.stuck ? 'got stuck' : endOf(last)}`;
}

/** The asker's report on a job that had more than one attempt, or got stuck. */
export function chainReport(chain: LevelChain): { subject: string; body: string } {
  const last = lastAttempt(chain);
  const why = unfinished(chain);
  const finished = why === null;
  const count = chain.attempts.length;
  const branches = chain.attempts.some((a) => branchOf(a));
  return {
    subject: `[temp ${finished ? 'attempts' : 'not finished'}] ${chain.id}: ${count === 1 ? 'one attempt' : `${count} attempts`}`,
    body: [
      `Job: ${quoted(typeof chain.request.objective === 'string' ? chain.request.objective : '', 400)}`,
      finished ? 'The last attempt finished it.' : `It isn't finished, and the app starts no other temp for it: ${why}.`,
      '',
      ...chain.attempts.map((a, i) => [
        `${i + 1}. worker-${a.id}: ${ranOn(chain.engine, a)}. Result: ${endOf(a)}.`,
        ...(a.because ? [`   Sent up because: ${quoted(a.because, BECAUSE_MAX)}`] : []),
        ...(branchOf(a) ? [`   Branch: ${branchOf(a)}`] : []),
        ...(a.runs?.length ? [`   Runs: ${a.runs.join(', ')} (\`md-run show <n>\`)`] : [])
      ].join('\n')),
      '',
      ...(last.summary ? [`The last one's own words: ${inOwnWords(last.summary)}`] : []),
      `Cost: ${costText(chain.attempts)} (estimated at list price)`,
      ...(branches ? ['Merge what you need from a branch, and delete the ones you don\'t.'] : [])
    ].join('\n')
  };
}
