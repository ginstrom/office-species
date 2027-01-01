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
import type { Change, Permission, PhoneAgent, PhoneApproval, PhoneControl, PhoneJob, PhoneQuestion, PhoneSnapshot } from '../../shared/phone/protocol';
import { PHONE_LIMITS } from '../../shared/phone/limits';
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

/** Room for a `welcome` or an `update` around the view: the longest, with a push key in it, is under 400. */
const MESSAGE_BYTES = 512;
/** The largest snapshot a phone is sent, as JSON. The relay client ends the connection rather than send a message over the limit. */
export const VIEW_BYTES = PHONE_LIMITS.officeMessageBytes - MESSAGE_BYTES;
/** How much of a long text is kept in a view that's too large. */
const CUT_CHARS = 40;
/** How much of a job's history is kept in one: how it began, and how it went lately. */
const FIRST_EVENTS = 1;
const LAST_EVENTS = 3;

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
    ...s.jobs.map((job): [string, Change] => [jobKey(job), { job }])
  ]);
}

/** Compared as it would be sent. */
const written = (changes: Map<string, Change>): Map<string, string> =>
  new Map([...changes].map(([key, change]) => [key, JSON.stringify(change)]));

const jobKey = (job: PhoneJob): string => `job:${job.id}`;

/** A snapshot's size as JSON, from its parts: a job loses its `{"job":}`, the others their braces. */
function sizeOf(text: Map<string, string>): number {
  let bytes = '{"jobs":[]}'.length;
  let jobs = 0;
  for (const [key, part] of text) {
    const job = key.startsWith('job:');
    // Each of the others has a comma, and each job but the first.
    bytes += Buffer.byteLength(part) - (job ? '{"job":}'.length : 2) + (job && !jobs ? 0 : 1);
    if (job) jobs++;
  }
  return bytes;
}

function cut(text: string): string {
  const letters = [...text];
  return letters.length > CUT_CHARS ? `${letters.slice(0, CUT_CHARS - 1).join('')}…` : text;
}

/** The last stop stays too: it's what a stopped job waits for the person about. */
function shortHistory(job: PhoneJob): PhoneJob {
  const stop = job.events.map((e) => e.kind).lastIndexOf('stopped');
  return { ...job, events: job.events.filter((_, i, all) => i < FIRST_EVENTS || i === stop || i >= all.length - LAST_EVENTS) };
}

/** What it asks the person stays whole. */
const cutJob = (job: PhoneJob): PhoneJob => ({
  ...job, title: cut(job.title), ...(job.result ? { result: cut(job.result) } : {}),
  pieces: job.pieces.map((p) => ({ ...p, title: cut(p.title) }))
});

/** An open question stays whole, or it couldn't be answered. The ones before it are only for reading. */
const cutEarlier = (q: PhoneQuestion): PhoneQuestion => ({ ...q, earlier: q.earlier.map((e) => ({ ...e, q: cut(e.q), a: cut(e.a) })) });

/** Does this job wait for the person, or does somebody at work on it? The bear's current one counts too. */
function waitsFor({ needs }: PhoneSnapshot): (job: PhoneJob) => boolean {
  const named = new Set(needs.flatMap((n) => (n.job ? [n.job] : [])));
  const waiting = new Set(needs.flatMap((n) => (n.agent ? [n.agent] : [])));
  const held = (agent?: string): boolean => agent !== undefined && waiting.has(agent);
  return (job) => named.has(job.id) || (job.state === 'open' && (
    !!job.turn || !!job.asks || !!job.stopped || job.stage === 'question' || held(job.by)
    || job.pieces.some((p) => p.question || ((p.state === 'working' || p.state === 'blocked') && held(p.owner)))));
}

/** A need names its question by the card and the ref. */
const questionKey = ({ taskId, ref }: Pick<PhoneQuestion, 'taskId' | 'ref'>): string => JSON.stringify([taskId, ref.q, ref.askedAt, ref.nth]);

/**
 * Leaves out open questions, with their needs, until `over` bytes are gone: always the last one of whoever's take the
 * most room. So an agent that asks without end loses its own, and not the others'. Whoever writes a card fills in the
 * name, so all names that aren't on the roster count as one.
 */
