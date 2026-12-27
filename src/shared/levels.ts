/**
 * Which model and effort a temp gets for its job's level, whether to ask a
 * person first, and what the next attempt is (docs/designs/cost-and-context.md,
 * sections 4.2, 4.4 and 5.2). Pure: the caller reads the files and the engine.
 */

import { engineEnd, engineWords, isEngines, mayReplace } from './engineWords';

export type Level = 'routine' | 'normal' | 'hard';
export type LevelEngine = 'claude' | 'codex';
export interface LevelChoice { model?: string; effort?: string }   // absent: the engine's own
export interface LevelsConfig {
  allowed: Level;                                                  // default 'normal'
  claude?: Partial<Record<Level, LevelChoice>>;
  codex?: Partial<Record<Level, LevelChoice>>;
}
export interface LevelRequest { level?: Level; why?: string; effort?: string; retryOf?: string; because?: string }

export interface EngineModelInfo { id: string; resolved?: string; label: string; efforts: string[]; defaultEffort?: string; isDefault?: boolean; overflow?: boolean }
export interface CatalogAnswer { engine: LevelEngine; source: 'engine' | 'app'; models: EngineModelInfo[]; readAt: number }

export type LevelReason = 'no-levels' | 'pinned' | 'override' | 'level' | 'default';
export type LevelNote = 'unlisted' | 'effort-lowered' | 'level-model-gone' | 'no-effort-flag';
export interface ResolveInput {
  engine: string;                                                  // an AgentProvider
  request: LevelRequest & { model?: string };
  line: { model?: string; effort?: string; opaque?: boolean };     // read from the request's own `command`
  pinned?: { model: string; effort?: string; from: 'clone' | 'default-command' };
  config: LevelsConfig;
  normalModel?: string;                                            // what a temp with no level gets today
  catalog: CatalogAnswer | null;
  effortFlag?: boolean;                                            // Claude Code's help lists --effort. Absent: not read
}
export interface ResolvedLevel {
  verdict: 'start' | 'ask';
  reason: LevelReason; notes: LevelNote[];
  level?: Level; model?: string; effort?: string;                  // what to pass. Absent: the engine's own
  climbs: boolean;
}

export const LEVELS: readonly Level[] = ['routine', 'normal', 'hard'];
const ENGINES: readonly LevelEngine[] = ['claude', 'codex'];
/** Lowest first. An effort that isn't here has no place in the order. */
const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const TEXT_LIMIT = 200;

/** The rows used where the user saved none. `normal` is whatever temps get today. */
const DEFAULT_ROWS: Record<LevelEngine, { routine: LevelChoice; hard: LevelChoice }> = {
  claude: { routine: { model: 'haiku' }, hard: { model: 'opus', effort: 'xhigh' } },
  codex: { routine: { effort: 'low' }, hard: { effort: 'xhigh' } }
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A model or effort from a file or a request. One that starts with `-` would
 *  become a flag on the command line, so it is dropped. */
function word(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const text = v.trim().slice(0, TEXT_LIMIT);
  return text && !text.startsWith('-') ? text : undefined;
}

function choice(model: unknown, effort: unknown): LevelChoice {
  const m = word(model);
  const e = word(effort);
  return { ...(m ? { model: m } : {}), ...(e ? { effort: e } : {}) };
}

/** Read the saved config, which may be damaged or edited by hand. */
export function normalizeLevels(v: unknown): LevelsConfig {
  const raw = isObject(v) ? v : {};
  const config: LevelsConfig = { allowed: LEVELS.find((l) => l === raw.allowed) ?? 'normal' };
  for (const engine of ENGINES) {
    const saved = raw[engine];
    if (!isObject(saved)) continue;
    const rows: Partial<Record<Level, LevelChoice>> = {};
    for (const level of LEVELS) {
      const row = saved[level];
      if (isObject(row)) rows[level] = choice(row.model, row.effort);
    }
    if (Object.keys(rows).length) config[engine] = rows;
  }
  return config;
}

/** A level's model and effort: the saved row if there is one, even an empty one. */
export function choiceFor(engine: LevelEngine, level: Level, config: LevelsConfig, normalModel?: string): LevelChoice {
  const row = config[engine]?.[level];
  if (row) return { ...row };
  return level === 'normal' ? choice(normalModel, undefined) : { ...DEFAULT_ROWS[engine][level] };
}

/** A model name without a suffix such as `[1m]`. */
const baseName = (model: string): string => model.replace(/\[[^\]]*\]$/, '');

