/**
 * What the installed Claude Code or Codex can do here, read from what it says
 * about itself (#8). Pure: main/engineFeatures.ts runs the commands.
 *
 * An engine's own answer comes first: the options and commands in its help, and
 * Codex's `features list`. Where it says nothing, FALLBACK_SOURCES has the page a
 * rule came from and the version we checked it with. Anything else is 'unknown'.
 * No answer here may stop somebody using the engine's terminal.
 */
export const ENGINE_FEATURES = ['resume', 'background', 'computer', 'approvals', 'stop'] as const;
export type EngineFeature = typeof ENGINE_FEATURES[number];
export type FeatureEngine = 'claude' | 'codex';
export const FEATURE_ENGINES: readonly FeatureEngine[] = ['claude', 'codex'];

export type FeatureState = 'available' | 'needs-setup' | 'unavailable' | 'unknown';
/** Why, and so what to do about it. Each has a sentence in the locale files. */
export type FeatureReason = 'sign-in' | 'claude-computer' | 'os' | 'os-version' | 'not-offered' | 'turned-off' | 'undocumented' | 'no-answer';
export interface FeatureAnswer { state: FeatureState; reason?: FeatureReason }

export interface EngineFeatureReport {
  engine: FeatureEngine;
  installed: boolean;
  version: string | null;
  signedIn: EngineProbe['signedIn'];
  features: Record<EngineFeature, FeatureAnswer>;
}

/** What the engine printed. Null when a command failed or ran out of time. */
export interface EngineProbe {
  version: string | null;
  help: string | null;
  /** `codex features list`. */
  flags?: string | null;
  signedIn: 'signed-in' | 'signed-out' | 'unknown';
  platform: string;
  /** macOS's version, such as "15.6". */
  osVersion?: string;
}

/** Rules that come from a page and not from the engine. Check them at each release. */
export const FALLBACK_SOURCES: Record<FeatureEngine, { testedVersion: string; computer: string; background?: string }> = {
  claude: { testedVersion: '2.1.358', computer: 'https://code.claude.com/docs/en/computer-use' },
  codex: {
    testedVersion: '0.180.0',
    computer: 'https://learn.chatgpt.com/docs/computer-use',
    background: 'https://learn.chatgpt.com/docs/developer-commands?surface=cli'
  }
};

const yes: FeatureAnswer = { state: 'available' };
const no = (reason: FeatureReason): FeatureAnswer => ({ state: 'unavailable', reason });
const unknown = (reason: FeatureReason): FeatureAnswer => ({ state: 'unknown', reason });

export function readVersion(text: string | null): string | null {
  return text?.match(/\b\d+\.\d+\.\d+(?:-[\w.]+)?\b/)?.[0] ?? null;
}

/** Does the help define this option? A mention inside another option's text doesn't count. */
export function helpHasOption(help: string, option: string): boolean {
  return help.split(/\r?\n/).some((line) => {
    const defined = line.match(/^ {1,8}(-.*)$/)?.[1].split(/ {2,}/, 1)[0];
    return !!defined && defined.split(/[\s,=]+/).includes(option);
  });
}

/** Does the help list this command? */
export function helpHasCommand(help: string, command: string): boolean {
  const commands = help.split(/^Commands:\s*$/m)[1]?.split(/^\S/m)[0] ?? '';
  return commands.split(/\r?\n/).some((line) => line.match(/^ {1,4}([\w|-]+)/)?.[1].split('|').includes(command));
}

/** The flags in `codex features list`, without the ones it calls removed. */
export function readFlags(text: string): Map<string, boolean> {
  const flags = new Map<string, boolean>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^([a-z0-9_]+)\s+(.+?)\s+(true|false)$/);
    if (m && m[2] !== 'removed') flags.set(m[1], m[3] === 'true');
  }
  return flags;
}

function claudeComputer({ platform, osVersion }: EngineProbe): FeatureAnswer {
  if (platform !== 'darwin') return no('os');
  const major = Number.parseInt(osVersion ?? '', 10);
  if (!Number.isFinite(major)) return unknown('no-answer');
  // It's off until somebody turns it on in /mcp, and no command says whether they have.
  return major < 14 ? no('os-version') : { state: 'needs-setup', reason: 'claude-computer' };
}

function claudeFeatures(probe: EngineProbe): Record<EngineFeature, FeatureAnswer> {
  const { help } = probe;
  // Something that isn't a list of options says nothing about what's missing from it.
  const readable = !!help && helpHasOption(help, '--help');
  const offers = (option: string): FeatureAnswer => !readable ? unknown('no-answer') : helpHasOption(help, option) ? yes : no('not-offered');
  // Approvals and the stop button reach Claude through hooks, which --settings installs.
  const hooks = offers('--settings');
  return { resume: offers('--resume'), background: offers('--background'), computer: claudeComputer(probe), approvals: hooks, stop: hooks };
}

function codexFeatures({ help, flags: text, platform }: EngineProbe): Record<EngineFeature, FeatureAnswer> {
  const readable = !!help && helpHasOption(help, '--help');
  const flags = readFlags(text ?? '');
  const flag = (name: string): FeatureAnswer => !flags.has(name) ? unknown('no-answer') : flags.get(name) ? yes : no('turned-off');
  const hooks = flag('hooks');
  // The flag says the engine has it. The docs only cover the desktop app.
  const computer = platform === 'linux' ? no('os') : flags.get('computer_use') === false ? no('turned-off') : unknown('undocumented');
  return {
    resume: !readable ? unknown('no-answer') : helpHasCommand(help, 'resume') ? yes : no('not-offered'),
    // There's a shared background server, but nothing says a session outlives its terminal.
    background: unknown('undocumented'),
    computer, approvals: hooks, stop: hooks
  };
}

export function readEngineFeatures(engine: FeatureEngine, probe: EngineProbe): EngineFeatureReport {
  const features = engine === 'claude' ? claudeFeatures(probe) : codexFeatures(probe);
  if (probe.signedIn === 'signed-out') {
    for (const f of ENGINE_FEATURES) if (features[f].state === 'available') features[f] = { state: 'needs-setup', reason: 'sign-in' };
  }
  return { engine, installed: true, version: readVersion(probe.version), signedIn: probe.signedIn, features };
}

export function notInstalled(engine: FeatureEngine): EngineFeatureReport {
  const features = Object.fromEntries(ENGINE_FEATURES.map((f) => [f, unknown('no-answer')])) as Record<EngineFeature, FeatureAnswer>;
  return { engine, installed: false, version: null, signedIn: 'unknown', features };
}
