/**
 * Which model and effort a temp starts on, from its spawn request
 * (docs/designs/cost-and-context.md, sections 4.2, 4.3 and 5.2): reads the pin
 * and the command line, asks the engine's lists, applies shared/levels.ts and
 * builds the launch. The request is a file an agent wrote. No Electron.
 *
 * LevelGate below holds the requests that wait for a person's answer, and
 * holds a start back while a limit is spent.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inferAgentProvider } from '../shared/agentProvider';
import { askLabels } from '../shared/askOptions';
import { joinLaunchLine, tokenizeCommand } from '../shared/commandLine';
import { askClosed, isDoneCard, type HumanQARef } from '../shared/humanAsk';
import { isChain, keptChains, type LevelChain } from '../shared/levelChain';
import { engineWords } from '../shared/engineWords';
import { RUN_LINE_MAX, askChoices, levelQuestion, pickText, quoted, showsWhole, type AskChoice, type LevelPick, type LevelQuestionInput } from '../shared/levelQuestion';
import {
  normalizeLevels, notListed, readModelLine, resolveLevel, withChoice,
  type CatalogAnswer, type Level, type LevelEngine, type LevelNote, type LevelReason, type LevelsConfig, type ResolveInput
} from '../shared/levels';
import { TEMP_ID_PREFIX } from '../shared/tempAgent';
import { resolveTask } from '../shared/ticketKeys';
import { officeOverText, periodEnd, type OfficeOver } from '../shared/tokenLimits';
import { fullWindow, limitWindowName, type UsageLimitsSnapshot } from '../shared/usageLimits';
import type { HiveManager, HiveTask, HumanQA, HumanQAChange } from './hive';
import { isPlainFile, isPlainFolder, isPlainFolderOrAbsent } from './requestFiles';
import { baseCommand, buildWorkerLaunch, floorModel, type SavedCard, type WorkerLaunch } from './workerLaunch';

/** How long a start waits for the engine's lists before it uses the app's own. */
export const CATALOG_WAIT_MS = 2_000;
const TEXT_LIMIT = 200;
const LEVELS: readonly Level[] = ['routine', 'normal', 'hard'];

export interface LevelCatalog {
  read(engine: LevelEngine): Promise<CatalogAnswer>;
  effortFlag(engine: LevelEngine): Promise<boolean | undefined>;
  appList(engine: LevelEngine): Promise<CatalogAnswer>;
}

export interface TempLevelInput {
  /** The spawn request, as read from its file. */
  request: { level?: unknown; why?: unknown; effort?: unknown; model?: unknown; command?: unknown; provider?: unknown };
  /** The request with its clone source's line in it (`cloneAsOwn`), to keep while a question waits. */
  asOwn?: TempLevelInput['request'];
  /** What the launch is built from (workerLaunch.ts `cloneEngine`). */
  engine: { command?: unknown; provider?: unknown; model?: unknown };
  /** The request's whole line, when it has flags that need a person's yes (tempRequest.ts). */
  flags?: string;
  /** The saved card of the agent being cloned, or null. */
  cloneCard: SavedCard | null;
  /** The agent's name, when the request is a clone on its own card's line and
   *  no person has confirmed that line. The question then says how to. */
  confirm?: string;
  config: { levels?: unknown; defaultCommand?: string; defaultModel?: string; subAgentDefaultModel?: string; autoMode?: boolean };
  /** The role's model for this temp (config.ts `modelForRole`). */
  forRole: () => string | undefined;
  catalog: LevelCatalog;
  waitMs?: number;
  /** What a person approved for this request. It is used as it is, whatever
   *  the level table says now, while the engine still offers the model. */
  approved?: PendingAsk;
  /** Earlier attempts at the job, for their number and cost in the question. */
  earlier?: LevelQuestionInput['earlier'];
}

/** What to ask a person before this request may start. */
export interface AskDraft {
  engine: LevelEngine;
  use: LevelPick;
  /** The second choice: the highest allowed level, and the request without its own model and effort.
   *  A job that goes up a level has none: it had that one already. */
  instead?: { level: Level; pick: LevelPick; request: Record<string, unknown> };
  opaque?: string;
  /** The request's line, which a yes is kept for, and the line that would run, which is shown. */
  flags?: string;
  runs?: string;
  earlier?: LevelQuestionInput['earlier'];
  /** `LevelQuestionInput.confirm` */
  confirm?: string;
}

/** What the temp's card and history row say about its level. */
export interface TempLevel { level?: Level; why?: string; levelReason: LevelReason; levelNotes: LevelNote[] }

/** What the next attempt's level is worked out from (levelChains.ts). */
interface LevelBase { engine?: LevelEngine; normalModel?: string }

export type TempLevelResult =
  | { ok: false; reason: string }
  /** `launch` is what the first choice would start. */
  | { ok: true; ask: AskDraft; launch: WorkerLaunch; record: TempLevel; base?: LevelBase }
  | { ok: true; ask?: undefined; launch: WorkerLaunch; engineModel?: true; record: TempLevel; base?: LevelBase };