export function findModel(catalog: CatalogAnswer | null, name: string): EngineModelInfo | undefined {
  const want = baseName(name);
  return catalog?.models.find((m) => m.id === name) ?? catalog?.models.find((m) => baseName(m.id) === want || (m.resolved !== undefined && baseName(m.resolved) === want));
}

/** Only the engine's own list can say that it doesn't offer a model. */
export function notListed(catalog: CatalogAnswer | null, name: string): boolean {
  return catalog?.source === 'engine' && catalog.models.length > 0 && !findModel(catalog, name);
}

/** The same ID, or IDs the catalog resolves to the same one. Absent is the engine's own. */
function sameModel(catalog: CatalogAnswer | null, a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const id = (name: string): string => {
    const found = findModel(catalog, name);
    return baseName(found?.resolved ?? found?.id ?? name);
  };
  return id(a) === id(b);
}

function addNote(notes: LevelNote[], note: LevelNote): void {
  if (!notes.includes(note)) notes.push(note);
}

/** A level's choice. A model the engine no longer lists makes it a request for `normal`. */
function levelChoice(i: ResolveInput, level: Level, notes: LevelNote[]): { level: Level; choice: LevelChoice } {
  const engine = i.engine as LevelEngine;
  const found = choiceFor(engine, level, i.config, i.normalModel);
  // A `normal` with no saved row is what temps get today, listed or not.
  const todays = level === 'normal' && !i.config[engine]?.normal;
  if (todays || found.model === undefined || !notListed(i.catalog, found.model)) return { level, choice: found };
  addNote(notes, 'level-model-gone');
  if (level !== 'normal') return levelChoice(i, 'normal', notes);
  return { level, choice: choice(i.normalModel, undefined) };
}

/** Whether an override's effort is at the level's or lower, on the same model. */
function effortWithin(catalog: CatalogAnswer | null, model: string | undefined, effort: string | undefined, row: LevelChoice): boolean {
  if (effort === undefined && row.effort === undefined) return true;
  // With no effort named, a model runs at its own default, when that is known.
  const own = (name: string | undefined): string | undefined => (name ? findModel(catalog, name)?.defaultEffort : undefined);
  const want = effort ?? own(model);
  const have = row.effort ?? own(row.model);
  if (want === undefined || have === undefined) return false;
  if (want === have) return true;
  const rank = EFFORTS.indexOf(want);
  return rank >= 0 && rank < EFFORTS.indexOf(have);
}

/** The effort to pass: the one asked for, the nearest lower one the model
 *  lists, or none, which leaves it to the engine. An effort already written on
 *  a line stays where the engine hasn't said what it takes. */
function effortToPass(i: ResolveInput, model: string | undefined, effort: string | undefined, notes: LevelNote[]): string | undefined {
  if (effort === undefined) return undefined;
  // Codex is given its effort as `-c model_reasoning_effort=`, never as `--effort`.
  const needsFlag = i.engine !== 'codex';
  const written = effort === (i.pinned ? i.pinned.effort : i.line.effort);
  const refused = needsFlag && i.effortFlag === false;
  if (written && !refused && (i.catalog?.source !== 'engine' || (needsFlag && i.effortFlag === undefined))) return effort;
  if (needsFlag && !i.effortFlag) {
    addNote(notes, 'no-effort-flag');
    return undefined;
  }
  const offered = offeredEffort(i.catalog, model, effort);
  if (offered !== effort) addNote(notes, 'effort-lowered');
  return offered;
}

/** `effort` if the model takes it or the list can't say, else the nearest lower
 *  one the model lists, or none. */
export function offeredEffort(catalog: CatalogAnswer | null, model: string | undefined, effort: string | undefined): string | undefined {
  if (effort === undefined) return undefined;
  // With no model named, the engine's own is the one its list marks as default.
  const info = model ? findModel(catalog, model) : catalog?.models.find((m) => m.isDefault);
  if (!info || info.efforts.includes(effort)) return effort;
  const rank = EFFORTS.indexOf(effort);
  return EFFORTS.slice(0, Math.max(rank, 0)).reverse().find((e) => info.efforts.includes(e));
}

