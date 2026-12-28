/**
 * What a request for a temp may put on a command line. The file, roster.json
 * and registry.json are all where sandboxed agents can write, and the app
 * starts what comes out of here with no sandbox. So a request names an engine
 * the app knows by its bare name, and a model and an effort that are plain
 * words. Any other flag needs a person's yes (levelGate.ts).
 *
 * A line a person set is theirs, flags and all: the default command, and what
 * agentLaunches.ts keeps for the agent being cloned. Pure.
 */
import type { AgentLaunch } from '../shared/agentLaunch';
import {
  AGENT_PROVIDER_PRESETS, autoModeFlagForProvider, hasAutoModeStance, inferAgentProvider, normalizeAgentProvider, type AgentProvider
} from '../shared/agentProvider';
import { joinLaunchLine, tokenizeCommand } from '../shared/commandLine';
import { engineEnd, engineWords } from '../shared/engineWords';
import { LINE_MAX, showsWhole } from '../shared/levelQuestion';
import { claudeMaySwallow, withChoice } from '../shared/levels';
import { commandWithModel } from '../shared/liveModel';

/** Each engine's bare command name. */
const ENGINES = new Map(AGENT_PROVIDER_PRESETS.filter((p) => p.defaultCommand).map((p) => [p.defaultCommand, p.id]));
const NAMES = [...ENGINES.keys()].join(', ');
const IDS = [...ENGINES.values()].join(', ');

// No quote, %, !, &, |, ^, <, >, $, backslash or line break, for cmd.exe's sake, and no dash in front.
// "Gemini 3.1 Pro (High)", "opus[1m]" and "provider/vendor/name:free" are model names.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9 ._:/@+()[\]-]{0,199}$/;
const EFFORT = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

export interface TempFields { command?: unknown; provider?: unknown; model?: unknown; effort?: unknown }

export type VettedTemp =
  | { ok: false; reason: string }
  | {
    ok: true;
    /** The line to use, or undefined when the request names none. */
    command?: string;
    provider?: AgentProvider;
    /** The whole line, when a person has to say yes to flags on it. */
    flags?: string;
  };

const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((w, i) => w === b[i]);

/** A model or an effort that can't be one, or null. */
function badWord(field: 'model' | 'effort', value: string): string | null {
  return (field === 'model' ? MODEL : EFFORT).test(value) ? null : `"${field}" is not a plain ${field} name`;
}

interface Line { model?: string; effort?: string; rest: string[] }

/** A whole line's flags: the model and effort in the forms the engine takes, and everything else. A wrapper's own
 *  `-m` or `-c` is not the engine's (engineWords.ts). */
