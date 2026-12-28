/**
 * What a phone is shown of the office (phone-07): a snapshot, and the numbered
 * updates after it.
 *
 * Built field by field, so something new in the hive doesn't leak by default.
 * No Electron.
 */
import { createHash } from 'node:crypto';
import type { Attention } from '../../core/attention';
import { inferAgentProvider } from '../../shared/agentProvider';
import type { Need } from '../../shared/attention';
import { ENGINE_FEATURES, type EngineFeatureReport } from '../../shared/engineFeatures';
import { jobLink, jobTitle, type Job, type JobEvent } from '../../shared/jobs';
import { stageOf } from '../../shared/jobShow';
import type { Change, Permission, PhoneAgent, PhoneApproval, PhoneControl, PhoneJob, PhoneSnapshot } from '../../shared/phone/protocol';
import { redactSecrets as clean } from '../../shared/redactSecrets';
import type { Registry, RegistryAgent } from '../hive';
import type { ControlRegistry } from '../control';
import { phoneQuestions } from './viewQuestions';

/** What this reads of a held request (phone-13's `Held`, contract P10). */
export interface HeldRequest {
  id: string; digest: string; agent: string; helper?: string; engine: 'claude' | 'codex';
  cwd: string; tool: string; input: unknown; reason?: string; at: number; until: number;
}

export interface OfficeViewDeps {
  office(): PhoneSnapshot['office'];
  /** Every job: `JobHistory.all()`. */
  jobs(): readonly Job[];
  /** `JobHistory.turn()`. */
  turn?(): string | undefined;
  /** `JobHistory.behind()`. */
  behind?(): Record<string, { job: string; agent: string }>;
  /** phone-12's `CommandGate.sentBy`. */
  sentBy?(mail: string): { device: string; id: string } | undefined;
  /** The board's cards: `hive.tasks().tasks`. */
  cards(): readonly unknown[];
  /** `hive.registry()`. */
  registry(): Registry;
  /** The window's own record of an agent (`savedCardOf`), where this computer keeps its character. */
  card?(agentId: string): { character?: string } | null | undefined;
  /** The agent's terminal, while its process runs: `ptyManager`'s ID and `info(id).startedAt`. */
  terminal(agentId: string): { id: string; startedAt: number } | undefined;
  attention: Pick<Attention, 'now' | 'onChange'>;
  controls: Pick<ControlRegistry, 'snapshot' | 'onChange'>;
  /** phone-13's `ApprovalDesk`. */
  approvals?: { list(): readonly HeldRequest[]; onChange(cb: () => void): () => void };
  /** `probeEngineFeatures`. It runs a few commands, so it's asked seldom. */
  probeFeatures(): Promise<EngineFeatureReport[]>;
  now?(): number;
  /** Calls `cb` once, `ms` from now. */
  later?(cb: () => void, ms: number): void;
  log?(line: string): void;
}

export interface PhoneUpdate { n: number; change: Change }
/** What changed for one connected phone, numbered from what it was last sent. Send all of it. */
export type ChangesFor = (device: string, can: readonly Permission[]) => PhoneUpdate[];

export interface OfficeView {
  /** For a `welcome`. It starts this phone's numbering again. */
  snapshotFor(device: string, can: readonly Permission[]): { n: number; snapshot: PhoneSnapshot };
  /** `cb` hears of each burst of changes, and takes each connected phone's version of it. */
  onChange(cb: (changesFor: ChangesFor) => void): () => void;
  /** Something that doesn't announce itself may have changed: cards, jobs, the roster, a terminal, the office's name. */
  refresh(): void;
  /** What the engines can do, as last asked: a command goes by the same answer the phone was shown. */
  features(): PhoneSnapshot['features'];
  close(): void;
}

/** Changes are gathered this long, so a burst goes out once. */
const BURST_MS = 100;
/** The least time between two looks at what the engines can do. */
const PROBE_EVERY_MS = 10 * 60_000;

/** Which run of an agent's terminal a command was meant for. */
export const startOf = (terminalId: string, startedAt: number): string =>
  createHash('sha256').update(`${terminalId}\n${startedAt}`).digest('base64url').slice(0, 16);

/** A snapshot as the changes that would make it, by what each one replaces. */
function parts(s: PhoneSnapshot): Map<string, Change> {
  return new Map<string, Change>([
    ['office', { office: s.office }],
    ['needs', { needs: s.needs, people: s.people }],
    ['questions', { questions: s.questions }],
    ['approvals', { approvals: s.approvals }],
    ['agents', { agents: s.agents }],
    ['controls', { controls: s.controls }],
    ['features', { features: s.features }],
    ...s.jobs.map((job): [string, Change] => [`job:${job.id}`, { job }])
  ]);
}

/** Compared as it would be sent. */
const written = (changes: Map<string, Change>): Map<string, string> =>
  new Map([...changes].map(([key, change]) => [key, JSON.stringify(change)]));