function fewerQuestions(questions: PhoneQuestion[], needs: Need[], roster: ReadonlySet<string>, over: number): { questions: PhoneQuestion[]; needs: Need[] } {
  const askedBy = (q: PhoneQuestion): string => (q.agent !== undefined && roster.has(q.agent) ? q.agent : '');
  const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v)) + 1;
  const ofNeeds = new Map<string, number>();
  for (const n of needs) if (n.question) ofNeeds.set(questionKey(n.question), (ofNeeds.get(questionKey(n.question)) ?? 0) + bytes(n));
  const agents = new Map<string, { total: number; asked: { q: PhoneQuestion; size: number }[] }>();
  for (const q of questions) {
    const of = agents.get(askedBy(q)) ?? { total: 0, asked: [] };
    const size = bytes(q) + (ofNeeds.get(questionKey(q)) ?? 0);
    of.total += size;
    of.asked.push({ q, size });
    agents.set(askedBy(q), of);
  }
  const gone = new Set<PhoneQuestion>();
  for (let left = over; left > 0 && gone.size < questions.length;) {
    const most = [...agents.values()].reduce((a, b) => (b.total > a.total ? b : a));
    const { q, size } = most.asked.pop()!;
    most.total -= size;
    left -= size;
    gone.add(q);
  }
  const keys = new Set([...gone].map(questionKey));
  return { questions: questions.filter((q) => !gone.has(q)), needs: needs.filter((n) => !n.question || !keys.has(questionKey(n.question))) };
}

/** In a view that's too large, how much the open questions and what needs the person may take. The jobs need room too. */
const QUESTION_BYTES = VIEW_BYTES / 2;

interface Shown { snapshot: PhoneSnapshot; next: Map<string, Change>; text: Map<string, string>; tooLarge: boolean }

/**
 * The view as it's sent. One that's too large for a message loses, until it fits, the middle of its finished
 * jobs' histories, then its oldest finished jobs, then the middle of the open jobs' histories and last of those
 * that wait for the person, then the ends of long texts, then the oldest open jobs that nobody waits for. Before all
 * that, open questions that take more than half of it: `office.leftQuestions` counts them (`fewerQuestions`). A job
 * left out is only absent: the phone hears `dropJob`, never an ending, and `office.left` counts them. Each job is
 * written once, and once more if it's shortened.
 */
function toFit(whole: PhoneSnapshot): Shown {
  const next = parts(whole);
  const text = written(next);
  let size = sizeOf(text);
  if (size <= VIEW_BYTES) return { snapshot: whole, next, text, tooLarge: false };

  const waits = waitsFor(whole);
  const oldestFirst = (at: (j: PhoneJob) => string, jobs: PhoneJob[]): PhoneJob[] => jobs.sort((a, b) => at(a).localeCompare(at(b)));
  const spare = whole.jobs.filter((j) => !waits(j));
  /** The sizes of jobs with a shorter history, which are written again only once nothing more is taken from them. */
  const unwritten = new Map<string, number>();
  const bytesOf = (key: string): number => unwritten.get(key) ?? Buffer.byteLength(text.get(key)!);
  const replace = (key: string, change: Change): void => {
    const shorter = JSON.stringify(change);
    size += Buffer.byteLength(shorter) - bytesOf(key);
    next.set(key, change);
    text.set(key, shorter);
    unwritten.delete(key);
  };
  const shorten = (jobs: PhoneJob[]): void => {
    for (const job of jobs) {
      if (size <= VIEW_BYTES) return;
      const short = shortHistory(job);
      const kept = new Set(short.events);
      // Each with its comma: the last event always stays.
      const gone = job.events.reduce((sum, e) => sum + (kept.has(e) ? 0 : Buffer.byteLength(JSON.stringify(e)) + 1), 0);
      if (!gone) continue;
      const key = jobKey(job);
      unwritten.set(key, bytesOf(key) - gone);
      size -= gone;
      next.set(key, { job: short });
    }
  };
  let { office } = whole;
  const leaveOut = (jobs: PhoneJob[]): void => {
    for (const job of jobs) {
      if (size <= VIEW_BYTES) return;
      const key = jobKey(job);
      // With its comma. The very last job has none, which leaves the size a byte too low: MESSAGE_BYTES has room.
      size -= bytesOf(key) - '{"job":}'.length + 1;
      next.delete(key);
      text.delete(key);
      unwritten.delete(key);
      // Each time, since the number takes room too.
      office = { ...office, left: (office.left ?? 0) + 1 };
      replace('office', { office });
    }
  };

  let { questions, needs } = whole;
  const tooMany = (): number => bytesOf('questions') + bytesOf('needs') - QUESTION_BYTES;
  if (tooMany() > 0 && questions.some((q) => q.earlier.length)) {
    questions = questions.map(cutEarlier);
    replace('questions', { questions });
  }
  if (tooMany() > 0 && questions.length) {
    const asked = questions.length;
    ({ questions, needs } = fewerQuestions(questions, needs, new Set(whole.agents.map((a) => a.id)), tooMany()));
    office = { ...office, leftQuestions: asked - questions.length };
    replace('questions', { questions });
    replace('needs', { needs, people: whole.people });
    replace('office', { office });
  }

  const finished = oldestFirst((j) => j.closedAt ?? j.openedAt, spare.filter((j) => j.state !== 'open'));
  const open = oldestFirst((j) => j.openedAt, spare.filter((j) => j.state === 'open'));
  shorten(finished);
  leaveOut(finished);
  shorten(open);
  shorten(oldestFirst((j) => j.openedAt, whole.jobs.filter(waits)));
  if (size > VIEW_BYTES && questions.some((q) => q.earlier.length)) {
    questions = questions.map(cutEarlier);
    replace('questions', { questions });
  }
  const left = (): PhoneJob[] => whole.jobs.flatMap((j) => {
    const change = next.get(jobKey(j));
    return change && 'job' in change ? [change.job] : [];
  });
  for (const job of oldestFirst((j) => j.openedAt, left())) {
    if (size <= VIEW_BYTES) break;
    replace(jobKey(job), { job: cutJob(job) });
  }
  leaveOut(open);
  for (const key of unwritten.keys()) text.set(key, JSON.stringify(next.get(key)));

  const jobs = left();
  return { snapshot: { ...whole, office, needs, questions, jobs }, next, text, tooLarge: size > VIEW_BYTES };
}

