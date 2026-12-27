/**
 * What a temp really ran on, for its history row (docs/designs/cost-and-context.md,
 * sections 5.2 and 6), and how long to keep it after `done` so the last figures
 * arrive: Claude Code sends logs every 2 s and metrics every 5, and a Codex
 * session file is written as the turn goes.
 *
 * No electron import, so tests can load it.
 */
import type { AttemptUsage } from '../shared/workerHistory';
import { readCodexAttempt, type CodexAttemptFile } from './codexUsage';
import { knownPrice, normalizeModel } from './pricing';
import { summarizeCalls, type AgentCalls } from './telemetry';
import type { AgentUsageSample } from './usage';

/** The longest a finished temp is kept for its figures. */
export const DONE_WAIT_MS = 10_000;
/** How long a killed temp's engine has to send its last figures: under one
 *  tick. Claude Code 2.1.358 sends them within 0.3 s of the SIGHUP. */
export const LAST_FIGURES_MS = 1_200;
/** A check this close to the limit is the last one: the caller looks every 1.5 s. */
const CHECK_EVERY_MS = 1_500;
/** How long after a Codex turn ends its last rows are certainly in the file. */
const CODEX_WRITE_MS = 2_000;

const TURN_END: ReadonlySet<string> = new Set(['Stop', 'StopFailure']);
const TURN_GOES_ON: ReadonlySet<string> = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse']);

export interface AttemptTrackerDeps {
  /** A Codex agent's own CODEX_HOME, else null. */
  codexHomeFor(agentId: string): string | null;
  /** The usage seam: live telemetry, an engine's file, or the transcript estimate. */
  sample(agentId: string): AgentUsageSample | null;
  /** Telemetry's model calls, and whether newer figures have arrived. */
  calls(agentId: string): AgentCalls | null;
  figuresSince(agentId: string, since: number): boolean;
  now?: () => number;
}

interface Watched {
  /** When the engine's turn ended; absent while one goes on. */
  stoppedAt?: number;
  /** Codex session files by path, what each has said, and when the last read began. */
  files: Map<string, CodexAttemptFile | undefined>;
  readAt: number;
  reading: Promise<void>;
  busy: boolean;
}

export class AttemptTracker {
  private readonly agents = new Map<string, Watched>();

  constructor(private readonly deps: AttemptTrackerDeps) {}

  noteHook(agentId: string, event: string): void {
    if (TURN_END.has(event)) this.watched(agentId).stoppedAt = this.now();
    else if (TURN_GOES_ON.has(event)) delete this.watched(agentId).stoppedAt;
  }

  /** A Codex hook named the session file: count what is new in it. */
  noteTranscript(agentId: string, path: string): Promise<void> {
    if (!/[\\/]rollout-[^\\/]*\.jsonl$/i.test(path) || !this.deps.codexHomeFor(agentId)) return Promise.resolve();
    const agent = this.watched(agentId);
    if (!agent.files.has(path)) agent.files.set(path, undefined);
    return this.read(agentId, agent);
  }

  /** Resolves when the reads asked for so far have ended. */
  settled(agentId: string): Promise<void> {
    return this.agents.get(agentId)?.reading ?? Promise.resolve();
  }

  /** May a temp that sent `done` at `doneAt` be stopped now? */
  releaseDue(agentId: string, provider: string | undefined, doneAt: number): boolean {
    if (provider !== 'claude' && provider !== 'codex') return true;
    const now = this.now();
    // One tick to be late by, and one for a killed temp's last figures.
    if (now - doneAt > DONE_WAIT_MS - 2 * CHECK_EVERY_MS) return true;
    const agent = this.agents.get(agentId);
    if (this.complete(agentId, provider)) return true;
    const stoppedAt = agent?.stoppedAt;
    if (provider === 'codex' && agent && stoppedAt !== undefined && now >= stoppedAt + CODEX_WRITE_MS && !agent.busy) void this.read(agentId, agent);
    return false;
  }

  /** May a temp that was killed at `killedAt` be torn down, which reads its
   *  figures and forgets it? One that was still working sends the rest as it
   *  exits (Claude Code), or has them in its session file (Codex). */
  lastFiguresIn(agentId: string, provider: string | undefined, killedAt: number): boolean {
    if (provider !== 'claude' && provider !== 'codex') return true;
    if (this.complete(agentId, provider)) return true;
    if (provider === 'claude') return this.now() - killedAt >= LAST_FIGURES_MS;
    const agent = this.agents.get(agentId);
    // A read that fails still moves `readAt`, so this ends.
    if (!agent?.files.size || agent.readAt >= killedAt) return true;
    if (!agent.busy) void this.read(agentId, agent);
    return false;
  }