/** Which model and effort to start a temp with, and whether to ask first. */
export function resolveLevel(i: ResolveInput): ResolvedLevel {
  const notes: LevelNote[] = [];
  if (i.engine !== 'claude' && i.engine !== 'codex') {
    return { verdict: 'start', reason: 'no-levels', notes, climbs: false };
  }
  const asked = LEVELS.find((l) => l === i.request.level);
  // A line that can choose a model without naming it is asked about, whatever else holds.
  const opaque = i.line.opaque === true;

  const result = (
    ask: boolean, reason: LevelReason, level: Level | undefined,
    model: string | undefined, effort: string | undefined
  ): ResolvedLevel => {
    const passed = effortToPass(i, model, effort, notes);
    return {
      verdict: ask ? 'ask' : 'start', reason, notes,
      ...(level ? { level } : {}), ...(model ? { model } : {}), ...(passed ? { effort: passed } : {}),
      climbs: reason === 'level' || reason === 'default'
    };
  };
  const above = (level: Level): boolean => LEVELS.indexOf(level) > LEVELS.indexOf(i.config.allowed);

  if (i.pinned) return result(opaque, 'pinned', asked, i.pinned.model, i.pinned.effort);

  const named = word(i.line.model) ?? word(i.request.model);
  const effort = word(i.line.effort) ?? word(i.request.effort);
  if (named !== undefined || effort !== undefined || opaque) {
    // An effort alone is for the model of the level asked, or of `normal`.
    const model = named ?? (effort === undefined ? undefined : levelChoice(i, asked ?? 'normal', notes).choice.model);
    const unlisted = named !== undefined && notListed(i.catalog, named);
    if (unlisted) addNote(notes, 'unlisted');
    // A level whose model is gone falls back to `normal`, which may not be allowed.
    const allowed = LEVELS.filter((l) => !above(l))
      .map((l) => levelChoice(i, l, []))
      .filter((c) => !above(c.level));
    const fits = (at: string | undefined): boolean =>
      allowed.some(({ choice: row }) => sameModel(i.catalog, model, row.model) && effortWithin(i.catalog, model, at, row));
    const passed = effortToPass(i, model, effort, notes);
    // An effort that is dropped leaves the model at its own, which has to fit too.
    const ask = opaque || unlisted || !fits(effort) || (passed === undefined && !fits(undefined));
    return result(ask, 'override', asked, model, effort);
  }

  const { level, choice: found } = levelChoice(i, asked ?? 'normal', notes);
  return result(above(level), asked ? 'level' : 'default', level, found.model, found.effort);
}

/** Flags that can choose a model without naming it on the line. */
const OPAQUE_FLAGS = ['--settings', '--agent', '--agents', '--fallback-model', '--profile'];
const CODEX_OPAQUE_FLAGS = ['--oss', '--local-provider'];

/** Claude Code options that take no value (2.1.358 help). */
const CLAUDE_SWITCHES = new Set([
  '--allow-account-switch', '--allow-dangerously-skip-permissions', '--ax-screen-reader', '--bare', '--bg',
  '--background', '--brief', '--chrome', '--no-chrome', '-c', '--continue', '--dangerously-skip-permissions',
  '--disable-slash-commands', '--fork-session', '--ide', '--no-session-persistence', '-p', '--print',
  '--restricted', '--safe-mode', '--strict-mcp-config', '--verbose'
]);

/** Claude Code gives an option that takes a value the next token, whatever it
 *  is. So a model flag, effort flag or `--` there may not be what it looks like.
 *  Any option not known to take no value may be one that does. */
export function claudeMaySwallow(tokens: readonly string[]): boolean {
  const end = tokens.indexOf('--');
  return tokens.slice(0, end < 0 ? tokens.length : end + 1).some((token, i) => {
    const before = tokens[i - 1] ?? '';
    return /^(--$|--model(=|$)|--effort(=|$)|-m)/.test(token)
      && before.startsWith('-') && !before.includes('=') && !CLAUDE_SWITCHES.has(before);
  });
}

/** The same for a line that may start with a wrapper's own words. */
const swallows = (tokens: readonly string[], engine: LevelEngine, bin: string): boolean => {
  const e = engineWords([bin, ...tokens], engine);
  return engine === 'claude' && e.named && claudeMaySwallow(tokens.slice(e.from - 1));
};