/** The longest name or ID that goes to a phone. Agents write some of them, and one without end would leave no room for the office. */
const NAME_MAX = 200;
const nameOf = (text: string): string => {
  const safe = clean(text);
  return safe.length > NAME_MAX ? `${safe.slice(0, NAME_MAX - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : safe;
};
/** Whichever of these names are there. */
const named = <K extends string>(from: Partial<Record<K, string>>, ...keys: K[]): Partial<Record<K, string>> =>
  Object.fromEntries(keys.flatMap((k) => (from[k] ? [[k, nameOf(from[k])]] : []))) as Partial<Record<K, string>>;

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
  ...named(e, 'piece', 'agent', 'from'),
  ...(e.attempt !== undefined ? { attempt: e.attempt } : {})
});

function phoneJob(job: Job): PhoneJob {
  const link = phoneLink(job.link);
  return {
    id: job.id,
    title: nameOf(job.title),
    state: job.state,
    stage: stageOf(job),
    openedAt: job.openedAt,
    ...(job.closedAt ? { closedAt: job.closedAt } : {}),
    ...said(job, 'result'),
    ...(link ? { link } : {}),
    ...(job.joined ? { joined: job.joined } : {}),
    ...named(job, 'by'),
    ...(job.names ? { names: Object.fromEntries(Object.entries(job.names).map(([id, name]) => [nameOf(id), nameOf(name)])) } : {}),
    ...(job.stopped?.length
      ? { stopped: { agents: job.stopped.map(nameOf), seq: job.events.filter((e) => e.kind === 'stopped').at(-1)?.seq ?? 0 } } : {}),
    // Kept short and cleared of secrets when it was saved, and its lines matter.
    ...(job.asks ? { asks: { at: job.asks.at, ...(job.asks.text ? { text: job.asks.text } : {}) } } : {}),
    pieces: job.pieces.map((p) => ({
      id: p.id, title: nameOf(p.title), ...named(p, 'owner'), state: p.state, attempt: p.attempt,
      ...(p.question ? { question: true } : {})
    })),
    events: job.events.map(phoneEvent)
  };
}

/** Field by field, like everything else: a need gains nothing on its way to a phone. */
const phoneNeed = (n: Need, refFor: ReturnType<typeof phoneQuestions>['refFor']): Need => ({
  id: n.id, kind: n.kind, ...named(n, 'agent', 'job'), since: n.since,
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
    id: h.id, agent: h.agent, ...(h.helper ? { helper: nameOf(h.helper) } : {}), engine: h.engine, tool: h.tool, at: h.at, until: h.until,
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
  /** Phones whose view is too large even when shortened. Said once, not with every change. */
  const tooLarge = new Set<string>();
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
      ...(work ? { work: nameOf(work) } : {})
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

  /** The office as this phone is sent it. */
  function shownTo(seen: ReturnType<typeof office>, device: string, can: readonly Permission[]): Shown {
    const shown = toFit(fitted(seen, device, can));
    if (!shown.tooLarge) tooLarge.delete(device);
    else if (!tooLarge.has(device)) {
      tooLarge.add(device);
      log('[phone] what waits for the person is too large to send to a phone');
    }
    return shown;
  }

  function updates(seen: ReturnType<typeof office>, device: string, can: readonly Permission[]): PhoneUpdate[] {
    const phone = phones.get(device);
    if (!phone) return [];
    const { next, text } = shownTo(seen, device, can);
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
      const { snapshot, text } = shownTo(office(), device, can);
      phones.set(device, { n: 0, has: text });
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
      tooLarge.clear();
    }
  };
}