function readLine(words: readonly string[], engine: AgentProvider): Line | { bad: string } {
  const line: Line = { rest: [] };
  const e = engineWords(words, engine);
  const end = engineEnd(words, e);
  const levels = engine === 'claude' || engine === 'codex';
  for (let i = 1; i < words.length; i++) {
    if (i >= end) { line.rest.push(...words.slice(i)); break; }
    const [, name, attached] = words[i].match(/^(--[^=]+)=(.*)$/s) ?? [undefined, words[i], undefined];
    const next = (): string => attached ?? words[++i] ?? '';
    let field: 'model' | 'effort' | undefined;
    let value = '';
    const own = i >= e.from;
    if (name === '--model' || (own && name === '-m' && (engine === 'codex' || engine === 'kimi'))) [field, value] = ['model', next()];
    else if (name === '--effort' && levels) [field, value] = ['effort', next()];
    else if (own && engine === 'codex' && (name === '-c' || name === '--config')) {
      const m = (attached ?? words[i + 1] ?? '').match(/^(model|model_reasoning_effort)=(["']?)(.*)\2$/s);
      if (m) { next(); [field, value] = [m[1] === 'model' ? 'model' : 'effort', m[3]]; }
    }
    if (!field) { line.rest.push(words[i]); continue; }
    const bad = badWord(field, value);
    if (bad) return { bad };
    line[field] = value;
  }
  return line;
}

/** The line a person set, when `words` are that line in any order of its model and effort, or null. Its words are the
 *  person's own as they wrote them, and only a checked model or effort is added: the request's order could make a
 *  wrapper run something else (`npx --model <package> <the engine's>`). In auto mode the engine's own flag for it may
 *  be there or not: the app adds it anyway. */
function personsLine(words: readonly string[], line: Line, theirs: AgentLaunch, engine: AgentProvider, autoMode: boolean): string | null {
  const own = tokenizeCommand(theirs.command ?? '');
  const read = readLine(own, engine);
  const { bare } = engineWords(own, engine);
  if (own[0] !== words[0] || 'bad' in read || (bare && claudeMaySwallow(words))) return null;
  const auto = autoMode && !hasAutoModeStance(own, engine) ? tokenizeCommand(autoModeFlagForProvider(engine)) : [];
  if (!same(line.rest, read.rest) && !(auto.length > 0 && same(line.rest, [...read.rest, ...auto]))) return null;
  const model = line.model ?? read.model;
  const effort = line.effort ?? read.effort;
  if (model === read.model && effort === read.effort) return theirs.command!.trim();
  if (engine === 'claude' || engine === 'codex') {
    return joinLaunchLine([own[0], ...withChoice(own.slice(1), engine, { model, effort }, own[0])]);
  }
  // `custom` has no model flag of its own to look for.
  return engine === 'custom' ? joinLaunchLine([...own, '--model', model!]) : commandWithModel(theirs.command, model, engine);
}

const NAME_MAX = 80;

/** A name for a temp, from its request or from registry.json. The engine gets it in its first instructions, and
 *  Windows may start the engine through cmd.exe, which would run what follows a quote and an `&`. So it keeps
 *  letters and digits of any language, and the marks a name has. Empty when nothing is left. */
export function plainName(name: unknown): string {
  if (typeof name !== 'string') return '';
  const clean = name.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\p{Extended_Pictographic} .,_'()+#@:/\u200c\u200d・、。（）「」-]|(?![\u200c\u200d])\p{Default_Ignorable_Code_Point}/gu, ' ').replace(/ +/g, ' ').trim();
  return /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(clean) ? [...clean].slice(0, NAME_MAX).join('').trim() : '';
}

/** Check what a request names. `theirs`: lines a person set. */
export function vetTempRequest(
  request: TempFields,
  o: { theirs: readonly AgentLaunch[]; autoMode: boolean; platform?: string }
): VettedTemp {
  const text: Partial<Record<keyof TempFields, string>> = {};
  for (const field of ['command', 'provider', 'model', 'effort'] as const) {
    const value = request[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') return no(`"${field}" must be text`);
    if (value.trim()) text[field] = value.trim();
  }
  for (const field of ['model', 'effort'] as const) {
    const value = text[field];
    const bad = value && !(field === 'model' && o.theirs.some((own) => own.model?.trim() === value)) && badWord(field, value);
    if (bad) return no(bad);
  }
  const asked = normalizeAgentProvider(text.provider);

  if (!text.command) {
    if (text.provider && (!asked || asked === 'custom')) return no(`"provider" must be an engine the app knows: ${IDS}`);
    return { ok: true, provider: asked };
  }

  const words = tokenizeCommand(text.command);
  const bin = words[0] ?? '';
  const engine = ENGINES.get(bin);
  const line = engine && readLine(words, engine);
  /** The engine with its model and effort alone, written again so that nothing is left of how the request wrote it. */
  const plain = (read: Line): VettedTemp => {
    const effort = read.effort === undefined ? [] : engine === 'codex' ? ['-c', `model_reasoning_effort=${read.effort}`] : ['--effort', read.effort];
    const clean = joinLaunchLine([bin, ...(read.model ? ['--model', read.model] : []), ...effort]);
    return clean === null ? no('its command line can\'t be written') : { ok: true, command: clean, provider: engine };
  };
  if (line && !('bad' in line) && line.rest.length === 0) return plain(line);

  for (const own of o.theirs) {
    if (!own.command?.trim()) continue;
    const inferred = inferAgentProvider(own.command, own.provider);
    // The default command may be a wrapper for Claude, and only a card says so.
    const runs = inferred === 'custom' && !own.provider && asked === 'claude' ? asked : inferred;
    const read = readLine(words, runs);
    // Word for word theirs: a model of theirs may be named in a way no agent's may.
    const verbatim = same(words, tokenizeCommand(own.command));
    const command = verbatim ? own.command.trim() : 'bad' in read ? null : personsLine(words, read, own, runs, o.autoMode);
    if (command === null) continue;
    return { ok: true, command, provider: runs === 'custom' && !own.provider ? undefined : runs };
  }

  if (!engine || !line) return no(`"command" must be the bare name of an engine the app knows (${NAMES}), and nothing else is started. Name one of those, or leave "command" out`);
  if ('bad' in line) return no(`on its command line, ${line.bad}`);
  // The app's own flag for auto mode, which it adds by itself.
  if (personsLine(words, line, { command: bin }, engine, o.autoMode) !== null) return plain(line);

  if (engine !== 'claude' && engine !== 'codex') {
    return no(`its command line has more than a model, and the human can only be asked about that for claude and codex. Send ${bin} with no other flags`);
  }
  const flags = joinLaunchLine(words);
  // The person has to see all of it, as it is.
  if (flags === null || !showsWhole(flags, LINE_MAX)) {
    return no(`its command line can't be shown whole to the human, who has to approve its flags. Leave them out, or keep the line under ${LINE_MAX} plain characters with no secrets in it`);
  }
  // The engine would take the model as that flag's value, and moving it would change what the rest means.
  if (engine === 'claude' && claudeMaySwallow(words)) {
    return no('on its command line, a flag before the model, the effort or "--" may take that as its own value. Leave the flags out, or put the model and effort first');
  }
  // Windows would read these as something else than what was shown.
  if ((o.platform ?? process.platform) === 'win32' && words.some((w) => /["%!]|\\$/.test(w))) {
    return no('its command line has a character (", %, ! or a \\ at the end of a word) that Windows can read as something else. Leave those flags out');
  }
  return { ok: true, command: flags, provider: engine, flags };
}
