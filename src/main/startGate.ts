/**
 * What has to be a person's before an agent starts. The app starts agents
 * outside any sandbox, and what it starts them with comes from roster.json,
 * registry.json and the project's own files, which sandboxed agents can write.
 * So every start is checked here (core/spawnAgent.ts), whoever asked for it:
 *
 * - its command line is an engine the app knows with a model and an effort, or
 *   a line a person set (tempRequest.ts has the rules);
 * - its folder is in the office or one a person picked, because the sandbox
 *   lets the agent write there;
 * - for Claude Code, whatever the folder's own files would run (claudeSettings.ts)
 *   has been allowed as it is now. The folder is marked trusted only after that.
 *
 * Anything else holds the start: nothing runs, and a person is shown all of it.
 * An OK is kept where agents can't write: lines in agent-launches.json, folders
 * and files in start-oks.json.
 */
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { AgentSpawnOptions, SpawnResult } from '../core/spawnAgent';
import type { AgentLaunch } from '../shared/agentLaunch';
import { inferAgentProvider, normalizeAgentProvider, providerPreset, type AgentProvider } from '../shared/agentProvider';
import type { CodexFolderEntry, CodexHeldState, CodexWaitingFolder } from '../shared/codexFolders';
import { joinLaunchLine, tokenizeCommand } from '../shared/commandLine';
import { GOD_ID, type AgentLaunches } from './agentLaunches';
import { claudeRuns } from './claudeSettings';
import type { HarnessConfig } from './config';
import { plainName, vetTempRequest } from './tempRequest';

/** What a person has to say yes to before one start. */
export interface StartAsk {
  line?: AgentLaunch & { shown: string };
  folder?: string;
  /** Keys of what the folder's files run, and what to show for them. */
  keys: string[];
  files: CodexFolderEntry[];
}

interface Oks { folders: string[]; runs: string[] }
interface Held<O> { ask: StartAsk; opts: AgentSpawnOptions; owner: O | null }

export interface StartGateDeps<O> {
  file: () => string;
  launches: Pick<AgentLaunches, 'of' | 'approve'>;
  config: () => Pick<HarnessConfig, 'autoMode' | 'defaultCommand' | 'godCommand' | 'godProvider' | 'registeredRepos' | 'harnessHome'>;
  home: () => string;
  platform?: string;
  /** Show the card over this terminal, or (null) take it down. */
  show: (ptyId: string, owner: O | null, state: CodexHeldState | null) => void;
  /** Tell the person once that somebody waits. `card`: over their terminal, else in Settings. */
  tell: (agentId: string, name: string, card: boolean) => void;
  log: (event: Record<string, unknown>) => void;
}

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const real = (p: string): string | null => { try { return realpathSync.native(p); } catch { return null; } };
const inside = (p: string, root: string): boolean => {
  const r = relative(root, p);
  return r === '' || (!isAbsolute(r) && r !== '..' && !r.startsWith(`..${sep}`));
};

/** Is this another agent's terminal? An agent's is called after it, and a card, which agents can write, names it. */
export const othersTerminal = (id: string, agent: string | undefined): boolean =>
  agent !== undefined && id.startsWith('pty-') && id !== `pty-${agent}`;

