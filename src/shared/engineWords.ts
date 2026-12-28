/**
 * Where an engine's own words start on a command line. A person's line may
 * start the engine through another program (`npx <package>`, `python3 -m tool
 * claude`), whose `-m`, `-c` or `-p` is not the engine's. Taking such a word
 * off, or putting one in front of it, can make that program run something else.
 *
 * So on a line like that none of the person's words are removed or moved, and
 * a model or an effort only goes after them (at `engineEnd`). The one exception is
 * an exact `--model` or `--effort` after the engine's name.
 */
import { providerPreset, type AgentProvider } from './agentProvider';

export interface EngineWords {
  /** The program is the engine itself. */
  bare: boolean;
  /** The line names the engine. */
  named: boolean;
  /** The first word that is the engine's, counting the program as 0. Past the end when the line doesn't name it. */
  from: number;
  /** The engine's name is certain to be what a package runner starts, so a `--` after it is the engine's. */
  runner?: true;
}

const RUNNERS = /^(npx|bunx|pnpx)$/;
const PACKAGES: Partial<Record<AgentProvider, RegExp>> = {
  claude: /^@anthropic-ai\/claude-code(@[\w.^~-]+)?$/, codex: /^@openai\/codex(@[\w.^~-]+)?$/
};
const ALSO: Partial<Record<AgentProvider, string>> = { claude: 'claude-code', antigravity: 'antigravity', cursor: 'agent' };
const YES = new Set(['-y', '--yes']);

const leaf = (word: string): string => (word.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();

export function engineWords(words: readonly string[], provider: AgentProvider): EngineWords {
  const name = providerPreset(provider).defaultCommand;
  if (!name) return { bare: false, named: false, from: words.length };
  const names = [name, ALSO[provider]];
  const bin = leaf(words[0] ?? '');
  if (names.includes(bin)) return { bare: true, named: true, from: 1 };
  if (new RegExp(`(^|[-_.])${name}([-_.]|$)`).test(bin)) return { bare: false, named: true, from: 1 };
  if (RUNNERS.test(bin)) {
    const at = words.findIndex((w, i) => i > 0 && !YES.has(w));
    if (at > 0 && PACKAGES[provider]?.test(words[at])) return { bare: false, named: true, from: at + 1, runner: true };
  }
  // After an option, the name may only be its value.
  const at = words.findIndex((w, i) => i > 0 && names.includes(leaf(w).replace(/@.*$/, ''))
    && (!words[i - 1].startsWith('-') || words[i - 1] === '--' || YES.has(words[i - 1])));
  return at < 0 ? { bare: false, named: false, from: words.length } : { bare: false, named: true, from: at + 1 };
}

/** Is this program the engine itself? Only then may it be given a word such as `resume`, `login` or `stop`: a wrapper
 *  such as python3 would run a file of that name. */
export const runsEngine = (command: string, provider: AgentProvider): boolean => engineWords([command.trim()], provider).bare;

/** Where the engine's flags end: at its `--`. On most wrappers a `--` may be the wrapper's, and a model that the app
 *  added comes after it, so there it's the end of the line. */
export function engineEnd(words: readonly string[], e: EngineWords): number {
  const end = e.bare || e.runner ? words.indexOf('--', e.from) : -1;
  return end < 0 ? words.length : end;
}

/** Is the word at `at` one the engine reads? An exact long flag counts anywhere on a line that doesn't name the engine. */
export const isEngines = (word: string, at: number, e: EngineWords): boolean =>
  at >= e.from || (!e.named && /^--(?!config(=|$))/.test(word));

/** May an exact flag at `at` come off a wrapper's line? Not after a `--`, nor when the word before it may take it as its value. */
export const mayReplace = (words: readonly string[], at: number, e: EngineWords, takesNone: (option: string) => boolean = () => false): boolean => {
  const before = words[at - 1] ?? '';
  return e.named && at >= e.from && !words.slice(e.from, at).includes('--') && (at === e.from || !before.startsWith('-') || before.includes('=') || takesNone(before));
};
