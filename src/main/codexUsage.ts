/**
 * Codex token usage for the cost ledger and the breaker (#629).
 *
 * A Codex agent pushes no OTel and has no Claude transcript, so telemetry read
 * it as zero tokens. Codex already writes cumulative totals into its rollout
 * JSONL as `event_msg` / `token_count` rows, and every Codex hook payload names
 * that file as `transcript_path`. This reads the newest totals from the tail.
 *
 * Read on hook events only (debounced by CodexUsageScheduler), never polled; async; at most
 * the final 1 MiB; and confined with realpath to the agent's OWN
 * `<CODEX_HOME>/sessions`, so a crafted transcript_path cannot make main read
 * any other file. hive.ts links that sessions dir under ~/.codex/sessions;
 * realpath resolves both sides, so the check holds through the link.
 */
import type { Stats } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { READ_FLAGS, guardHolds } from '../core/guardedFile';
import { basename, extname, isAbsolute, join, relative } from 'node:path';
import { parseCodexRateLimitsTail } from '../shared/usageLimits';
import { countCall, type CallTally } from './telemetry';
import { knownCallCost } from './pricing';

export interface CodexUsageTail {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  ts: number;
}

const MAX_TAIL_BYTES = 1024 * 1024;
const READ_BLOCK_BYTES = 64 * 1024;

function tokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && Number.isInteger(value) && value >= 0;
}

/** The totals a parsed row holds, when it is a valid token_count event. */
function tokenCountRow(row: unknown): CodexUsageTail | null {
  if (!row || typeof row !== 'object') return null;
  const event = row as { timestamp?: unknown; type?: unknown; payload?: unknown };
  if (event.type !== 'event_msg' || !event.payload || typeof event.payload !== 'object') return null;
  const payload = event.payload as { type?: unknown; info?: unknown };
  if (payload.type !== 'token_count' || !payload.info || typeof payload.info !== 'object') return null;
  const usage = (payload.info as { total_token_usage?: unknown }).total_token_usage;
  if (!usage || typeof usage !== 'object') return null;
  const totals = usage as Record<string, unknown>;
  const inputTokens = totals.input_tokens;
  const cachedTokens = totals.cached_input_tokens;
  const outputTokens = totals.output_tokens;
  const cacheWriteTokens = totals.cache_write_input_tokens ?? 0;
  const ts = typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : NaN;
  if (!tokenCount(inputTokens) || !tokenCount(cachedTokens) || !tokenCount(outputTokens)
    || !tokenCount(cacheWriteTokens) || cachedTokens + cacheWriteTokens > inputTokens || !Number.isFinite(ts)) return null;
  // OpenAI's input_tokens holds both the cache reads and the cache writes
  // (developers.openai.com/api/docs/guides/prompt-caching, checked 26 Dec 2026).
  return {
    input: inputTokens - cachedTokens - cacheWriteTokens,
    output: outputTokens,
    cacheRead: cachedTokens,
    cacheCreation: cacheWriteTokens,
    ts
  };
}

/** Parse the newest valid cumulative token_count event in a JSONL tail. */
export function parseCodexUsageTail(text: string): CodexUsageTail | null {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let row: unknown;
    try { row = JSON.parse(lines[i]); } catch { continue; }
    const found = tokenCountRow(row);
    if (found) return found;
  }
  return null;
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Read at most the final 1 MiB after resolving all symlinks/junctions. */
export function readCodexUsage(path: string, agentCodexHome?: string): Promise<CodexUsageTail | null> {
  return readCodexTail(path, agentCodexHome, parseCodexUsageTail);
}

/** The newest rate limits in the same file, read the same guarded way (usage limits, DATA.md). */
export function readCodexRateLimits(path: string, agentCodexHome?: string): Promise<CodexRateLimitsTail | null> {
  return readCodexTail(path, agentCodexHome, parseCodexRateLimitsTail);
}

/** Open a session file for reading, only when it is a regular .jsonl file inside the agent's own sessions. */
async function openOwnRollout(path: string, agentCodexHome: string | undefined): Promise<{ file: FileHandle; opened: Stats } | null> {
  const resolvedPath = await realpath(path);
  if (extname(resolvedPath).toLowerCase() !== '.jsonl') return null;

  if (!agentCodexHome) return null;
  const resolvedRoot = await realpath(join(agentCodexHome, 'sessions'));
  if (!isWithin(resolvedRoot, resolvedPath)) return null;

  // Never a plain open: a named pipe swapped in for the file would hold it for good.
  const file = await open(resolvedPath, READ_FLAGS);
  try {
    const opened = await file.stat();
    // A regular file only, asked of the opened handle (src/core/guardedFile.ts).
    if (guardHolds(path, opened)) return { file, opened };
  } catch (e) {
    await file.close();
    throw e;
  }
  await file.close();
  return null;
}