/** Text as it is, with whatever can't be seen written out. */
export const visible = (text: string): string =>
  text.replace(/(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** What a window may ask to start. Everything else in the options is main's own to set. */
export function windowStart(opts: AgentSpawnOptions): AgentSpawnOptions {
  const { id, cwd, command, provider, args, cols, rows, hive, isolate, resume, requireResume, resumeSessionId } = opts;
  return {
    id, cwd, command, provider, args: texts(args), cols, rows, hive, isolate, resume, requireResume, resumeSessionId
  };
}

export class StartGate<O> {
  private oks: Oks | null = null;
  private held = new Map<string, Held<O>>();
  /** Starts with no card: a temp, a hire by voice. By what they ask. */
  private waits = new Map<string, StartAsk & { agent: string; name: string }>();

  constructor(private readonly d: StartGateDeps<O>) {}

  /** What this start needs a yes for, or null. A line that passes is put on `opts` as it was checked. */
  probe(opts: AgentSpawnOptions): StartAsk | null {
    // Windows may start the engine through cmd.exe, and the name is in its first instructions.
    if (opts.hive && (this.d.platform ?? process.platform) === 'win32') opts.hive = { ...opts.hive, name: plainName(opts.hive.name) || opts.hive.id };
    const line = opts.vetted ? undefined : this.line(opts);
    const folder = this.unknownFolder(opts.cwd);
    const provider = inferAgentProvider(opts.command, line?.provider ?? opts.provider ?? opts.hive?.provider);
    const found = provider === 'claude' ? claudeRuns(opts.cwd, this.d.home()).filter((f) => !this.load().runs.includes(f.key)) : [];
    if (!line && !folder && !found.length) return null;
    const files: CodexFolderEntry[] = [];
    for (const f of found) {
      const [folder, file] = [visible(f.folder), visible(f.file)];
      let entry = files.find((e) => e.folder === folder);
      if (!entry) files.push(entry = { folder, files: [], more: 0, runs: {} });
      if (!entry.files.includes(file)) entry.files.push(file);
      (entry.runs![file] ??= []).push(...f.runs.map(visible));
    }
    return { ...(line ? { line } : {}), ...(folder ? { folder } : {}), keys: found.map((f) => f.key), files };
  }

  private line(opts: AgentSpawnOptions): StartAsk['line'] {
    const words = [opts.command, ...(opts.args ?? [])];
    const agent = opts.hive?.id ?? opts.id;
    const ok = this.vet(agent, words, opts.provider ?? opts.hive?.provider);
    if (ok) {
      [opts.command, ...opts.args] = tokenizeCommand(ok.command);
      if (ok.provider) {
        opts.provider = ok.provider;
        if (opts.hive) opts.hive = { ...opts.hive, provider: ok.provider };
      }
      opts.vetted = true;
      return undefined;
    }
    const command = joinLaunchLine(words) ?? undefined;
    // An engine the app knows is that engine, whatever the card says. For any other program the person sees what it says,
    // as only Claude Code and Codex get a sandbox.
    const known = inferAgentProvider(opts.command);
    const provider = known === 'custom' ? normalizeAgentProvider(opts.provider ?? opts.hive?.provider) ?? known : known;
    return { command, provider, shown: visible(command ?? words.join(' ')) };
  }

  /** The line as it may run for this agent, or null when nobody has said yes to it. */
  private vet(agent: string, words: readonly string[], provider: unknown): { command: string; provider?: AgentProvider } | null {
    const command = joinLaunchLine([...words]);
    if (command === null) return null;
    const c = this.d.config();
    const theirs = [
      this.d.launches.of(agent),
      agent === GOD_ID ? { command: c.godCommand, provider: c.godProvider ?? (inferAgentProvider(c.godCommand) === 'custom' ? 'claude' : undefined) } : undefined,
      // The default command is Claude Code's, through a wrapper or not.
      { command: c.defaultCommand, provider: inferAgentProvider(c.defaultCommand) === 'custom' ? 'claude' : undefined }
    ].filter((l): l is AgentLaunch => !!l?.command);
    // With auto mode off, the app's own flag for it is taken off a line nobody set, so an agent hired while it was on
    // starts by asking first.
    for (const autoMode of c.autoMode ? [true] : [false, true]) {
      const v = vetTempRequest({ command, provider }, { theirs, autoMode, platform: this.d.platform });
      // A line kept with no engine would start as whatever the card says.
      if (v.ok && !v.flags && v.command && v.provider) return { command: v.command, provider: v.provider };
    }
    return null;
  }

  /** Would this agent start on this line with no question? */
  passes(agent: string, line: string, provider?: unknown): boolean {
    return this.vet(agent, tokenizeCommand(line), provider) !== null;
  }

  /** The folder with its links followed, when it is neither the office's nor one a person picked. */
  private unknownFolder(cwd: string): string | undefined {
    const at = real(cwd);
    // Not there: the start says so itself.
    if (!at) return undefined;
    const c = this.d.config();
    const known = [c.harnessHome, ...texts(c.registeredRepos), ...this.load().folders, ...this.trustedByClaude()]
      .map((p) => (typeof p === 'string' && p ? real(p) : null));
    return known.some((k) => k !== null && inside(at, k)) ? undefined : at;
  }

  /** Folders Claude Code already trusts: a person's, or an agent's from before this check. The home folder is not one. */
  private trustedByClaude(): string[] {
    const home = real(this.d.home());
    try {
      const { projects } = JSON.parse(readFileSync(join(this.d.home(), '.claude.json'), 'utf8')) as { projects?: Record<string, { hasTrustDialogAccepted?: unknown }> };
      return Object.keys(projects ?? {}).filter((p) => {
        const at = projects![p]?.hasTrustDialogAccepted === true && isAbsolute(p) ? real(p) : null;
        return at !== null && home !== null && !inside(home, at);
      });
    } catch { return []; }
  }

  /** Hold this start: nothing runs until a person says yes. With no card, whoever asked starts it again after that. */
  hold(ask: StartAsk, opts: AgentSpawnOptions, owner: O | null, card: boolean): SpawnResult {
    const agent = opts.hive?.id ?? opts.id;
    const name = plainName(opts.hive?.name) || agent;
    if (card && (othersTerminal(opts.id, opts.hive?.id) || (this.held.has(opts.id) && this.agentOf(this.held.get(opts.id)!) !== agent))) {
      this.d.log({ kind: 'start-refused', agent, terminal: opts.id, line: ask.line?.shown });
      return { ok: false, error: `${name} hasn't started. Its card names another agent's terminal.` };
    }
    const id = card ? opts.id : this.keyOf(ask, agent);
    const before = card ? this.held.get(id)?.ask : this.waits.get(id);
    const same = !!before && this.keyOf(before, agent) === this.keyOf(ask, agent);
    if (card) this.held.set(id, { ask, opts, owner });
    else this.waits.set(id, { ...ask, agent, name });
    if (card) this.d.show(id, owner, this.stateOf(ask, agent));
    // Mail wakes an agent again every few seconds.
    if (!same) {
      this.d.log({ kind: 'start-held', agent, line: ask.line?.shown, folder: ask.folder, files: ask.files.flatMap((f) => f.files.map((n) => join(f.folder, n))) });
      this.d.tell(agent, name, card);
    }
    return {
      ok: false,
      error: card
        ? `${name} hasn't started. It waits for your OK on its terminal.`
        : `${name} hasn't started. ${this.why(ask)}. It waits for the person's OK in Settings, Agents & Models; start the agent again after that.`,
      codexFolders: [ask.folder ?? ask.files[0]?.folder ?? opts.cwd]
    };
  }

  private why(ask: StartAsk): string {
    return [
      ask.line ? `Nobody has set its command line (${ask.line.shown})` : '',
      ask.folder ? `${visible(ask.folder)} isn't a folder the person has picked` : '',
      ask.files.length ? `Claude Code would run what's in ${ask.files.flatMap((f) => f.files.map((n) => join(f.folder, n))).join(', ')}` : ''
    ].filter(Boolean).join('. ');
  }

  private stateOf(ask: StartAsk, agent: string): CodexHeldState {
    return {
      key: this.keyOf(ask, agent),
      folders: ask.files,
      start: {
        ...(ask.line ? { line: ask.line.shown, engine: providerPreset(ask.line.provider as AgentProvider).label } : {}),
        ...(ask.folder ? { folder: visible(ask.folder) } : {})
      }
    };
  }

  /** What a yes is for: everything asked, and for a line whose it is. */
  private keyOf = (ask: StartAsk, agent: string): string =>
    `start:${JSON.stringify([ask.line && [agent, ask.line.command, ask.line.shown, ask.line.provider], ask.folder, ask.keys])}`;

  private agentOf = (h: Held<O>): string => h.opts.hive?.id ?? h.opts.id;

  state(id: string): CodexHeldState | null {
    const h = this.held.get(id);
    return h ? this.stateOf(h.ask, this.agentOf(h)) : null;
  }

  /** Is this agent held? Its mail needn't wake it again. */
  holds(agent: string): boolean {
    return [...this.held.values()].some((h) => this.agentOf(h) === agent);
  }

  /** Drop a hold: stopped, started, or its line was picked again. */
  end(id: string): void {
    const h = this.held.get(id);
    if (!h) return;
    this.held.delete(id);
    this.d.show(id, h.owner, null);
  }

  endFor(agent: string): void {
    for (const [id, h] of [...this.held]) if (this.agentOf(h) === agent) this.end(id);
  }

  /** The person said yes to the card with this key. The start to run now; it is checked again. Null when it isn't what
   *  is asked any more, and the card then shows what is. */
  allow(id: string, key: unknown): { opts: AgentSpawnOptions; owner: O | null } | null {
    const h = this.held.get(id);
    if (!h) return null;
    const state = this.stateOf(h.ask, this.agentOf(h));
    if (state.key !== key) { this.d.show(id, h.owner, state); return null; }
    this.end(id);
    this.keep(h.ask, this.agentOf(h));
    return { opts: { ...h.opts, ...(h.ask.line ? { vetted: true, provider: h.ask.line.provider as AgentProvider } : {}) }, owner: h.owner };
  }

  waiting(): CodexWaitingFolder[] {
    return [...this.waits].map(([folder, w]) => ({ folder, loads: w.files, start: { ...this.stateOf(w, w.agent).start, agent: w.name } }));
  }

  allowWaiting(key: string): boolean {
    const w = this.waits.get(key);
    if (!w) return false;
    this.waits.delete(key);
    this.keep(w, w.agent);
    return true;
  }

  private keep(ask: StartAsk, agent: string): void {
    const oks = this.load();
    if (ask.line?.command) this.d.launches.approve(agent, { command: ask.line.command, provider: ask.line.provider });
    this.save({ folders: ask.folder ? [...oks.folders, ask.folder] : oks.folders, runs: [...oks.runs, ...ask.keys] });
    this.d.log({ kind: 'start-allowed', agent, line: ask.line?.shown, folder: ask.folder, files: ask.files.flatMap((f) => f.files.map((n) => join(f.folder, n))) });
  }

  /** A person picked this folder in the window. */
  pickedFolder(folder: unknown): void {
    const at = typeof folder === 'string' && isAbsolute(folder) ? real(folder) : null;
    if (at) this.save({ ...this.load(), folders: [...this.load().folders, at] });
  }

  private load(): Oks {
    if (this.oks) return this.oks;
    let raw: { folders?: unknown; runs?: unknown } | null = null;
    try { raw = JSON.parse(readFileSync(this.d.file(), 'utf8')); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[start] start-oks.json could not be read, so it starts empty:', e instanceof Error ? e.message : e);
    }
    return (this.oks = { folders: texts(raw?.folders), runs: texts(raw?.runs) });
  }

  /** Kept for this run even when the file can't be written. */
  private save(next: Oks): void {
    this.oks = { folders: [...new Set(next.folders)], runs: [...new Set(next.runs)] };
    const file = this.d.file();
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, ...this.oks }, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (e) { console.error('[start] an OK could not be saved:', e instanceof Error ? e.message : e); }
  }
}
