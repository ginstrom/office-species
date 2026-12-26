/**
 * The commands agents have running, so that none of them goes on unseen after
 * the app has died.
 *
 * Codex gives each command a process group of its own. When the app is killed
 * the agent goes with its terminal and the command doesn't: it is handed to
 * init, still publishing or deleting, while its job says it was cut off. By
 * then nothing links it to the agent, so the link is written down while the
 * agent is alive: during a turn that uses tools, one async `ps` every few
 * seconds records everything below it.
 *
 * At launch, what was recorded is stopped. The same rule as staleAgents.ts
 * holds: only a process with the number AND the start time AND the command we
 * recorded. A process whose agent had ended before the app did may have been
 * left on purpose, a dev server say, so that one is only reported
 * (`leftover`), and so is anything that couldn't be stopped or looked up. So is
 * one that kept its number and start time but has another name: a shell that
 * ran its last command in place of itself, almost always, but that isn't proof.
 *
 * A command that started less than FIRST_LOOK_MS (or, later in a turn,
 * LOOK_EVERY_MS) before the app was killed may not have been recorded.
 *
 * Windows: there's no `ps`, so nothing is recorded, stopped or reported.
 */
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isAlive } from './procKill';

export interface Identity { pid: number; startedAt: string; command: string }
export interface Proc extends Identity { ppid: number; pgid: number }
export interface CommandRow extends Identity {
  agent: string;
  /** The process of the agent, or of its Codex daemon, that it was under. */
  root: number;
  /** Its agent ended first, it changed its name, or it couldn't be stopped: tell the person, and leave it be. */
  left?: true;
}

const FIRST_LOOK_MS = 500;
const LOOK_EVERY_MS = 3_000;
/** What the CLIs get at quit to stop their own commands. */
const QUIT_GRACE_MS = 500;
const PS = ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,comm='];
/** In the C locale `lstart` is always five words. */
const psOptions = () => ({ timeout: 2_000, encoding: 'utf8' as const, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } });

/** Every process there is. One that has ended and is only waiting to be noticed is not. */
export function parseProcesses(stdout: string): Proc[] {
  const out: Proc[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(\S.*?)\s*$/.exec(line);
    if (m && !m[4].startsWith('Z')) out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), startedAt: m[5].replace(/\s+/g, ' '), command: m[6] });
  }
  return out;
}

/** Null when they can't be read, which is never the same as "there are none". */
export function readProcesses(): Promise<Proc[] | null> {
  if (process.platform === 'win32') return Promise.resolve(null);
  return new Promise((done) => {
    try { execFile('ps', PS, psOptions(), (error, stdout) => done(error ? null : parseProcesses(stdout))); } catch { done(null); }
  });
}
function readProcessesNow(): Proc[] | null {
  if (process.platform === 'win32') return null;
  const r = spawnSync('ps', PS, psOptions());
  return r.error || r.status !== 0 ? null : parseProcesses(r.stdout);
}

export interface Processes {
  read: () => Promise<Proc[] | null>;
  signal: (pid: number, signal: NodeJS.Signals) => void;
  alive: (pid: number) => boolean;
  wait: (ms: number) => Promise<void>;
}
export const theProcesses: Processes = {
  read: readProcesses,
  signal: (pid, signal) => { try { process.kill(pid, signal); } catch { /* gone */ } },
  alive: isAlive,
  wait: (ms) => new Promise((done) => setTimeout(done, ms))
};

const same = (a: Identity, b: Identity | undefined): boolean => !!b && a.pid === b.pid && a.startedAt === b.startedAt && a.command === b.command;
/** The number and the time only. A shell that runs its last command in place of itself changes its name,
 *  so this is enough to report a process, or to go on with one that is being stopped, but not to pick one to stop. */
const started = (a: Identity, b: Identity | undefined): boolean => !!b && a.pid === b.pid && a.startedAt === b.startedAt;

/** A process that a Codex pid file names. The file outlives the process, so its number may be anybody's. */
export interface RecordedCodex { pid: number; startedAt: string }
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The same process Codex recorded: same start time, and still `codex`. */
export function isRecordedCodex(rec: RecordedCodex, live: { startedAt: string; command: string } | undefined): boolean {
  if (!live) return false;
  const cmd = live.command.split(/[\\/]/).pop() ?? '';
  return cmd === 'codex' && squash(live.startedAt) === squash(rec.startedAt);
}