  /** The turn has ended and figures from after it are in: nothing more is to come. */
  private complete(agentId: string, provider: string): boolean {
    const agent = this.agents.get(agentId);
    const stoppedAt = agent?.stoppedAt;
    if (!agent || stoppedAt === undefined) return false;
    return provider === 'claude' ? this.deps.figuresSince(agentId, stoppedAt) : agent.readAt >= stoppedAt + CODEX_WRITE_MS;
  }

  /** The figures there are now. Empty when they cannot be read: the row is still written. */
  usage(agentId: string): AttemptUsage {
    try {
      return this.figures(agentId);
    } catch (e) {
      console.error('[attempt] usage not read:', e instanceof Error ? e.message : e);
      return {};
    }
  }

  private figures(agentId: string): AttemptUsage {
    const sample = this.deps.sample(agentId);
    const files = [...this.agents.get(agentId)?.files.values() ?? []].filter((f): f is CodexAttemptFile => !!f);
    const codex = files.length > 0;
    const calls = codex ? summarizeCalls(files.map((f) => f.tally)) : this.deps.calls(agentId);
    const last = files[files.length - 1];
    const model = normalizeModel(calls?.model || last?.model || sample?.model);
    const effort = calls?.effort || last?.effort;

    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    if (codex) {
      for (const f of files) {
        if (!f.tokens) continue;
        for (const key of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[key] += f.tokens[key];
      }
    } else if (sample) {
      Object.assign(tokens, { input: sample.input, output: sample.output, cacheRead: sample.cacheRead, cacheWrite: sample.cacheCreation });
    }
    const used = Object.values(tokens).some((n) => n > 0);

    const out: AttemptUsage = {};
    if (model) out.modelUsed = model;
    if (effort) out.effortUsed = effort;
    if (codex) out.calls = calls?.calls ?? 0;
    else if (calls) out.calls = calls.calls;
    if (!used) return out;
    out.tokens = tokens;
    // An empty session id marks the transcript estimate, which is not the engine's own figure.
    if (codex) {
      // Each call was priced as it was read, so a long prompt paid its own rate.
      if (files.every((f) => !f.unpriced)) {
        out.usd = files.reduce((sum, f) => sum + f.usd, 0);
        out.usdFrom = 'list-price';
      }
      return out;
    }
    if (sample?.sessionId && !sample.usdUnknown && sample.usd > 0) {
      out.usd = sample.usd;
      out.usdFrom = 'engine';
      return out;
    }
    // Totals are priced only when exactly one model is known to have used them.
    const price = (calls ? calls.models === 1 : sample?.oneModel) ? knownPrice(model) : null;
    if (price) {
      out.usd = (tokens.input * price.inputPerM + tokens.output * price.outputPerM
        + tokens.cacheRead * price.cacheReadPerM + tokens.cacheWrite * price.cacheWritePerM) / 1_000_000;
      out.usdFrom = 'list-price';
    }
    return out;
  }

  forget(agentId: string): void {
    this.agents.delete(agentId);
  }

  /** One read at a time for an agent, each going on from the last. */
  private read(agentId: string, agent: Watched): Promise<void> {
    agent.busy = true;
    let started = 0;
    const next: Promise<void> = agent.reading.then(async () => {
      started = this.now();
      const home = this.deps.codexHomeFor(agentId) ?? undefined;
      for (const [path, prior] of agent.files) {
        const state = await readCodexAttempt(path, home, prior);
        if (state) agent.files.set(path, state);
      }
    }).catch((e) => {
      console.error('[attempt] session read failed:', e instanceof Error ? e.message : e);
    }).finally(() => {
      agent.readAt = started;
      if (agent.reading === next) agent.busy = false;
    });
    agent.reading = next;
    return next;
  }

  private watched(agentId: string): Watched {
    let agent = this.agents.get(agentId);
    if (!agent) {
      agent = { files: new Map(), readAt: -1, reading: Promise.resolve(), busy: false };
      this.agents.set(agentId, agent);
    }
    return agent;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}