/** The model a temp with no level gets today. Only Claude is given one. */
export function tempNormalModel(
  engine: string,
  config: { defaultModel?: string; subAgentDefaultModel?: string },
  forRole: () => string | undefined
): string | undefined {
  if (engine !== 'claude') return undefined;
  return text(config.subAgentDefaultModel) || floorModel({}, config.defaultModel, forRole) || undefined;
}

/** Text from a request, as one short line. */
function oneLine(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  return v.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').trim().slice(0, TEXT_LIMIT) || undefined;
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const readLine = (command: string | undefined, engine: LevelEngine): ResolveInput['line'] => {
  const [bin, ...flags] = tokenizeCommand(command ?? '');
  return readModelLine(flags, engine, bin);
};

/** The model that is not the request's to change: a clone's source card names
 *  one, or the default command does and is the command being used. */
function pinOf(i: TempLevelInput, engine: LevelEngine): ResolveInput['pinned'] {
  if (i.cloneCard && !text(i.request.command) && !text(i.request.provider)) {
    const line = readLine(i.cloneCard.command, engine);
    const model = line.model ?? i.cloneCard.model;
    if (model) return { model, effort: line.effort, from: 'clone' };
  }
  const base = baseCommand(i.engine.command, i.engine.provider, i.config.defaultCommand);
  if (!base.isDefault) return undefined;
  const line = readLine(base.command, engine);
  return line.model ? { model: line.model, effort: line.effort, from: 'default-command' } : undefined;
}

/** `work`, or undefined when it fails or takes longer than `ms`. */
async function within<T>(ms: number, work: Promise<T>, what = 'the engine\'s lists'): Promise<T | undefined> {
  let stop = (): void => {};
  const late = new Promise<undefined>((done) => {
    const timer = setTimeout(done, ms);
    stop = () => clearTimeout(timer);
  });
  try {
    return await Promise.race([work, late]);
  } catch (e) {
    console.warn(`[levels] ${what} could not be read:`, e instanceof Error ? e.message : e);
    return undefined;
  } finally {
    stop();
  }
}

async function lists(i: TempLevelInput, engine: LevelEngine): Promise<{ catalog: CatalogAnswer | null; effortFlag?: boolean }> {
  const wait = i.waitMs ?? CATALOG_WAIT_MS;
  const live = await within(wait, Promise.all([i.catalog.read(engine), i.catalog.effortFlag(engine)]));
  if (live) return { catalog: live[0], effortFlag: live[1] };
  return { catalog: (await within(wait, i.catalog.appList(engine))) ?? null };
}

const pick = ({ reason, notes, level, model, effort }: LevelPick): LevelPick =>
  ({ reason, notes, ...(level ? { level } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) });

/** The request as a plain one for `level`: its own model and effort come off.
 *  A line with a flag that can hide a model keeps only what is before its
 *  flags, since such a flag's value can't be told from the prompt. One whose
 *  flags need a yes (`flagged`) keeps its engine alone. */
function plainRequest(request: TempLevelInput['request'], engine: LevelEngine, level: Level, opaque: boolean, flagged: boolean): Record<string, unknown> {
  const { model: _model, effort: _effort, ...rest } = request;
  const tokens = tokenizeCommand(text(request.command) ?? '');
  if (!tokens.length) return { ...rest, level };
  const flag = tokens.findIndex((t, n) => n > 0 && t.startsWith('-'));
  const kept = flagged ? [tokens[0]] : opaque ? tokens.slice(0, flag < 0 ? 1 : flag) : [tokens[0], ...withChoice(tokens.slice(1), engine, {}, tokens[0])];
  return { ...rest, level, command: joinLaunchLine(kept) ?? tokens[0] };
}

/** The launch for a request, or why it must not start. Never throws for a
 *  catalog that fails. */
export async function resolveTempLevel(i: TempLevelInput): Promise<TempLevelResult> {
  try { return await resolved(i); } catch (e) { return { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
}

async function resolved(i: TempLevelInput): Promise<TempLevelResult> {
  const base: LevelBase = {};
  const out = await choose(i, base);
  return out.ok ? { ...out, base } : out;
}

async function choose(i: TempLevelInput, base: LevelBase): Promise<TempLevelResult> {
  const asked = LEVELS.find((l) => l === i.request.level);
  if (i.request.level !== undefined && i.request.level !== null && !asked) {
    return { ok: false, reason: '"level" must be "routine", "normal" or "hard"' };
  }
  const build = (choice?: { model?: string; effort?: string }): WorkerLaunch => buildWorkerLaunch({
    requestCommand: i.engine.command,
    requestProvider: i.engine.provider,
    requestModel: i.engine.model,
    // Orchestrator hires multiply spend, so the user may give them their own
    // default (#585). Unset leaves spawnAgentCore's usual precedence alone
    // (defaultModel, then the role default).
    fallbackModel: i.config.subAgentDefaultModel,
    defaultCommand: i.config.defaultCommand,
    autoMode: !!i.config.autoMode,
    choice
  });
  const today = build();
  const why = oneLine(i.request.why);
  const provider = inferAgentProvider(today.command, i.engine.provider);
  if (provider !== 'claude' && provider !== 'codex') {
    return { ok: true, launch: today, record: { why, levelReason: 'no-levels', levelNotes: [] } };
  }

  const config = normalizeLevels(i.config.levels);
  const own = text(i.request.command);
  const input: ResolveInput = {
    engine: provider,
    request: { level: asked, effort: text(i.request.effort), model: text(i.request.model) },
    line: own ? readLine(own, provider) : {},
    pinned: pinOf(i, provider),
    config,
    normalModel: tempNormalModel(provider, i.config, i.forRole),
    catalog: null
  };
  Object.assign(base, { engine: provider, normalModel: input.normalModel });
  // A temp that gets what it got before levels existed is not kept waiting.
  const normalRow = config[provider]?.normal;
  const named = input.line.model ?? input.line.effort ?? input.request.model ?? input.request.effort;
  const plain = (asked ?? 'normal') === 'normal' && !normalRow && !named && !input.pinned && !input.line.opaque;
  if (!plain || i.approved) Object.assign(input, await lists(i, provider));

  const recordOf = (p: LevelPick): TempLevel => ({ level: p.level, why, levelReason: p.reason, levelNotes: p.notes });
  const launchOf = (p: LevelPick): WorkerLaunch => build({ model: p.model, effort: p.effort });
  const opaque = !!input.line.opaque;
  const ask = (use: LevelPick): TempLevelResult => {
    const level = config.allowed;
    const launch = launchOf(use);
    // The question shows the words that would run, not the request's: putting the model on a line can move others.
    const runs = i.flags ? joinLaunchLine([launch.bin, ...launch.args]) : undefined;
    if (runs === null || (runs && !showsWhole(runs, RUN_LINE_MAX))) return { ok: false, reason: "its command line can't be shown whole to the human, who has to approve its flags. Leave them out" };
    return {
      ok: true, launch, record: recordOf(use),
      ask: {
        engine: provider, use,
        // A wrapper's line can't lose the flag that hides its model, so there's no plain line to offer.
        ...(i.earlier?.length ? { earlier: i.earlier } : opaque && !i.flags && own && !engineWords(tokenizeCommand(own), provider).bare ? {} : { instead: {
          level, request: plainRequest(i.asOwn ?? i.request, provider, level, opaque, !!i.flags),
          pick: pick(resolveLevel({ ...input, request: { level }, line: {} }))
        } }),
        ...(opaque ? { opaque: own } : {}),
        ...(i.flags ? { flags: i.flags, runs } : {}),
        // A hidden flag is asked about even once the agent is confirmed.
        ...(i.confirm && !opaque && !i.flags && use.reason === 'override' ? { confirm: i.confirm } : {})
      }
    };
  };

  const answered = i.approved?.engine === provider && i.approved.choice !== 'no' ? i.approved : undefined;
  if (answered) {
    const use = answered.choice === 'instead' && answered.instead ? answered.instead.pick : answered.use;
    const gone = use.model !== undefined && !use.notes.includes('unlisted') && notListed(input.catalog, use.model);
    // Read again now: a line that can hide its model, or has flags of its own, starts only when that was in the question.
    const hides = (opaque && !(answered.choice === 'use' && answered.opaque))
      || (!!i.flags && !(answered.choice === 'use' && answered.flags === i.flags));
    if (!gone && !hides) return { ok: true, launch: launchOf(use), ...(use.model ? {} : { engineModel: true as const }), record: recordOf(use) };
    if (gone && !hides && answered.choice === 'use') return ask({ ...use, notes: [...use.notes, 'unlisted'] });
  }

  const out = resolveLevel(input);
  if (out.verdict === 'ask' || i.flags) return ask(pick(out));
  const record = recordOf(out);
  // `normal` with no saved row is what temps get today: no flag more or less.
  if (!normalRow && out.level === 'normal' && (out.reason === 'level' || out.reason === 'default')) {
    return { ok: true, launch: today, record };
  }
  return { ok: true, launch: launchOf(out), ...(out.model ? {} : { engineModel: true as const }), record };
}

/** Ask both engines for their lists, so that the first temp need not wait. */
export function warmLevels(catalog: Pick<LevelCatalog, 'read'>): void {
  for (const engine of ['claude', 'codex'] as const) void catalog.read(engine).catch(() => { /* asked again at the start */ });
}

// ─── Requests that wait for a person ─────────────────────────────────────────

export type AskState = 'waiting' | 'approved' | 'starting' | 'done';

/** A request above the allowed level. This is the app's own copy: the file and
 *  the card are where agents can write, so nothing is read back from them. */
export interface PendingAsk {
  reqId: string;
  /** Who asked: the orchestrator, or the agent whose folder the request was in. */
  from: string;
  /** The hive it belongs to. Another office's questions are left alone. */
  root: string;
  request: Record<string, unknown>;
  engine: LevelEngine;
  use: LevelPick;
  instead?: AskDraft['instead'];
  /** The line the question showed, when it can hide its model. */
  opaque?: string;
  /** The request's line, when the question was about flags of its own. */
  flags?: string;
  /** The card's id as the app gave it. The hive turns it into a key and keeps this as the alias. */
  card: string;
  title: string;
  description: string;
  /** The open entry exactly as it was written on the card. */
  entry: HumanQA & { askedAt: string };
  /** `approved` is any answer that still has to be acted on, "no" too. */
  state: AskState;
  choice?: AskChoice;
  /** What the person wrote with it. */
  note?: string;
  restoredAt?: number;
}

/** A request a limit holds back. Its asker has been told. */
interface Held { reqId: string; from: string; root: string; file: string }

interface LevelsFile { v: 1; asking: PendingAsk[]; chains: LevelChain[]; held: Held[] }

/** What the limits say now. A part that is unknown holds nothing back. */
interface LimitReading { office: OfficeOver | null; usage: UsageLimitsSnapshot | null }

export interface LevelGateDeps {
  /** userData/levels.json */
  file: () => string;
  hive: Pick<HiveManager, 'root' | 'tasks' | 'addTask' | 'patchTask' | 'appendLog' | 'registry'>;
  /** Read apart, so that one that fails or hangs can't hide the other. */
  office: () => OfficeOver | null | Promise<OfficeOver | null>;
  usage: () => Promise<UsageLimitsSnapshot | null>;
  /** A report to whoever asked for a temp. */
  tell: (from: string, subject: string, body: string) => void;
  now?: () => number;
}

/** What an answer to one of these questions comes to. */
export type AnswerCheck =
  | { error: 'gone' | 'invalid' }
  /** Called once the answer is on the card. Saves the decision before it returns. */
  | { settle: () => { ok: true; told: string } | { ok: false; error: 'gone' } };

/** A question is put back at most this often. */
const RESTORE_EVERY_MS = 60_000;
const SWEEP_EVERY_MS = 5_000;
const LIMITS_FOR_MS = 5_000;
const LIMITS_WAIT_MS = 2_000;
/** A request that waits is kept whole in levels.json. */
const REQUEST_MAX = 256 * 1024;
const NOTE_MAX = 2_000;
const DONE_KEPT = 100;
/** Who the orchestrator's own queue is from (index.ts). */
const ORCHESTRATOR_ASKER = 'god';
const STATES: readonly AskState[] = ['waiting', 'approved', 'starting', 'done'];
const DESCRIPTION = 'The app wrote this card. Only the human can answer it, in ASK ME. An edit to it changes nothing, and the app closes it.';
const ENGINE_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', grok: 'Grok Build', opencode: 'OpenCode' };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const askKey = (from: string, reqId: string): string => `${from}/${reqId}`;

function isPick(v: unknown): v is LevelPick {
  return isRecord(v) && typeof v.reason === 'string' && Array.isArray(v.notes);
}

function isAsk(v: unknown): v is PendingAsk {
  if (!isRecord(v)) return false;
  return ['reqId', 'from', 'root', 'card', 'title', 'description'].every((k) => typeof v[k] === 'string')
    && v.reqId === basename(v.reqId as string) && v.from === basename(v.from as string)
    && STATES.includes(v.state as AskState) && isRecord(v.request) && (v.engine === 'claude' || v.engine === 'codex')
    && isPick(v.use) && (v.instead === undefined || (isRecord(v.instead) && isPick(v.instead.pick) && isRecord(v.instead.request)))
    && isRecord(v.entry) && typeof v.entry.q === 'string' && typeof v.entry.askedAt === 'string'
    && (v.choice === undefined ? v.state === 'waiting' : askChoices(!!v.instead).includes(v.choice as AskChoice));
}

const isHeld = (v: unknown): v is Held => isRecord(v) && ['reqId', 'from', 'root', 'file'].every((k) => typeof v[k] === 'string');

/**
 * Asks a person before a temp starts above the allowed level, and holds a
 * start back while a limit is spent. Owns `userData/levels.json`.
 *
 * Only `check` and `settle`, behind humanAnswers.ts, ever approve a start.
 */
export class LevelGate {
  private data: LevelsFile | null = null;
  /** Something is newer here than in the file. */
  private unsaved = false;
  private sweptAt = -Infinity;
  private collected: string | null = null;
  private reading: { at: number; value: Promise<LimitReading> } | null = null;

  constructor(private readonly deps: LevelGateDeps) {}

  // ── The file ──

  private load(): LevelsFile {
    if (this.data) return this.data;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.deps.file(), 'utf8'));
      if (!isRecord(raw)) throw new Error('not an object');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[levels] levels.json could not be read, so it starts empty:', e instanceof Error ? e.message : e);
      raw = {};
    }
    const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
    const { asking, chains, held } = raw as Record<string, unknown>;
    this.data = { v: 1, asking: list(asking).filter(isAsk), chains: list(chains).filter(isChain), held: list(held).filter(isHeld) };
    return this.data;
  }

  /** Change the file, or throw and leave it as it was, in memory too. */
  private save(change: (d: LevelsFile) => void): void {
    const next = structuredClone(this.load());
    change(next);
    const done = next.asking.filter((a) => a.state === 'done');
    const old = new Set(done.slice(0, Math.max(0, done.length - DONE_KEPT)));
    next.asking = next.asking.filter((a) => !old.has(a));
    next.chains = keptChains(next.chains, this.now());
    const file = this.deps.file();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    this.data = next;
    this.unsaved = false;
  }

  private change(ask: PendingAsk, to: Partial<PendingAsk>): PendingAsk {
    this.save((d) => {
      const at = d.asking.findIndex((a) => a.root === ask.root && a.reqId === ask.reqId);
      if (at >= 0) d.asking[at] = { ...d.asking[at], ...to };
    });
    return this.find(ask.reqId) ?? ask;
  }

  /** This office's questions. */
  private asks(): PendingAsk[] {
    const root = this.deps.hive.root();
    return this.load().asking.filter((a) => a.root === root);
  }

  private find(reqId: string): PendingAsk | undefined {
    return this.asks().find((a) => a.reqId === reqId);
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  // ── Attempts (levelChains.ts) ──

  chains(): readonly LevelChain[] { return this.load().chains; }

  /** Change the attempts on disk, or throw and leave them. */
  saveChains(change: (all: LevelChain[]) => void): void { this.save((d) => change(d.chains)); }

  /** Where the question about this id is, or undefined when nobody was asked. */
  stateOf(reqId: string): AskState | undefined { return this.find(reqId)?.state; }

  // ── Folders ──

  private queue(from: string): string {
    const root = this.deps.hive.root() ?? '';
    return from === ORCHESTRATOR_ASKER ? join(root, 'spawn-requests') : join(root, 'agents', from, 'spawn-requests');
  }

  /** Where a request's file is while its question waits. */
  asked(ask: Pick<PendingAsk, 'from' | 'reqId'>): string {
    return join(this.queue(ask.from), '.asking', `${ask.reqId}.json`);
  }

  private park(filePath: string | undefined, ask: PendingAsk): void {
    if (!filePath) { this.put(ask, '.asking'); return; }
    const to = this.asked(ask);
    if (!isPlainFolderOrAbsent(dirname(to))) throw new Error('.asking is not a plain folder');
    mkdirSync(dirname(to), { recursive: true });
    renameSync(filePath, to);
  }

  /** Write a request in a folder of its queue, from the app's own copy. */
  private put(o: Pick<PendingAsk, 'from' | 'reqId' | 'request'>, sub: '.asking' | '.done' | '.failed'): void {
    const dir = join(this.queue(o.from), sub);
    if (!isPlainFolderOrAbsent(dir)) throw new Error(`${sub} is not a plain folder`);
    mkdirSync(dir, { recursive: true });
    const to = join(dir, `${o.reqId}.json`);
    const tmp = `${to}.${process.pid}.tmp`;
    rmSync(tmp, { force: true });
    writeFileSync(tmp, JSON.stringify(o.request, null, 2), { encoding: 'utf8', flag: 'wx' });
    renameSync(tmp, to);
  }

  /** Whether this id's question is still open, or its answer still to be acted on. */
  holds(reqId: string): boolean {
    const ask = this.find(reqId);
    return !!ask && ask.state !== 'done';
  }

  /** The app stopped after it saved a question and before it moved the request's
   *  file, so that file is still in the queue. Moves it now. */
  resume(filePath: string, reqId: string, from: string): boolean {
    const ask = this.find(reqId);
    if (!ask || ask.state === 'done' || ask.from !== from || existsSync(this.asked(ask))) return false;
    try { this.park(filePath, ask); } catch (e) { console.error('[levels] a request could not be moved to .asking:', e); return false; }
    return true;
  }

  /** File a request that isn't in the queue under .done or .failed, from the app's own copy. */
  file(ask: Pick<PendingAsk, 'from' | 'reqId' | 'request'>, sub: '.done' | '.failed'): void {
    try {
      const asked = this.asked(ask);
      if (isPlainFolder(dirname(asked))) rmSync(asked, { force: true });
      this.put(ask, sub);
    } catch (e) {
      console.error('[levels] an answered request could not be filed:', e instanceof Error ? e.message : e);
    }
  }

  // ── The question ──

  private question(o: { reqId: string; from: string; request: Record<string, unknown>; draft: AskDraft }): Pick<PendingAsk, 'title' | 'description' | 'entry'> {
    const before = this.find(o.reqId)?.entry.askedAt;
    let askedAt = new Date(this.now()).toISOString();
    // The time tells one asking from the next.
    if (before && askedAt <= before) askedAt = new Date(Date.parse(before) + 1).toISOString();
    const agents = this.deps.hive.registry().agents;
    const god = Object.values(agents).find((a) => a.isGod);
    const asker = (o.from === ORCHESTRATOR_ASKER ? god?.name : agents[o.from]?.name) ?? o.from;
    const { title, q, options } = levelQuestion({
      ...o.draft, flags: o.draft.runs, asker, job: text(o.request.objective) ?? '', why: oneLine(o.request.why)
    });
    return { title, description: DESCRIPTION, entry: { q, askedAt, from: o.from, options } };
  }

  /** Ask a person about this request, and move its file out of the queue. One
   *  the app wrote itself has no file yet. Returns why it can't be asked about, or null. */
  ask(o: { filePath?: string; reqId: string; from: string; request: Record<string, unknown>; draft: AskDraft }): string | null {
    const root = this.deps.hive.root();
    if (!root) return 'there is no office folder';
    if (JSON.stringify(o.request).length > REQUEST_MAX) return 'the request is too long to ask the human about';
    const { engine, use, instead, opaque, flags } = o.draft;
    const ask: PendingAsk = {
      reqId: o.reqId, from: o.from, root, request: structuredClone(o.request), engine, use, instead, opaque, flags,
      card: `temp-question-${o.reqId}`, ...this.question(o), state: 'waiting'
    };
    if (!isPlainFolderOrAbsent(dirname(this.asked(ask)))) return '.asking is not a plain folder';
    // Saved first. Stopped after this, the app finds the file still in the queue (`resume`) and no card (`sweep`).
    try {
      this.save((d) => { d.asking = [...d.asking.filter((a) => a.root !== root || a.reqId !== ask.reqId), ask]; });
    } catch (e) {
      return `the question could not be saved (${e instanceof Error ? e.message : String(e)})`;
    }
    try { this.park(o.filePath, ask); } catch (e) { console.error('[levels] a request could not be moved to .asking:', e); }
    this.restore(ask);
    try { this.deps.hive.appendLog({ kind: 'temp-asked', id: `${TEMP_ID_PREFIX}${ask.reqId}`, from: ask.from, model: use.model, effort: use.effort }); } catch { /* log only */ }
    return null;
  }

  /** What was approved can't start any more, so it is a new question. */
  askAgain(ask: PendingAsk, draft: AskDraft, request: Record<string, unknown>): void {
    const { engine, use, instead, opaque, flags } = draft;
    this.restore(this.change(ask, {
      request, engine, use, instead, opaque, flags, state: 'waiting', choice: undefined, note: undefined,
      ...this.question({ reqId: ask.reqId, from: ask.from, request, draft })
    }));
  }

  private cards(): HiveTask[] {
    const ledger = this.deps.hive.tasks() as { tasks?: HiveTask[] } | null;
    return Array.isArray(ledger?.tasks) ? ledger.tasks.filter((t) => isRecord(t)) : [];
  }

  /** Is the question on its card as the app wrote it, and open? */
  private intact(ask: PendingAsk, card: HiveTask | undefined): boolean {
    if (!card || isDoneCard(card) || card.title !== ask.title || card.description !== ask.description) return false;
    const qa = Array.isArray(card.humanQA) ? card.humanQA : [];
    const same = qa.filter((e) => isRecord(e) && e.askedAt === ask.entry.askedAt);
    // Last, because Ask Me shows a card's newest question.
    return same.length === 1 && qa[qa.length - 1] === same[0] && isDeepStrictEqual(same[0], ask.entry);
  }

  /** Write the question on its card as the app has it. */
  private restore(ask: PendingAsk): void {
    try {
      const { title, description, entry } = ask;
      const card = resolveTask(this.cards(), ask.card);
      const others = (Array.isArray(card?.humanQA) ? card.humanQA : [])
        // Earlier answers stay, and so does a question of an agent's own. An open copy of this one doesn't.
        .filter((e) => isRecord(e) && e.askedAt !== entry.askedAt
          && (askClosed(e) || !(e.q === entry.q || isDeepStrictEqual(askLabels(e.options), askLabels(entry.options)))));
      const fields = { title, description, status: 'blocked' as const, humanQA: [...others, entry] };
      if (card) this.deps.hive.patchTask(ask.card, fields);
      else this.deps.hive.addTask({ id: ask.card, dependsOn: [], priority: 1, createdAt: entry.askedAt, ...fields });
    } catch (e) {
      console.error('[levels] a question could not be written on its card:', e instanceof Error ? e.message : e);
    }
  }

  // ── The answer ──

  /** Is this answer about one of the gate's questions, and may it count? Null
   *  when it isn't about one. humanAnswers.ts calls it, before and after the
   *  answer is written on the card. */
  check(item: { taskId: string; ref: HumanQARef; change: HumanQAChange }): AnswerCheck | null {
    const { taskId, ref, change } = item ?? {};
    if (typeof taskId !== 'string' || !isRecord(ref) || !isRecord(change)) return null;
    const cards = this.cards();
    const card = resolveTask(cards, taskId);
    const ask = card && this.asks().find((a) => resolveTask(cards, a.card) === card);
    if (!ask) return null;
    const about = ref.q === ask.entry.q || ref.askedAt === ask.entry.askedAt;
    if (ask.state !== 'waiting') return about ? { error: 'gone' } : null;
    if (!this.intact(ask, card)) {
      this.deps.hive.appendLog({ kind: 'temp-question-restored', id: `${TEMP_ID_PREFIX}${ask.reqId}`, why: 'changed before the answer' });
      this.restore(ask);
      return { error: 'gone' };
    }
    if (!about) return null;
    // What the person saw has to be what the app wrote. The labels say so, and an answer without them can't.
    if (ref.q !== ask.entry.q || ref.askedAt !== ask.entry.askedAt) return { error: 'gone' };
    const dismissed = 'dismissedAt' in change;
    if (dismissed ? ref.labels !== undefined && !isDeepStrictEqual(ref.labels, askLabels(ask.entry.options))
      : !isDeepStrictEqual(ref.labels, askLabels(ask.entry.options))) return { error: 'gone' };
    if (dismissed) return typeof change.dismissedAt === 'string' && change.dismissedAt ? { settle: () => this.decide(ask, 'no') } : { error: 'invalid' };
    if (typeof change.a !== 'string' || !change.a.trim()) return { error: 'invalid' };
    const chosen: unknown[] = Array.isArray(change.chosen) ? change.chosen : [];
    if (chosen.length === 0) return { settle: () => this.wrote(ask, change.a as string) };
    const choice = chosen.length === 1 && Number.isInteger(chosen[0]) ? askChoices(!!ask.instead)[chosen[0] as number] : undefined;
    return choice ? { settle: () => this.decide(ask, choice, change.a as string) } : { error: 'invalid' };
  }

  private decide(ask: PendingAsk, choice: AskChoice, words = ''): { ok: true; told: string } | { ok: false; error: 'gone' } {
    const label = ask.entry.options?.[askChoices(!!ask.instead).indexOf(choice)]?.label ?? '';
    // The window sends the label, then the note under it.
    const note = (words.startsWith(label) ? words.slice(label.length).replace(/^\s*Note:\s*/, '') : words).trim().slice(0, NOTE_MAX);
    try {
      this.change(ask, { state: 'approved', choice, ...(note ? { note } : {}) });
    } catch (e) {
      // The card says answered and the app doesn't, so the next sweep asks again.
      console.error('[levels] an answer could not be saved:', e instanceof Error ? e.message : e);
      return { ok: false, error: 'gone' };
    }
    if (choice !== 'no') {
      const at = choice === 'instead' && ask.instead ? ask.instead.pick : ask.use;
      this.tell(ask, `[temp approved] ${ask.reqId}`,
        `The human answered "${label}" for spawn-request ${ask.reqId}. The app starts it with ${pickText(ask.engine, at)}, when there's a free slot. Don't send it again.${note ? `\n\nThey wrote: ${note}` : ''}`);
    }
    return { ok: true, told: ask.from };
  }

  /** Words with no choice approve nothing. The asker gets them, and the question stays. */
  private wrote(ask: PendingAsk, words: string): { ok: true; told: string } | { ok: false; error: 'gone' } {
    const { reqId, from } = ask;
    try {
      const askedAt = new Date(Math.max(this.now(), Date.parse(ask.entry.askedAt) + 1)).toISOString();
      this.restore(this.change(ask, { entry: { ...ask.entry, askedAt } }));
    } catch (e) {
      console.error('[levels] a question could not be asked again:', e instanceof Error ? e.message : e);
      return { ok: false, error: 'gone' };
    }
    this.tell(ask, `[temp question] ${reqId}`,
      `The human wrote this about spawn-request ${reqId}, without choosing whether it may start. The question still waits in ASK ME.\n\nThey wrote: ${words.trim().slice(0, NOTE_MAX)}`);
    return { ok: true, told: from };
  }

  private tell(ask: Pick<PendingAsk, 'from'>, subject: string, body: string): void {
    try { this.deps.tell(ask.from, subject, body); } catch (e) { console.error('[levels] the asker could not be told:', e); }
  }

  /** Why an answer of "no" fails the request, for its report. */
  refusal(ask: PendingAsk): string {
    return `the human chose not to start it${ask.note ? `, and wrote: ${quoted(ask.note, 400)}` : ''}`;
  }

  // ── The tick ──

  /** Questions nobody has answered for this long. */
  unanswered(ms: number): PendingAsk[] {
    return this.asks().filter((a) => a.state === 'waiting' && this.now() - Date.parse(a.entry.askedAt) >= ms);
  }

  /** Look after the questions, and return the requests whose answer has to be
   *  acted on. `runs`: has this temp been started? */
  answered(runs: (workerId: string) => boolean): PendingAsk[] {
    try {
      if (this.unsaved) this.save(() => {});
      this.collect();
      this.sweep();
      for (const ask of this.asks()) if (ask.state === 'starting') this.recover(ask, runs(`${TEMP_ID_PREFIX}${ask.reqId}`));
    } catch (e) {
      console.error('[levels] the questions could not be looked after:', e instanceof Error ? e.message : e);
    }
    return this.asks().filter((a) => a.state === 'approved');
  }

  /** Put back a question that an agent removed, closed or changed. */
  private sweep(): void {
    const now = this.now();
    const waiting = this.asks().filter((a) => a.state === 'waiting');
    if (!waiting.length || now - this.sweptAt < SWEEP_EVERY_MS) return;
    this.sweptAt = now;
    const cards = this.cards();
    for (const ask of waiting) {
      if (this.intact(ask, resolveTask(cards, ask.card)) || now - (ask.restoredAt ?? -Infinity) < RESTORE_EVERY_MS) continue;
      this.deps.hive.appendLog({ kind: 'temp-question-restored', id: `${TEMP_ID_PREFIX}${ask.reqId}`, why: 'missing, closed or changed' });
      this.restore(this.change(ask, { restoredAt: now }));
    }
  }

  /** The app stopped while this one was starting. */
  private recover(ask: PendingAsk, started: boolean): void {
    if (!started) { this.change(ask, { state: 'approved' }); return; }
    const id = `${TEMP_ID_PREFIX}${ask.reqId}`;
    this.finish(ask, '.done', `Started as ${id}. The app stopped at that moment, so the temp has ended.`);
    this.tell(ask, `[temp ended] ${id}`, `${id} had started when the app stopped, so it has ended without a report. Look for its branch before you ask for the job again, under a new id.`);
  }

  /** Once per run: a file in .asking that no question holds (levels.json was
   *  lost) goes back to the queue, as a new request. Limits told about files
   *  that are gone are forgotten. */
  private collect(): void {
    const root = this.deps.hive.root();
    if (!root) return;
    if (this.collected !== root) {
      this.collected = root;
      const agents = Object.keys(this.deps.hive.registry().agents).filter((id) => id === basename(id));
      for (const from of new Set([ORCHESTRATOR_ASKER, ...agents])) this.requeue(from);
    }
    const gone = (h: Held): boolean => h.root === root && !this.holds(h.reqId) && !existsSync(join(this.queue(h.from), basename(h.file)));
    if (this.load().held.some(gone)) this.save((d) => { d.held = d.held.filter((h) => !gone(h)); });
  }

  private requeue(from: string): void {
    const queue = this.queue(from);
    const dir = join(queue, '.asking');
    if (!isPlainFolder(dir)) return;
    for (const name of readdirSync(dir)) {
      const id = name.replace(/\.json$/, '');
      if (id === name || !isPlainFile(join(dir, name)) || this.find(id)) continue;
      try { if (!existsSync(join(queue, name))) renameSync(join(dir, name), join(queue, name)); } catch (e) { console.error('[levels] a request could not go back to the queue:', e); }
    }
  }

  // ── The start ──

  /** Saved right before the engine starts, so a crash can't start it twice. */
  starting(ask: PendingAsk): void {
    if (this.find(ask.reqId)?.state !== 'approved') throw new Error('this request is not approved, or it has started');
    this.change(ask, { state: 'starting' });
  }

  /** It started, or it never will. Files the request and closes the card. */
  finish(ask: PendingAsk, sub: '.done' | '.failed', result: string): void {
    this.file(ask, sub);
    try { this.change(ask, { state: 'done' }); } catch (e) {
      // It has ended all the same. Acting on it again would tell its asker on every tick.
      const mine = this.find(ask.reqId);
      if (mine) mine.state = 'done';
      this.unsaved = true;
      console.error('[levels] a finished question could not be saved yet:', e instanceof Error ? e.message : e);
    }
    try { this.deps.hive.patchTask(ask.card, { status: 'done', result }); } catch (e) { console.error('[levels] a finished question\'s card could not be closed:', e instanceof Error ? e.message : e); }
  }

  // ── Limits ──

  private limits(): Promise<LimitReading> {
    const now = this.now();
    if (!this.reading || now - this.reading.at >= LIMITS_FOR_MS || now < this.reading.at) {
      const read = <T>(from: () => T | Promise<T>, what: string): Promise<T | null> =>
        within(LIMITS_WAIT_MS, Promise.resolve().then(from), what).then((v) => v ?? null);
      const value = Promise.all([read(this.deps.office, 'the office\'s token limit'), read(this.deps.usage, 'the usage limits')])
        .then(([office, usage]) => ({ office, usage }));
      this.reading = { at: now, value };
    }
    return this.reading.value;
  }

  /** Which limit stops a start on this engine and model, or null. A `routine`
   *  one is never stopped. A limit that can't be read stops nothing. */
  async blocked(o: { engine?: string; model?: string; record: TempLevel }): Promise<string | null> {
    if (o.record.level === 'routine' && o.record.levelReason === 'level') return null;
    const { office, usage } = await this.limits();
    const now = this.now();
    const resets = (at: number | null): string => (at === null ? '' : `. It resets at ${new Date(at).toISOString()}`);
    if (office) return `the office's token limit is spent: ${officeOverText(office)}${resets(periodEnd(office.limit.period, now))}`;
    const full = fullWindow(usage, o.engine, o.model, now);
    if (!full) return null;
    return `the ${limitWindowName(full)} usage window of ${ENGINE_NAMES[o.engine ?? ''] ?? o.engine}${full.group ? ` (${full.group})` : ''} is full${resets(full.resetsAt)}`;
  }

  /** Tell the asker once that its request waits, over restarts too. */
  tellHeld(o: { reqId: string; from: string; filePath: string }, limit: string): void {
    const root = this.deps.hive.root();
    if (!root || this.load().held.some((h) => h.root === root && askKey(h.from, h.reqId) === askKey(o.from, o.reqId))) return;
    try {
      this.save((d) => { d.held.push({ reqId: o.reqId, from: o.from, root, file: basename(o.filePath) }); });
    } catch (e) {
      // Not saved, so not told: the next tick would tell it again, and again.
      console.error('[levels] a held request could not be saved:', e instanceof Error ? e.message : e);
      return;
    }
    this.tell(o, `[temp waiting] ${o.reqId}`, `Spawn-request ${o.reqId} waits, because ${limit}. It starts by itself once the limit allows. Don't send it again.`);
  }
}
