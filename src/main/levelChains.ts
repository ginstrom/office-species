/**
 * Starts a stuck temp's job again one level up, once per level
 * (docs/designs/cost-and-context.md, 4.4 and 5.2). The attempts are saved in
 * userData/levels.json by LevelGate, before each thing they lead to, so a
 * restart goes on from there. No Electron.
 *
 * The router and the worker tick can each see a temp's `done` first. Whichever
 * does decides in `done`, and the other reads what was saved.
 */
import { ATTEMPTS_MAX, BECAUSE_MAX, SUMMARY_MAX, agentText, attemptId, chainReport, cleanRuns, lastAttempt, levelsUsed, reports, tokensUsed, unfinished, type ChainAttempt, type LevelChain } from '../shared/levelChain';
import { LEVELS, nextAttempt, normalizeLevels, type Level } from '../shared/levels';
import { TEMP_ID_PREFIX } from '../shared/tempAgent';
import type { AttemptPlace, AttemptUsage, WorkerResult } from '../shared/workerHistory';
import type { HiveMessage } from './hive';
import type { LevelGate, TempLevel } from './levelGate';

export interface SignaledDone { body: string; at: number; stuck?: boolean; runs?: number[] }

export interface LevelChainsDeps {
  gate: Pick<LevelGate, 'chains' | 'saveChains' | 'stateOf'>;
  root: () => string | null;
  /** The saved `levels` setting. */
  levels: () => unknown;
  /** Tokens a live temp has used so far. */
  tokens: (workerId: string) => number;
  /** The branch a temp left, looked for again after a restart. */
  findBranch: (at: NonNullable<ChainAttempt['worktree']>) => Promise<{ branch?: string; folder?: string }>;
  /** The report to whoever asked. The same id is the same message. */
  tell: (chain: LevelChain, message: { id: string; act: 'inform' | 'note'; subject: string; body: string }) => void;
  /** The job has ended. Closes its Slack or webhook card, unless a temp's own end did. */
  closeCard: (chain: LevelChain, outcome: { ok: true; body: string } | { ok: false; reason: string }) => void;
  now?: () => number;
}

/** An attempt to start, from the app's own copy of the request. */
export interface Climb { reqId: string; from: string; request: Record<string, unknown>; chain: LevelChain }

const STOPPED = 'the human stopped it';

/** A larger request isn't kept, so its temp can't climb. */
const REQUEST_MAX = 256 * 1024;

const logged = (what: string, e: unknown): void => console.error(`[levels] ${what}:`, e instanceof Error ? e.message : e);

export class LevelChains {
  /** Temps whose worktree is being looked at in this run of the app. */
  private readonly settling = new Set<string>();
  /** Temps whose `done` couldn't be saved. They don't climb. */
  private readonly given = new Set<string>();