/** What one session file has said about a temp so far, and how far it was read. */
export interface CodexAttemptFile {
  /** Bytes read, up to the last whole line. */
  offset: number;
  ino: number;
  /** The newest totals, and their input + output: a row that raises it is a call. */
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
  total: number;
  tally: CallTally;
  /** The list price of the calls so far, each priced by itself. */
  usd: number;
  /** Set when a call could not be priced: `usd` then leaves it out. */
  unpriced: boolean;
  /** From the newest turn_context. */
  model: string;
  effort: string;
}

/** A line longer than this is skipped. It holds neither of the rows wanted. */
const MAX_LINE_BYTES = 8 * 1024 * 1024;

function noteAttemptLine(state: CodexAttemptFile, line: string): void {
  if (!line.includes('token_count') && !line.includes('turn_context')) return;
  let row: unknown;
  try { row = JSON.parse(line); } catch { return; }
  if (!row || typeof row !== 'object') return;
  const event = row as { type?: unknown; payload?: { model?: unknown; effort?: unknown } };
  if (event.type === 'turn_context') {
    if (typeof event.payload?.model === 'string') state.model = event.payload.model;
    state.effort = typeof event.payload?.effort === 'string' ? event.payload.effort : '';
    return;
  }
  const found = tokenCountRow(row);
  if (!found) return;
  state.tokens = { input: found.input, output: found.output, cacheRead: found.cacheRead, cacheWrite: found.cacheCreation };
  const total = found.input + found.cacheRead + found.cacheCreation + found.output;
  if (total > state.total) {
    countCall(state.tally, state.model, state.effort);
    const cost = callCost(state.model, row, total - state.total);
    if (cost === null) state.unpriced = true;
    else state.usd += cost;
  }
  state.total = total;
}

/** What the call behind a token_count row cost, from its `last_token_usage`. Null when
 *  the model has no price, or those figures don't account for all the total rose by. */
function callCost(model: string, row: unknown, rose: number): number | null {
  const { payload } = row as { payload: { info: { last_token_usage?: unknown } } };
  const last = tokenCountRow({ ...(row as object), payload: { ...payload, info: { total_token_usage: payload.info.last_token_usage } } });
  if (!last || last.input + last.cacheRead + last.cacheCreation + last.output !== rose) return null;
  return knownCallCost(model, {
    inputTokens: last.input, outputTokens: last.output, cacheReadTokens: last.cacheRead, cacheWriteTokens: last.cacheCreation
  });
}

/** Read on from `prior` (or from the start) with the same guards as the tail
 *  reads. `prior` is left as it was. Null when the file may not be read. */
