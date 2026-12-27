/**
 * The worker (Temps) ledger's shape and its pure operations. main/workerHistory.ts
 * owns the file; this module owns what a row is, which rows survive a read,
 * and how an append caps the list, so test/worker-history.test.cjs can prove
 * those without electron. Same split as slackHistory.ts.
 *
 * ONE ROW PER TEARDOWN. Every worker death funnels through main's teardownPty
 * (done-release, token-cap reap, idle reap, manual stop, crash), so that is
 * the one place a row is written, and `result` says which of those it was.
 * The row is the only record a temp leaves once its floor card is archived
 * and its worktree is gone; before it existed the Temps tab could show what
 * was running and nothing about what had run.
 */
import type { Level } from './levels';

export type WorkerResult =
  | 'done'       // the worker signalled done (replied in-thread); the only `ok`
  | 'token-cap'  // reaped: cumulative tokens exceeded its cap
  | 'idle'       // reaped: no output for longer than the idle cap
  | 'stopped'    // a person pressed Stop
  | 'exited';    // the PTY ended on its own without signalling done (crash, quit)

export const WORKER_RESULTS: readonly WorkerResult[] = ['done', 'token-cap', 'idle', 'stopped', 'exited'];

/** What became of the isolated worktree, once the async check has run. Null
 *  until then, and null for a worker that never had one. */
export type WorktreeFate = 'removed' | 'preserved';

/** What a temp really ran on, read from the engine, not the request. */
export interface AttemptUsage {
  modelUsed?: string;
  effortUsed?: string;
  calls?: number;
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  usd?: number;
  /** With `usd`, or both absent: the price is unknown. */
  usdFrom?: 'engine' | 'list-price';
}

/** Where an attempt sits: its job's level, and its chain of retries. */
export interface AttemptPlace { level?: Level; why?: string; chain?: string; attempt?: number; stuck?: boolean }

/** The known cost of some attempts, and how many have no price. */
export function chainCost(rows: ReadonlyArray<Pick<AttemptUsage, 'usd'>>): { usd: number; unknown: number } {
  let usd = 0;
  let unknown = 0;
  for (const row of rows) {
    if (row.usd === undefined) unknown += 1;
    else usd += row.usd;
  }
  return { usd, unknown };
}

export interface WorkerHistoryEntry extends AttemptUsage, AttemptPlace {
  id: string;
  workerId: string;
  reqId: string;
  name: string;
  /** The objective, as dispatched, cut to JOB_MAX chars. Plain text; the Slack
   *  reply command and the autonomy preamble are added at dispatch, not here. */
  job: string;
  /** The full dispatched objective and completion report. Older ledgers only have `job`. */
  firstPrompt?: string;
  finalResponse?: string;
  model?: string;
  provider?: string;
  effort?: string;
  baseBranch: string;
  hasSlack: boolean;
  spawnedAt: number;
  endedAt: number;
  tokensUsed: number;
  /** The effective cap at teardown, or null when uncapped. */
  tokenCap: number | null;
  result: WorkerResult;
  ok: boolean;
  worktree: WorktreeFate | null;
}

/** Ledger cap, the same as trigger history (plan 4.8). */
export const WORKER_HISTORY_LIMIT = 500;
export const JOB_MAX = 400;

const ATTEMPT_KEYS = ['modelUsed', 'effortUsed', 'calls', 'tokens', 'usd', 'usdFrom', 'level', 'why', 'chain', 'attempt', 'stuck'] as const;
const LEVELS: readonly string[] = ['routine', 'normal', 'hard'];

const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isCount = (v: unknown): v is number => isAmount(v) && Number.isInteger(v);

/** The attempt fields of `from` that have the right type. The rest are left out. */
function attemptFields(from: object): AttemptUsage & AttemptPlace {
  const v = from as Record<string, unknown>;
  const out: AttemptUsage & AttemptPlace = {};
  if (typeof v.modelUsed === 'string') out.modelUsed = v.modelUsed;
  if (typeof v.effortUsed === 'string') out.effortUsed = v.effortUsed;
  if (isCount(v.calls)) out.calls = v.calls;
  const t = v.tokens as Record<string, unknown> | null | undefined;
  if (t && isCount(t.input) && isCount(t.output) && isCount(t.cacheRead) && isCount(t.cacheWrite)) {
    out.tokens = { input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite };
  }
  if (isAmount(v.usd) && (v.usdFrom === 'engine' || v.usdFrom === 'list-price')) {
    out.usd = v.usd;
    out.usdFrom = v.usdFrom;
  }
  if (typeof v.level === 'string' && LEVELS.includes(v.level)) out.level = v.level as Level;
  if (typeof v.why === 'string') out.why = cut(v.why);
  if (typeof v.chain === 'string') out.chain = v.chain;
  if (isCount(v.attempt)) out.attempt = v.attempt;
  if (typeof v.stuck === 'boolean') out.stuck = v.stuck;
  return out;
}