  constructor(private readonly deps: LevelChainsDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private all(): LevelChain[] {
    const root = this.deps.root();
    try { return this.deps.gate.chains().filter((c) => c.root === root); } catch (e) { logged('the attempts could not be read', e); return []; }
  }

  private get(id: string): LevelChain | undefined { return this.all().find((c) => c.id === id); }

  /** The open chain whose latest attempt is this temp. */
  private openOf(workerId: string): LevelChain | undefined {
    return this.all().find((c) => c.state !== 'ended' && `${TEMP_ID_PREFIX}${lastAttempt(c).id}` === workerId);
  }

  /** Change a chain on disk, or throw and leave it. */
  private change(chain: LevelChain, edit: (c: LevelChain) => void): LevelChain {
    this.deps.gate.saveChains((all) => {
      const c = all.find((x) => x.root === chain.root && x.id === chain.id);
      if (c) { edit(c); c.at = this.now(); }
    });
    return this.get(chain.id) ?? chain;
  }

  private drop(chain: LevelChain): void {
    this.deps.gate.saveChains((all) => {
      const at = all.findIndex((c) => c.root === chain.root && c.id === chain.id);
      if (at >= 0) all.splice(at, 1);
    });
  }

  private nextLevel(chain: LevelChain): Level | null {
    if (chain.attempts.length >= ATTEMPTS_MAX) return null;
    return nextAttempt({ engine: chain.engine, used: levelsUsed(chain), config: normalizeLevels(this.deps.levels()), normalModel: chain.normalModel });
  }

  /** Go up a level, or say why not. */
  private climb(c: LevelChain, used = tokensUsed(c)): void {
    const level = this.nextLevel(c);
    if (!level) c.reason = 'there is no higher level to try';
    else if (c.tokenCap !== undefined && used >= c.tokenCap) c.reason = `its token cap of ${c.tokenCap.toLocaleString('en-US')} is spent`;
    else {
      c.state = 'climbing';
      c.next = { id: attemptId(c.id, c.attempts.length + 1), level };
      delete c.reason;
    }
  }

  // ── A temp's life ──

  /** Saved right before the engine starts, so that a crash can't start it
   *  twice. Says whether this temp can climb. A first one that can't be saved
   *  starts all the same and doesn't climb. A later one then throws. */
  starting(o: { climb?: Climb; reqId: string; from: string; request: object; engine?: string; record: TempLevel; launch: { model?: string; effort?: string }; tokenCap?: number; normalModel?: string; asked: boolean }): boolean {
    const root = this.deps.root();
    const { record, engine, climb } = o;
    if (!root || (engine !== 'claude' && engine !== 'codex') || !climbs(record)) return false;
    const request = o.request as Record<string, unknown>;
    const asked = request.level === 'routine' || request.level === 'hard' ? request.level : 'normal';
    // `normal` with no saved row is given its model later, by the start itself.
    const model = o.launch.model ?? (record.level === 'normal' ? o.normalModel : undefined);
    const attempt: ChainAttempt = {
      id: o.reqId, level: climb?.chain.next?.level ?? asked, startedAt: this.now(),
      ...(record.level ? { ran: record.level } : {}), ...(o.asked ? { asked: true } : {}),
      ...(model ? { model } : {}), ...(o.launch.effort ? { effort: o.launch.effort } : {})
    };
    if (climb) {
      const after = this.change(climb.chain, (c) => { c.attempts.push(attempt); c.state = 'running'; delete c.next; });
      return this.nextLevel(after) !== null;
    }
    try {
      if (JSON.stringify(request).length > REQUEST_MAX) return false;
      const chain: LevelChain = {
        id: o.reqId, root, from: o.from, engine, request: structuredClone(request), state: 'running', attempts: [attempt], at: this.now(),
        ...(o.tokenCap ? { tokenCap: o.tokenCap } : {}), ...(o.normalModel ? { normalModel: o.normalModel } : {})
      };
      this.deps.gate.saveChains((all) => {
        const old = all.findIndex((c) => c.root === root && c.id === chain.id);
        if (old >= 0) all.splice(old, 1);
        all.push(chain);
      });
      return this.nextLevel(chain) !== null;
    } catch (e) {
      logged('a temp starts without a way up, because its attempt could not be saved', e);
      return false;
    }
  }

  /** Its engine runs. A `done` from before `at` is an older temp's, for the
   *  router as for the tick. */
  started(workerId: string, at: number, worktree?: ChainAttempt['worktree']): void {
    const chain = this.openOf(workerId);
    if (!chain) return;
    this.keep(chain, (c) => { Object.assign(lastAttempt(c), { startedAt: at }, worktree ? { worktree } : {}); }, 'the start of a temp could not be saved');
  }

  /** Like `change`, for what mustn't be forgotten when it can't be saved: it
   *  then holds in this run, and is saved with the next change. */
  private keep(chain: LevelChain, edit: (c: LevelChain) => void, what: string): void {
    try { this.change(chain, edit); } catch (e) {
      const mine = this.get(chain.id);
      if (mine) edit(mine);
      logged(what, e);
    }
  }

  /** A stuck temp whose job has gone on to a later attempt. With `at`, only
   *  for what it sent before that attempt started: a temp a person restored
   *  later speaks for itself. */
  private wentOn(workerId: string, at?: number): boolean {
    return this.all().some((c) => c.attempts.some((a, i) => {
      const next = c.attempts[i + 1];
      return !!next && a.stuck === true && `${TEMP_ID_PREFIX}${a.id}` === workerId && (at === undefined || at < next.startedAt);
    }));
  }

  /** Where this temp is in its chain, for the history. */
  place(workerId: string): Pick<AttemptPlace, 'chain' | 'attempt'> {
    for (const c of this.all()) {
      const at = c.attempts.findIndex((a) => `${TEMP_ID_PREFIX}${a.id}` === workerId);
      if (at >= 0) return { chain: c.id, attempt: at + 1 };
    }
    return {};
  }

  /** The temp that a Slack card is named after: the first of its chain. */
  first(workerId: string): string {
    const { chain } = this.place(workerId);
    return chain ? `${TEMP_ID_PREFIX}${chain}` : workerId;
  }

  /** A temp sent its `done`. True when the app starts the job again. */
  done(workerId: string, done: Omit<SignaledDone, 'at'> & { at?: number }): boolean {
    if (this.wentOn(workerId, done.at)) return true;
    const chain = this.openOf(workerId);
    if (!chain || this.given.has(workerId)) return false;
    if (lastAttempt(chain).result) return this.isClimbing(chain);
    try {
      const tokens = this.deps.tokens(workerId);
      const used = tokensUsed(chain) + tokens;
      return this.isClimbing(this.change(chain, (c) => {
        const last = lastAttempt(c);
        last.result = 'done';
        last.summary = agentText(done.body, SUMMARY_MAX);
        // Teardown has the last figure. This one is for a restart before it.
        if (tokens > 0) last.tokens = tokens;
        const runs = cleanRuns(done.runs);
        if (runs.length) last.runs = runs;
        if (done.stuck !== true) return;
        last.stuck = true;
        if (c.stopped) c.reason = STOPPED;
        else this.climb(c, used);
      }));
    } catch (e) {
      logged('a done could not be saved, so its job goes no further', e);
      this.given.add(workerId);
      return false;
    }
  }

  private isClimbing(chain: LevelChain): boolean {
    return (chain.state === 'climbing' || chain.state === 'asking') && lastAttempt(chain).stuck === true;
  }

  /** Is this temp's job being started again? */
  climbing(workerId: string, at?: number): boolean {
    if (this.wentOn(workerId, at)) return true;
    const chain = this.openOf(workerId);
    return !!chain && this.isClimbing(chain);
  }

  /** For the router: the subject that a `done` gets as a note while its job is
   *  started again, or undefined when it's an ordinary one. */
  noteFor(msg: Pick<HiveMessage, 'from' | 'act' | 'subject' | 'body' | 'stuck' | 'runs' | 'created_at'>): string | undefined {
    if (msg.act !== 'done') return undefined;
    const chain = this.openOf(msg.from);
    // The tick's own test (workerSignaledDone).
    if (chain && !(Date.parse(msg.created_at) > lastAttempt(chain).startedAt)) return undefined;
    if (!this.done(msg.from, { body: msg.body.trim() ? msg.body : msg.subject, stuck: msg.stuck, runs: msg.runs, at: Date.parse(msg.created_at) })) return undefined;
    const level = this.openOf(msg.from)?.next?.level;
    return `[stuck: the app tries again${level ? ` at ${level}` : ''}, so start no other temp for it] ${msg.subject}`;
  }

  /** A person pressed Stop, so its job isn't started again. */
  stop(workerId: string): void {
    const chain = this.openOf(workerId);
    if (!chain) return;
    this.keep(chain, (c) => {
      c.stopped = true;
      if (c.state === 'climbing') { c.state = 'running'; delete c.next; c.reason = STOPPED; }
    }, 'a stop could not be saved');
  }

  /** Its terminal is gone. `folder`: it has a worktree, and `settled` follows. */
  tornDown(workerId: string, o: { result: WorkerResult; tokens: number; usage: AttemptUsage; folder: boolean }): void {
    const chain = this.openOf(workerId);
    if (!chain) return;
    if (o.folder) this.settling.add(workerId);
    try {
      this.change(chain, (c) => {
        const last = lastAttempt(c);
        last.result ??= o.result;
        last.tokens = Math.max(o.tokens, last.tokens ?? 0);
        if (o.usage.usd !== undefined) last.usd = o.usage.usd;
        if (o.usage.modelUsed) last.model = o.usage.modelUsed;
        if (o.usage.effortUsed) last.effort = o.usage.effortUsed;
        if (!o.folder) last.settled = true;
      });
    } catch (e) { logged('the end of a temp could not be saved', e); }
  }

  /** Are the reports about this temp's branch part of its chain's? */
  folds(workerId: string): boolean {
    const chain = this.openOf(workerId);
    return !!chain && reports(chain);
  }

  /** What became of its worktree. */
  settled(workerId: string, left: { branch?: string; folder?: string } = {}): void {
    this.settling.delete(workerId);
    const chain = this.openOf(workerId);
    if (!chain) return;
    try {
      this.change(chain, (c) => { Object.assign(lastAttempt(c), { settled: true }, left.branch ? { branch: left.branch } : {}, left.folder ? { folder: left.folder } : {}); });
    } catch (e) { logged('a temp\'s branch could not be saved', e); }
  }

  // ── The tick ──

  /** Look after every open chain, and return the attempts to start now.
   *  `agents` is the registry: a temp is in it once its engine was started. */
  async due(o: { live: (workerId: string) => boolean; agents: Record<string, unknown>; signaled: (workerId: string, since: number) => SignaledDone | null }): Promise<Climb[]> {
    // An empty list is one that couldn't be read.
    if (Object.keys(o.agents).length === 0) return [];
    const climbsNow: Climb[] = [];
    for (const { id } of this.all().filter((c) => c.state !== 'ended')) {
      try {
        const climb = await this.look(id, o);
        if (climb) climbsNow.push(climb);
      } catch (e) { logged(`the attempts at ${id} could not be looked after`, e); }
    }
    return climbsNow;
  }

  private async look(id: string, o: Parameters<LevelChains['due']>[0]): Promise<Climb | null> {
    let chain = this.get(id);
    if (!chain) return null;
    const last = lastAttempt(chain);
    const workerId = `${TEMP_ID_PREFIX}${last.id}`;
    if (o.live(workerId) || this.settling.has(workerId)) return null;
    if (!last.result) {
      // The app stopped while it ran.
      const done = o.signaled(workerId, last.startedAt);
      if (done) this.done(workerId, done);
      else if (!Object.hasOwn(o.agents, workerId)) { this.neverStarted(chain); return null; }
      else this.change(chain, (c) => { lastAttempt(c).result = 'exited'; });
      chain = this.get(id) ?? chain;
    }
    if (!lastAttempt(chain).settled) {
      const left = last.worktree ? await this.deps.findBranch(last.worktree).catch((e) => { logged('a branch could not be looked for', e); return {}; }) : {};
      this.settled(workerId, left);
      chain = this.get(id) ?? chain;
    }
    if (chain.state === 'running') { this.end(chain); return null; }
    const next = chain.next;
    if (!next) return null;
    const asked = this.deps.gate.stateOf(next.id);
    if (asked && asked !== 'done') { if (chain.state !== 'asking') this.change(chain, (c) => { c.state = 'asking'; }); return null; }
    if (chain.state === 'asking') { this.end(chain, 'its question was closed'); return null; }
    if (chain.tokenCap !== undefined && tokensUsed(chain) >= chain.tokenCap) {
      this.end(chain, `its token cap of ${chain.tokenCap.toLocaleString('en-US')} is spent`);
      return null;
    }
    if (chain.tokenCap !== undefined && chain.attempts.some((a) => a.tokens === undefined)) {
      this.end(chain, `how much of its token cap of ${chain.tokenCap.toLocaleString('en-US')} is used isn't known after a restart`);
      return null;
    }
    return this.climbOf(chain);
  }

  /** The app stopped between saving an attempt and starting it. */
  private neverStarted(chain: LevelChain): void {
    if (chain.attempts.length === 1) {
      // Its request is still in the queue, or answered in the gate, and starts it afresh.
      this.drop(chain);
      return;
    }
    this.change(chain, (c) => {
      const a = c.attempts.pop() as ChainAttempt;
      c.next = { id: a.id, level: a.level };
      c.state = a.asked ? 'asking' : 'climbing';
    });
  }

  private climbOf(chain: LevelChain): Climb | null {
    const next = chain.next;
    if (!next) return null;
    const { retryOf: _r, because: _b, ...request } = chain.request;
    const because = lastAttempt(chain).because;
    return {
      reqId: next.id, from: chain.from, chain,
      request: {
        ...request, id: next.id, level: next.level, why: because ?? 'The attempt before it reported that it was stuck',
        ...(chain.tokenCap !== undefined ? { tokenCap: chain.tokenCap - tokensUsed(chain) } : {})
      }
    };
  }

  /** The attempt a person was asked about, when this is one. */
  asked(reqId: string): Climb | undefined {
    const chain = this.all().find((c) => c.state !== 'ended' && c.next?.id === reqId);
    return (chain && this.climbOf(chain)) ?? undefined;
  }

  /** Is this id kept for an attempt that's on its way? */
  reserves(reqId: string): boolean {
    return this.all().some((c) => c.state !== 'ended' && c.next?.id === reqId);
  }

  /** An attempt can't start. A first one is taken out: its request is reported as any other. */
  failed(reqId: string, reason: string): void {
    const chain = this.all().find((c) => c.state !== 'ended' && (c.next?.id === reqId || lastAttempt(c).id === reqId));
    if (!chain) return;
    if (chain.attempts.length === 1 && !chain.next) {
      try { this.drop(chain); } catch (e) { logged('a failed start could not be taken out', e); }
      return;
    }
    this.end(chain, reason);
  }

  /** Nothing more is started. The asker is told first, under one id, so a
   *  crash in between writes the same message again and not another. */
  private end(chain: LevelChain, reason?: string): void {
    const ended: LevelChain = { ...chain, state: 'ended', ...(reason ? { reason } : {}) };
    if (reports(ended)) {
      const last = lastAttempt(ended);
      const quiet = !ended.reason && last.result === 'done' && !last.stuck && !ended.attempts.some((a) => a.branch || a.folder);
      this.deps.tell(ended, { id: `attempts-${ended.at}-${ended.id}`.slice(0, 120), act: quiet ? 'note' : 'inform', ...chainReport(ended) });
    }
    if (reports(ended) || reason) {
      const why = unfinished(ended);
      try { this.deps.closeCard(ended, why === null ? { ok: true, body: lastAttempt(ended).summary ?? '' } : { ok: false, reason: why }); } catch (e) { logged('a card could not be closed', e); }
    }
    // Looked at again, it would be told on every tick.
    this.keep(chain, (c) => { c.state = 'ended'; if (reason) c.reason = reason; }, 'the end of a job could not be saved');
  }

  // ── The asker sends it up ──

  /** `{"retryOf", "because"}`: the answer was wrong. `wait` is for one whose
   *  last temp is still being put away. */
  retry(o: { retryOf: unknown; because: unknown; from: string }): { ok: true } | { ok: false; wait: true } | { ok: false; wait?: false; reason: string } {
    const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
    const of = typeof o.retryOf === 'string' ? o.retryOf.trim().replace(new RegExp(`^${TEMP_ID_PREFIX}`), '') : '';
    if (!of) return no('"retryOf" must be the id of the request to send up');
    const because = agentText(o.because, BECAUSE_MAX);
    if (!because) return no('"because" is missing: say in one sentence what is wrong with the answer');
    const chain = this.get(of) ?? this.all().find((c) => c.attempts.some((a) => a.id === of));
    const other = 'Send a new request under a new id';
    if (!chain) return no(`the app has no job "${of}" that can go up a level. A temp whose model was pinned or named in its request can't. ${other}`);
    if (chain.from !== o.from) return no('only the agent that asked for a job can send it up');
    const last = lastAttempt(chain);
    if (of !== chain.id && of !== last.id) return no(`"${of}" is not the latest attempt, which is "${last.id}"`);
    if (chain.stopped) return no(`${STOPPED}. ${other}`);
    if (chain.state === 'climbing' || chain.state === 'asking') return no(`the app is already trying it again, at ${chain.next?.level}`);
    if (chain.state === 'running') return last.result === 'done' ? { ok: false, wait: true } : no(`its latest attempt, worker-${last.id}, is still running`);
    if (last.result !== 'done') return no(`its latest attempt didn't end in done. ${other}`);
    if (chain.next && this.deps.gate.stateOf(chain.next.id) === 'done') return no(`the human was asked about its next attempt, and it wasn't started. ${other}`);
    const tried: LevelChain = structuredClone(chain);
    this.climb(tried);
    if (tried.state !== 'climbing') return no(`${tried.reason}. ${other}`);
    try {
      this.change(chain, (c) => { this.climb(c); lastAttempt(c).because = because; });
    } catch (e) { return no(`it could not be saved (${e instanceof Error ? e.message : String(e)})`); }
    return { ok: true };
  }
}

/** Only a level's own choice climbs: not a pinned model, nor one the request names. */
function climbs(record: TempLevel): boolean {
  return record.levelReason === 'level' || record.levelReason === 'default';
}

/** Why this start wouldn't be the next attempt, or null. The settings may now
 *  give temps another engine or pin a model, and a level whose model is gone
 *  falls back to one that may have been had. */
export function misfit(climb: Climb, levelled: { record: TempLevel; base?: { engine?: string } }): string | null {
  const { record } = levelled;
  if (!climbs(record) || levelled.base?.engine !== climb.chain.engine) return 'the engine or the model for temps was changed in the settings';
  const rank = (l?: Level): number => (l ? LEVELS.indexOf(l) : -1);
  if (levelsUsed(climb.chain).every((l) => rank(record.level) > rank(l))) return null;
  return `the model for ${climb.chain.next?.level} isn't available, and ${record.level} has been tried`;
}