/** These, everything below them, and the groups any of them leads. Parents come first. */
export function treeOf(all: readonly Proc[], roots: readonly Proc[]): Proc[] {
  const inside = new Map(roots.map((p) => [p.pid, p]));
  for (let size = -1; size !== inside.size;) {
    size = inside.size;
    for (const p of all) if (p.pid > 1 && p.pid !== process.pid && !inside.has(p.pid) && (inside.has(p.ppid) || inside.has(p.pgid))) inside.set(p.pid, p);
  }
  return [...inside.values()];
}

/**
 * Stop these processes and everything below them. Each is held still first:
 * killing only a shell's child lets the shell go on to its next command.
 * `left` is what is still there, what couldn't be looked up, and what has
 * changed its name, which is left alone.
 */
export async function stopProcesses(want: readonly Identity[], sys: Processes = theProcesses): Promise<{ stopped: number[]; left: Identity[] }> {
  if (!want.length) return { stopped: [], left: [] };
  const held = new Map<number, Proc>();
  let renamed: Identity[] = [];
  for (let pass = 0; pass < 20; pass++) {
    const all = await sys.read();
    if (!all) {
      if (!pass) return { stopped: [], left: want.filter((p) => sys.alive(p.pid)) };
      break;
    }
    if (!pass) renamed = want.filter((w) => all.some((p) => started(w, p) && !same(w, p)));
    const found = treeOf(all, all.filter((p) => want.some((w) => same(w, p)) || started(p, held.get(p.pid)))).filter((p) => !held.has(p.pid));
    if (!found.length) break;
    for (const p of found) { held.set(p.pid, p); sys.signal(p.pid, 'SIGSTOP'); }
  }
  for (const pid of held.keys()) sys.signal(pid, 'SIGKILL');
  let left: Identity[] = [...held.values()];
  for (let tries = 0; left.length && tries < 20; tries++) {
    if (tries) await sys.wait(50);
    const now = new Map((await sys.read())?.map((p) => [p.pid, p]) ?? left.filter((p) => sys.alive(p.pid)).map((p) => [p.pid, p] as const));
    left = left.filter((p) => started(p, now.get(p.pid)));
  }
  const still = new Set(left.map((p) => p.pid));
  return { stopped: [...held.keys()].filter((pid) => !still.has(pid)), left: [...left, ...renamed.filter((p) => !held.has(p.pid))] };
}

const TURN_ENDS = new Set(['Stop', 'StopFailure', 'SessionEnd']);

export class AgentCommands {
  private rows: CommandRow[];
  private busy = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** One thing at a time: a look must not write over what the launch sweep still has to stop. */
  private doing: Promise<unknown> = Promise.resolve();
  private saved = '';
  /** Set by `quit`. From then on the agents are going, so a look would take their commands for left ones. */
  private quitting = false;

  constructor(private readonly file: string, private readonly deps: {
    /** The processes of each agent that is running: its CLI, and what the pid files of its Codex daemon say. */
    roots: () => Map<string, (number | RecordedCodex)[]>;
    sys?: Processes;
    log?: (msg: string, detail?: unknown) => void;
    every?: number;
  }) {
    this.rows = this.load();
  }

  private get sys(): Processes { return this.deps.sys ?? theProcesses; }
  recorded(): readonly CommandRow[] { return this.rows; }

  /** An agent's hook. From the first tool to the end of the turn there may be a command running. */
  noteHook(agent: string | undefined, event: string): void {
    if (!agent || process.platform === 'win32') return;
    if (event === 'PreToolUse') this.busy.add(agent);
    // Looked at once more, so what it no longer runs is forgotten.
    else if (!TURN_ENDS.has(event) || !this.busy.delete(agent)) return;
    this.look();
  }

  /** Look soon: a tool has started, or an agent has ended. */
  look(): void {
    if (process.platform !== 'win32') this.arm(Math.min(FIRST_LOOK_MS, this.deps.every ?? FIRST_LOOK_MS));
  }

  private arm(ms: number): void {
    if (this.timer || this.quitting) return;
    this.timer = setTimeout(() => {
      void this.scan().finally(() => {
        this.timer = null;
        const running = this.deps.roots();
        for (const agent of this.busy) if (!running.has(agent)) this.busy.delete(agent);
        if (this.busy.size) this.arm(this.deps.every ?? LOOK_EVERY_MS);
      });
    }, ms);
    this.timer.unref?.();
  }