export async function readCodexAttempt(path: string, agentCodexHome: string | undefined, prior?: CodexAttemptFile): Promise<CodexAttemptFile | null> {
  try {
    const own = await openOwnRollout(path, agentCodexHome);
    if (!own) return null;
    const { file, opened } = own;
    try {
      const goOn = prior && prior.ino === opened.ino && prior.offset <= opened.size ? prior : undefined;
      const state: CodexAttemptFile = goOn
        ? { ...goOn, tally: new Map([...goOn.tally].map(([m, v]) => [m, { calls: v.calls, efforts: new Map(v.efforts) }])) }
        : { offset: 0, ino: opened.ino, tokens: null, total: 0, tally: new Map(), usd: 0, unpriced: false, model: '', effort: '' };
      let position = state.offset;
      let carry: Buffer[] = [];
      let carried = 0;
      const block = Buffer.allocUnsafe(READ_BLOCK_BYTES);
      while (position < opened.size) {
        const { bytesRead } = await file.read(block, 0, Math.min(block.length, opened.size - position), position);
        if (!bytesRead) break;
        let start = 0;
        for (let end = block.indexOf(10); end !== -1 && end < bytesRead; end = block.indexOf(10, start)) {
          if (carried <= MAX_LINE_BYTES) noteAttemptLine(state, Buffer.concat([...carry, block.subarray(start, end)]).toString('utf8'));
          carry = [];
          carried = 0;
          start = end + 1;
          state.offset = position + start;
        }
        if (start < bytesRead) {
          carried += bytesRead - start;
          if (carried <= MAX_LINE_BYTES) carry.push(Buffer.from(block.subarray(start, bytesRead)));
          else carry = [];
        }
        position += bytesRead;
      }
      return state;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/** The newest row `parse` finds in the final 1 MiB, confined to the agent's own sessions. */
async function readCodexTail<T>(path: string, agentCodexHome: string | undefined, parse: (text: string) => T | null): Promise<T | null> {
  try {
    const own = await openOwnRollout(path, agentCodexHome);
    if (!own) return null;
    const { file, opened } = own;
    try {
      const size = opened.size;
      const firstByte = Math.max(0, size - MAX_TAIL_BYTES);
      let position = size;
      let tail = Buffer.alloc(0);
      while (position > firstByte) {
        const length = Math.min(READ_BLOCK_BYTES, position - firstByte);
        position -= length;
        const block = Buffer.allocUnsafe(length);
        const { bytesRead } = await file.read(block, 0, length, position);
        if (!bytesRead) break;
        tail = Buffer.concat([block.subarray(0, bytesRead), tail]);
        const text = tail.toString('utf8');
        const firstNewline = text.indexOf('\n');
        const completeTail = position === 0 ? text : firstNewline === -1 ? '' : text.slice(firstNewline + 1);
        const found = parse(completeTail);
        if (found) return found;
      }
      return null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/** The newest rate limits a session file holds (shared/usageLimits.ts). */
export type CodexRateLimitsTail = NonNullable<ReturnType<typeof parseCodexRateLimitsTail>>;

/** One Codex usage snapshot, in the shape telemetry.ingestAgentUsage takes. */
export interface CodexUsageSample extends CodexUsageTail {
  agentId: string;
  sessionId: string;
  model: string;
  usd: number;
  /** Set: an engine's totals carry no price, so the cost is unknown, not $0. */
  usdUnknown: true;
}

export interface CodexUsageSchedulerDeps {
  /** The agent's own CODEX_HOME when it is a Codex agent, else null. Asked when
   *  the timer fires, so a Claude agent's hooks never cost a registry read. */
  codexHomeFor(agentId: string): string | null;
  /** Where a fresh snapshot goes (telemetry.ingestAgentUsage in main). */
  ingest(sample: CodexUsageSample): void;
  /** The rollout reader; tests hand in a controllable one. */
  read?: (path: string, agentCodexHome?: string) => Promise<CodexUsageTail | null>;
  /** Debounce per agent. */
  delayMs?: number;
  /** Where the file's newest rate limits go (main/usageLimits.ts). Left out, the file is read once, for tokens only. */
  limits?(agentId: string, tail: CodexRateLimitsTail): void;
  /** The rate limits reader; tests hand in their own. */
  readLimits?: (path: string, agentCodexHome?: string) => Promise<CodexRateLimitsTail | null>;
}

/** Schedules the Codex usage reads for main: debounced per agent, async, never
 *  polled, and dropped when the agent is forgotten while a read is in flight.
 *  forget() bumps a per agent epoch; the timer captures the epoch before it
 *  awaits the read and drops the result when it changed. Without it a read
 *  that finished after teardown would hand the respawned run the dead run's
 *  totals, the #571 bug through another door. No electron import. */
export class CodexUsageScheduler {
  private readonly pending = new Map<string, { timer: ReturnType<typeof setTimeout>; revision: number }>();
  private readonly epochs = new Map<string, number>();

  constructor(private readonly deps: CodexUsageSchedulerDeps) {}

  schedule(agentId: string, transcriptPath: string, sessionId: string, model: string): void {
    if (!agentId || basename(agentId) !== agentId || agentId === '.' || agentId === '..') return;
    // Codex names its rollouts rollout-<time>-<uuid>.jsonl. A string check, so a
    // Claude agent's hooks never cost a registry read here.
    if (!/^rollout-.*\.jsonl$/i.test(basename(transcriptPath))) return;
    const previous = this.pending.get(agentId);
    if (previous) clearTimeout(previous.timer);
    const revision = (previous?.revision ?? 0) + 1;
    const timer = setTimeout(() => {
      void (async () => {
        if (this.pending.get(agentId)?.revision !== revision) return;
        this.pending.delete(agentId);
        const epoch = this.epochOf(agentId);
        const home = this.deps.codexHomeFor(agentId);
        if (!home) return;
        const usage = await (this.deps.read ?? readCodexUsage)(transcriptPath, home);
        // Forgotten while the read was in flight: this is the dead run's total.
        if (this.epochOf(agentId) !== epoch) return;
        if (usage) this.deps.ingest({ agentId, sessionId, model, usd: 0, usdUnknown: true, ...usage });
        if (!this.deps.limits) return;
        const limits = await (this.deps.readLimits ?? readCodexRateLimits)(transcriptPath, home);
        if (limits && this.epochOf(agentId) === epoch) this.deps.limits(agentId, limits);
      })().catch(() => { /* usage telemetry must never affect hook handling */ });
    }, this.deps.delayMs ?? 2_000);
    this.pending.set(agentId, { timer, revision });
  }

  /** The agent's PTY is torn down: cancel a pending read and invalidate one in flight. */
  forget(agentId: string): void {
    const pending = this.pending.get(agentId);
    if (pending) clearTimeout(pending.timer);
    this.pending.delete(agentId);
    this.epochs.set(agentId, this.epochOf(agentId) + 1);
  }

  private epochOf(agentId: string): number {
    return this.epochs.get(agentId) ?? 0;
  }
}