const unquote = (v: string): string => v.trim().replace(/^(["'])(.*)\1$/, '$2').trim();

/** One place a command line names a model or an effort, or gives a flag that
 *  can choose a model without naming it. */
export interface ModelFlag {
  key: 'model' | 'effort' | 'opaque';
  value: string;
  flag: string;
  /** Where it starts in the tokens, and how many of them it takes. */
  at: number;
  length: number;
}

/** Every model and effort flag on a command line, as the engine would read it.
 *  Nothing after `--` is a flag, nor a wrapper's own words (`bin`, engineWords.ts). */
export function modelFlags(tokens: readonly string[], engine: LevelEngine, bin: string = engine): ModelFlag[] {
  const found: ModelFlag[] = [];
  const words = [bin, ...tokens];
  const e = engineWords(words, engine);
  const args = tokens.slice(0, engineEnd(words, e) - 1);
  for (let i = 0; i < args.length; i++) {
    if (!isEngines(args[i], i + 1, e)) continue;
    const at = i;
    // `--flag=value`, a short flag with its value attached, or a bare flag.
    const match = args[i].match(/^(--[^=]+)=(.*)$/s) ?? args[i].match(/^(-[mcp])=?(.+)$/s);
    const flag = match ? match[1] : args[i];
    // The value, which for a bare flag is the next token unless that is a flag.
    const value = (): string => {
      if (match) return match[2];
      const next = args[i + 1];
      if (next === undefined || next.startsWith('-')) return '';
      i++;
      return next;
    };
    const add = (key: ModelFlag['key'], v: string): void => {
      found.push({ key, value: unquote(v), flag, at, length: i - at + 1 });
    };
    if (flag === '--model' || flag === '-m') add('model', value());
    else if (flag === '--effort') add('effort', value());
    else if (engine === 'codex' && (flag === '-c' || flag === '--config')) {
      const [key, ...rest] = value().split('=');
      const name = unquote(key);
      if (name === 'model') add('model', rest.join('='));
      else if (name === 'model_reasoning_effort') add('effort', rest.join('='));
      else if (/profile|provider/.test(name)) add('opaque', '');
    } else if (OPAQUE_FLAGS.includes(flag) || (engine === 'codex' && (flag === '-p' || CODEX_OPAQUE_FLAGS.includes(flag)))) {
      add('opaque', '');
    }
  }
  return found;
}

/** Read the model and effort that a command line names, as the engine would:
 *  the last one wins. */
export function readModelLine(tokens: readonly string[], engine: LevelEngine, bin: string = engine): ResolveInput['line'] {
  const line: ResolveInput['line'] = {};
  if (swallows(tokens, engine, bin)) line.opaque = true;
  for (const { key, value } of modelFlags(tokens, engine, bin)) {
    if (key === 'opaque') line.opaque = true;
    else if (value) line[key] = value;
  }
  return line;
}

/** The line with a level's model and effort on it once each. One that is there
 *  already stays where it was written. Anything else goes in front, so before
 *  any `--` and before an option that would take it as its value. What the
 *  choice does not name comes off.
 *
 *  `bin` is the program, when it may not be the engine itself. On a wrapper the
 *  flags go after the person's words, which all stay (engineWords.ts). */
export function withChoice(tokens: readonly string[], engine: LevelEngine, choice: LevelChoice, bin: string = engine): string[] {
  const words = [bin, ...tokens];
  const e = engineWords(words, engine);
  const flags = modelFlags(tokens, engine, bin);
  const swallowed = swallows(tokens, engine, bin);
  const added: string[] = [];
  const drop = new Set<number>();
  for (const key of ['model', 'effort'] as const) {
    const want = choice[key];
    const have = flags.filter((f) => f.key === key);
    const last = have.at(-1);
    // Interactive Codex refuses `--effort`.
    const says = !swallowed && last?.value === want && !(engine === 'codex' && last?.flag === '--effort');
    const stays = want === undefined ? have.length === 0 : says && (have.length === 1 || !e.bare);
    if (stays) continue;
    for (const f of have) {
      const comes = e.bare || (/^--(model|effort)$/.test(f.flag) && f.value !== '' && mayReplace(words, f.at + 1, e, (o) => engine === 'claude' && CLAUDE_SWITCHES.has(o)));
      if (comes) for (let i = 0; i < f.length; i++) drop.add(f.at + i);
    }
    if (want === undefined) continue;
    if (key === 'model') added.push('--model', want);
    else if (engine === 'codex') added.push('-c', `model_reasoning_effort=${want}`);
    else added.push('--effort', want);
  }
  const kept = tokens.filter((_, i) => !drop.has(i));
  if (e.bare) return [...added, ...kept];
  const line = [bin, ...kept];
  const at = engineEnd(line, engineWords(line, engine));
  return [...line.slice(1, at), ...added, ...line.slice(at)];
}

/** The level of the next try at a job: above the highest one used, or null at
 *  the top. A level that would repeat the last attempt is not an escalation. */
export function nextAttempt(o: { engine: LevelEngine; used: Level[]; config: LevelsConfig; normalModel?: string }): Level | null {
  const last = o.used[o.used.length - 1];
  if (!last) return null;
  const key = (level: Level): string => {
    const { model, effort } = choiceFor(o.engine, level, o.config, o.normalModel);
    return JSON.stringify([model && baseName(model), effort]);
  };
  const top = Math.max(...o.used.map((l) => LEVELS.indexOf(l)));
  return LEVELS.slice(top + 1).find((l) => key(l) !== key(last)) ?? null;
}