  private next<T>(work: () => Promise<T>): Promise<T> {
    const run = this.doing.then(work);
    this.doing = run.catch((e) => { this.deps.log?.('[agent-commands]', e); });
    return run;
  }

  /** Write down what every agent has running now. */
  scan(): Promise<void> {
    return this.next(async () => {
      const all = await this.sys.read();
      if (all && !this.quitting) this.note(all);
    });
  }

  private note(all: readonly Proc[]): void {
    const now = new Map(all.map((p) => [p.pid, p]));
    const rows: CommandRow[] = [];
    const tops: { agent: string; top: Proc }[] = [];
    for (const [agent, roots] of this.deps.roots()) for (const root of roots) {
      const top = now.get(typeof root === 'number' ? root : root.pid);
      if (top && (typeof root === 'number' || isRecordedCodex(root, top))) tops.push({ agent, top });
    }
    const live = new Set(tops.map(({ top }) => top.pid));
    for (const { agent, top } of tops) {
      for (const { pid, startedAt, command } of treeOf(all, [top])) if (!live.has(pid)) rows.push({ agent, root: top.pid, pid, startedAt, command });
    }
    // No longer under an agent that is still here: it was set going on its own, and it isn't the agent's any more.
    // Under one that has ended: nobody can say, so it's kept to be reported.
    const known = new Set(rows.map((r) => r.pid));
    for (const r of this.rows) if (!known.has(r.pid) && !(live.has(r.root) && !r.left) && started(r, now.get(r.pid))) rows.push({ ...r, left: true });
    this.rows = rows;
    this.save();
  }

  /** At launch: stop what an earlier run left. Anybody who asks for `leftover` waits for this. */
  sweep(): Promise<void> { return this.next(() => this.stopOurs('launch')); }

  private async stopOurs(when: string): Promise<void> {
    const ours = this.rows.filter((r) => !r.left);
    if (!ours.length) return;
    const { stopped, left } = await stopProcesses(ours, this.sys);
    const still = new Set(left.map((p) => p.pid));
    // `quit` may have written down more while this was going on.
    this.rows = this.rows.flatMap((r) => (!ours.some((o) => started(o, r)) ? [r] : still.has(r.pid) ? [{ ...r, left: true as const }] : []));
    this.save();
    if (stopped.length || left.length) this.deps.log?.(`[agent-commands] ${when}`, { stopped, left: [...still] });
  }

  /**
   * At quit, called just BEFORE the agents are stopped: once they have gone,
   * nothing leads to their commands. What there's no time to try is stopped at
   * the next launch. What was tried and wouldn't stop is only reported then.
   */
  quit(): Promise<void> {
    this.quitting = true;
    if (this.timer) clearTimeout(this.timer);
    this.busy.clear();
    const all = this.rows.length || this.deps.roots().size ? readProcessesNow() : null;
    if (all) this.note(all);
    return this.next(async () => { await this.sys.wait(QUIT_GRACE_MS); await this.stopOurs('quit'); });
  }

  /** A command of this agent's that is still there and wasn't stopped, or null. */
  async leftover(agent: string): Promise<number | null> {
    await this.doing;
    const mine = this.rows.filter((r) => r.left && r.agent === agent);
    if (!mine.length) return null;
    const all = await this.sys.read();
    return mine.find((r) => (all ? all.some((p) => started(r, p)) : this.sys.alive(r.pid)))?.pid ?? null;
  }

  private load(): CommandRow[] {
    try {
      const rows: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      return Array.isArray(rows) ? rows.filter((r): r is CommandRow => !!r && Number.isInteger(r.pid) && r.pid > 1
        && Number.isInteger(r.root) && [r.agent, r.startedAt, r.command].every((v) => typeof v === 'string' && v)) : [];
    } catch { return []; }
  }

  private save(): void {
    const text = JSON.stringify(this.rows);
    if (text === this.saved) return;
    try {
      writeFileSync(`${this.file}.tmp`, text);
      renameSync(`${this.file}.tmp`, this.file);
      this.saved = text;
    } catch (e) { this.deps.log?.('[agent-commands] not saved', e); }
  }
}