/** Whichever of these fields are there, the text ones without secrets. */
const said = <K extends string>(from: Partial<Record<K, string>>, ...keys: K[]): Partial<Record<K, string>> =>
  Object.fromEntries(keys.flatMap((k) => (from[k] ? [[k, clean(from[k])]] : []))) as Partial<Record<K, string>>;

function phoneLink(link: unknown): string | undefined {
  const at = jobLink(link);
  // `~/` means something only on the computer.
  return at && !at.startsWith('~') ? at : undefined;
}

const phoneEvent = (e: JobEvent): JobEvent => ({
  seq: e.seq, at: e.at, job: e.job, kind: e.kind,
  ...said(e, 'piece', 'agent', 'from'),
  ...(e.attempt !== undefined ? { attempt: e.attempt } : {})
});

function phoneJob(job: Job): PhoneJob {
  const link = phoneLink(job.link);
  return {
    id: job.id,
    title: clean(job.title),
    state: job.state,
    stage: stageOf(job),
    openedAt: job.openedAt,
    ...(job.closedAt ? { closedAt: job.closedAt } : {}),
    ...said(job, 'result'),
    ...(link ? { link } : {}),
    ...(job.joined ? { joined: job.joined } : {}),
    ...said(job, 'by'),
    ...(job.names ? { names: Object.fromEntries(Object.entries(job.names).map(([id, name]) => [clean(id), clean(name)])) } : {}),
    ...(job.stopped?.length
      ? { stopped: { agents: job.stopped.map((a) => clean(a)), seq: job.events.filter((e) => e.kind === 'stopped').at(-1)?.seq ?? 0 } } : {}),
    // Kept short and cleared of secrets when it was saved, and its lines matter.
    ...(job.asks ? { asks: { at: job.asks.at, ...(job.asks.text ? { text: job.asks.text } : {}) } } : {}),
    pieces: job.pieces.map((p) => ({
      id: p.id, title: clean(p.title), ...said(p, 'owner'), state: p.state, attempt: p.attempt,
      ...(p.question ? { question: true } : {})
    })),
    events: job.events.map(phoneEvent)
  };
}

/** Field by field, like everything else: a need gains nothing on its way to a phone. */
const phoneNeed = (n: Need, refFor: ReturnType<typeof phoneQuestions>['refFor']): Need => ({
  id: n.id, kind: n.kind, ...said(n, 'agent', 'job'), since: n.since,
  ...(n.approval ? { approval: n.approval } : {}),
  ...(n.question ? { question: refFor(n.question.taskId, n.question.ref) } : {}),
  ...(n.why ? { why: n.why } : {}),
  ...(n.reply ? { reply: true } : {})
});

/** The piece they're working on, or else the one that's stuck. */
function workOf(agentId: string, jobs: readonly Job[]): string | undefined {
  const mine = jobs.filter((j) => j.state === 'open').flatMap((j) => j.pieces).filter((p) => p.owner === agentId);
  return (mine.filter((p) => p.state === 'working').at(-1) ?? mine.filter((p) => p.state === 'blocked').at(-1))?.title;
}

/** Every request, each with its action: `fitted` takes that away again. */
function phoneApprovals(held: readonly HeldRequest[]): PhoneApproval[] {
  const alike = (h: HeldRequest): string => JSON.stringify([h.agent, h.helper, h.cwd, h.tool, h.input]);
  const count = new Map<string, number>();
  for (const h of held) count.set(alike(h), (count.get(alike(h)) ?? 0) + 1);
  return held.map((h) => ({
    id: h.id, agent: h.agent, ...(h.helper ? { helper: clean(h.helper) } : {}), engine: h.engine, tool: h.tool, at: h.at, until: h.until,
    ...(count.get(alike(h))! > 1 ? { same: count.get(alike(h)) } : {}),
    // Shown whole or not at all, so nothing is taken out of it, nor out of the tool's name (core/approvals.ts barred).
    action: { digest: h.digest, cwd: h.cwd, input: h.input ?? null, ...(h.reason ? { reason: h.reason } : {}) }
  }));
}

/** For a phone that may not approve: that somebody waits, and not what for. A tool's name says what for. */
const withoutAction = ({ action: _, ...rest }: PhoneApproval): PhoneApproval => ({ ...rest, tool: '' });

