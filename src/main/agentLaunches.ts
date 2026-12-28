/**
 * What a person set each lasting agent to run on: `userData/agent-launches.json`.
 *
 * A clone starts on its source's model with no question (levelGate.ts), and the
 * source's card is in roster.json, which agents can write. So a card counts
 * only while it says what is kept here. `set` is called when a person hires an
 * agent or changes its engine in the window, `approve` when they say yes to a
 * line on the card over a held start, and nothing else writes here: nothing is
 * copied from roster.json, not even once for the agents of an older version.
 * Being in the file is what makes an agent a lasting one, whatever registry.json says.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { launchKey, type AgentLaunch } from '../shared/agentLaunch';
import { isTempAgentId } from '../shared/tempAgent';
import type { SavedCard } from './workerLaunch';

interface Kept extends AgentLaunch { root: string; id: string }

/** The orchestrator's id. It can't be cloned. */
export const GOD_ID = 'god';
const TEXT_MAX = 16 * 1024;

const isText = (v: unknown): boolean => v === undefined || (typeof v === 'string' && v.length <= TEXT_MAX);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isLaunch = (v: unknown): v is AgentLaunch => isRecord(v) && [v.command, v.provider, v.model].every(isText) && !!(v.command || v.model);
const isKept = (v: unknown): v is Kept => isLaunch(v) && typeof (v as Kept).root === 'string' && typeof (v as Kept).id === 'string';

export class AgentLaunches {
  private kept: Kept[] | null = null;

  constructor(private readonly deps: { file: () => string; root: () => string | null }) {}

  private load(): Kept[] {
    if (this.kept) return this.kept;
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(this.deps.file(), 'utf8')); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[levels] agent-launches.json could not be read, so it starts empty:', e instanceof Error ? e.message : e);
    }
    const agents = isRecord(raw) && Array.isArray(raw.agents) ? raw.agents : [];
    this.kept = agents.filter(isKept);
    return this.kept;
  }

  /** A person hired this agent on `launch`, or changed it to that. */
  set(id: unknown, launch: unknown): boolean {
    return typeof id === 'string' && id !== GOD_ID && !isTempAgentId(id) && this.approve(id, launch);
  }

  /** A person was shown this whole line and said yes to it for this agent, whoever that is (startGate.ts). */
  approve(id: string, launch: unknown): boolean {
    const root = this.deps.root();
    if (!root || !id || !isLaunch(launch)) return false;
    const { command, provider, model } = launch;
    const next = [...this.load().filter((k) => k.root !== root || k.id !== id), { root, id, command, provider, model }];
    const file = this.deps.file();
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, agents: next }, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      console.error('[levels] an agent\'s launch could not be saved:', e instanceof Error ? e.message : e);
      return false;
    }
    this.kept = next;
    return true;
  }

  /** What a person set this agent to run on, if they did. */
  of(id: string): AgentLaunch | undefined {
    return this.load().find((k) => k.root === this.deps.root() && k.id === id);
  }

  /** Does this card still run the program, model and effort a person set? */
  matches(id: string, card: SavedCard | null): boolean {
    const kept = this.of(id);
    if (!kept || !card) return false;
    const want = launchKey(kept);
    return want !== null && want === launchKey(card);
  }
}