const cut = (text: string): string => (text.length > JOB_MAX ? text.slice(0, JOB_MAX - 1) + '…' : text);

export type WorkerHistoryInput = Omit<WorkerHistoryEntry, 'id' | 'endedAt' | 'ok' | 'worktree'> & {
  id?: string; endedAt?: number; worktree?: WorktreeFate | null;
};

export function isWorkerResult(v: unknown): v is WorkerResult {
  return typeof v === 'string' && (WORKER_RESULTS as readonly string[]).includes(v);
}

/** Structural guard for one persisted row. A malformed line in the file
 *  drops that line, never the ledger. */
export function isWorkerHistoryEntry(v: unknown): v is WorkerHistoryEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Partial<WorkerHistoryEntry>;
  return typeof e.id === 'string'
    && typeof e.workerId === 'string'
    && typeof e.reqId === 'string'
    && typeof e.name === 'string'
    && typeof e.job === 'string'
    && ['firstPrompt', 'finalResponse', 'model', 'provider', 'effort'].every((key) => {
      const value = (e as unknown as Record<string, unknown>)[key];
      return value === undefined || typeof value === 'string';
    })
    && typeof e.baseBranch === 'string'
    && typeof e.hasSlack === 'boolean'
    && typeof e.spawnedAt === 'number'
    && typeof e.endedAt === 'number'
    && typeof e.tokensUsed === 'number'
    && (e.tokenCap === null || typeof e.tokenCap === 'number')
    && isWorkerResult(e.result)
    && typeof e.ok === 'boolean'
    && (e.worktree === null || e.worktree === 'removed' || e.worktree === 'preserved');
}

/** The file is JSON Lines, newest first. A line that does not parse, or parses
 *  to something that is not a row, is skipped; the rest survive. */
export function parseWorkerHistory(text: string): WorkerHistoryEntry[] {
  const out: WorkerHistoryEntry[] = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let v: unknown;
    try { v = JSON.parse(s); } catch { continue; }
    if (!isWorkerHistoryEntry(v)) continue;
    const fields = attemptFields(v);
    for (const key of ATTEMPT_KEYS) delete v[key];
    out.push(Object.assign(v, fields));
  }
  return out;
}

export function serializeWorkerHistory(entries: WorkerHistoryEntry[]): string {
  return entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
}

/** The ledger with one row added at the front, built FIELD BY FIELD (never a
 *  spread of the caller's object), de-duplicated by id, capped. `ok` is
 *  derived, not supplied: only `done` is a success, and not when stuck. */
export function withWorkerHistoryEntry(current: WorkerHistoryEntry[], input: WorkerHistoryInput, id: string, now: number): { entry: WorkerHistoryEntry; next: WorkerHistoryEntry[] } {
  const entry: WorkerHistoryEntry = {
    id: input.id ?? id,
    workerId: input.workerId,
    reqId: input.reqId,
    name: input.name,
    job: cut(input.job),
    ...(typeof input.firstPrompt === 'string' ? { firstPrompt: input.firstPrompt } : {}),
    ...(typeof input.finalResponse === 'string' ? { finalResponse: input.finalResponse } : {}),
    ...(typeof input.model === 'string' ? { model: input.model } : {}),
    ...(typeof input.provider === 'string' ? { provider: input.provider } : {}),
    ...(typeof input.effort === 'string' ? { effort: input.effort } : {}),
    baseBranch: input.baseBranch,
    hasSlack: input.hasSlack,
    spawnedAt: input.spawnedAt,
    endedAt: input.endedAt ?? now,
    tokensUsed: Math.max(0, Math.round(input.tokensUsed)),
    tokenCap: input.tokenCap != null && input.tokenCap > 0 ? input.tokenCap : null,
    ...attemptFields(input),
    result: input.result,
    ok: input.result === 'done' && input.stuck !== true,
    worktree: input.worktree ?? null
  };
  const next = [entry, ...current.filter((e) => e.id !== entry.id)].slice(0, WORKER_HISTORY_LIMIT);
  return { entry, next };
}

/** The one thing that may change after the fact: what became of the worktree,
 *  which is only known once the async unintegrated-work check has run. The
 *  newest row for that worker is the one it belongs to. */
export function withWorktreeFate(current: WorkerHistoryEntry[], workerId: string, fate: WorktreeFate): WorkerHistoryEntry[] {
  const idx = current.findIndex((e) => e.workerId === workerId);
  if (idx < 0) return current;
  const next = current.slice();
  next[idx] = { ...next[idx], worktree: fate };
  return next;
}