export function createOfficeView(deps: OfficeViewDeps): OfficeView {
  const later = deps.later ?? ((cb: () => void, ms: number) => { setTimeout(cb, ms).unref(); });
  const log = deps.log ?? ((line: string) => console.error(line));
  const now = deps.now ?? Date.now;
  let features: PhoneSnapshot['features'] = { claude: null, codex: null };
  let probedAt: number | undefined;
  /** What each connected phone has, and the number of the last update it was sent. */
  const phones = new Map<string, { n: number; has: Map<string, string> }>();
  const listeners = new Set<(changesFor: ChangesFor) => void>();
  let pending = false;
  let closed = false;

  function phoneAgent([id, a]: [string, RegistryAgent], godId: string | null, jobs: readonly Job[]): PhoneAgent {
    const state = deps.attention.now().agents[id] ?? 'unknown';
    const run = state === 'gone' || state === 'asleep' ? undefined : deps.terminal(id);
    const work = workOf(id, jobs);
    return {
      id,
      name: clean(a.name),
      character: clean(deps.card?.(id)?.character ?? a.character ?? ''),
      title: jobTitle(a.role),
      engine: inferAgentProvider(undefined, a.provider),
      state,
      bear: id === godId || !!a.isGod,
      start: run ? startOf(run.id, run.startedAt) : null,
      ...(work ? { work: clean(work) } : {})
    };
  }

  /** Only the agents with something set: the others run as usual. */
  function control(agent: string): PhoneControl[] {
    const c = deps.controls.snapshot(agent);
    return c.paused || c.halted || c.pendingSteers ? [{ agent, paused: c.paused, stopping: c.halted, steers: c.pendingSteers }] : [];
  }

  /** The office as it is now, before it's fitted to one phone. */
  function office(): { snapshot: PhoneSnapshot; mail: Map<string, string> } {
    const { name, lang } = deps.office();
    const jobs = deps.jobs();
    const turn = deps.turn?.();
    const behind = deps.behind?.() ?? {};
    const registry = deps.registry();
    const roster = Object.entries(registry.agents).filter(([, a]) => !a.archived);
    const attention = deps.attention.now();
    const { questions, refFor } = phoneQuestions(deps.cards());
    return {
      snapshot: {
        office: { name: clean(name), lang },
        people: attention.people,
        needs: attention.needs.map((n) => phoneNeed(n, refFor)),
        questions,
        approvals: phoneApprovals(deps.approvals?.list() ?? []),
        jobs: jobs.map((j) => ({ ...phoneJob(j), ...(j.id === turn ? { turn: true } : {}), ...(behind[j.id] ? { behind: behind[j.id] } : {}) })),
        agents: roster.map((entry) => phoneAgent(entry, registry.godId, jobs)),
        controls: roster.flatMap(([id]) => control(id)),
        features
      },
      mail: new Map(jobs.flatMap((j) => (j.mail ? [[j.id, j.mail]] : [])))
    };
  }

  function fitted({ snapshot, mail }: ReturnType<typeof office>, device: string, can: readonly Permission[]): PhoneSnapshot {
    return {
      ...snapshot,
      approvals: can.includes('approve') ? snapshot.approvals : snapshot.approvals.map(withoutAction),
      jobs: snapshot.jobs.map((job) => {
        const from = mail.has(job.id) ? deps.sentBy?.(mail.get(job.id)!) : undefined;
        return from?.device === device ? { ...job, sent: from.id } : job;
      })
    };
  }

  function updates(seen: ReturnType<typeof office>, device: string, can: readonly Permission[]): PhoneUpdate[] {
    const phone = phones.get(device);
    if (!phone) return [];
    const next = parts(fitted(seen, device, can));
    const text = written(next);
    const changes: Change[] = [...phone.has.keys()].filter((key) => !text.has(key)).map((key) => ({ dropJob: key.slice('job:'.length) }));
    for (const [key, change] of next) if (phone.has.get(key) !== text.get(key)) changes.push(change);
    phone.has = text;
    return changes.map((change) => ({ n: ++phone.n, change }));
  }

  function flush(): void {
    pending = false;
    if (closed || !listeners.size) return;
    // Never an error's message: it can quote what an agent wrote.
    const failed = (e: unknown): void => log(`[phone] could not send what changed: ${(e as Error)?.name}`);
    let seen: ReturnType<typeof office>;
    try { seen = office(); } catch (e) { failed(e); return; }
    for (const cb of [...listeners]) {
      try { cb((device, can) => updates(seen, device, can)); } catch (e) { failed(e); }
    }
  }

  function refresh(): void {
    if (pending || closed) return;
    pending = true;
    later(flush, BURST_MS);
  }

  async function probe(): Promise<void> {
    if (probedAt !== undefined && now() - probedAt < PROBE_EVERY_MS) return;
    probedAt = now();
    try {
      const next = { ...features };
      for (const report of await deps.probeFeatures()) {
        next[report.engine] = Object.fromEntries(ENGINE_FEATURES.map((f) => {
          const { state, reason } = report.features[f];
          return [f, { state, ...(reason ? { reason } : {}) }];
        })) as PhoneSnapshot['features']['claude'];
      }
      features = next;
      refresh();
    } catch (e) {
      log(`[phone] could not ask what the engines can do: ${(e as Error)?.name}`);
    }
  }

  const stops = [deps.attention.onChange(refresh), deps.controls.onChange(refresh)];
  if (deps.approvals) stops.push(deps.approvals.onChange(refresh));
  void probe();

  return {
    snapshotFor(device, can) {
      void probe();
      const snapshot = fitted(office(), device, can);
      phones.set(device, { n: 0, has: written(parts(snapshot)) });
      return { n: 0, snapshot };
    },
    onChange(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    refresh,
    features: () => features,
    close() {
      closed = true;
      for (const stop of stops) stop();
      listeners.clear();
      phones.clear();
    }
  };
}
