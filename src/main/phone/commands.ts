/**
 * THE GATE every command from a phone goes through (design 5.6, contract P9).
 * A command happens at most once:
 *
 *   1. A known ID answers with its saved state. Nothing runs.
 *   2. Is it valid, permitted now, and not expired?
 *   3. Is the target still what the phone saw, and does the engine offer it?
 *   4. Save it as acknowledged, flushed to disk. If that fails, refuse.
 *   5. Say so.
 *   6. Check again, then run it through the desktop's own function.
 *   7. Save and send the outcome.
 *
 * A stop and a steer stay acknowledged until the hook server says the reply that
 * carries them was written, and an approval until the engine shows what it did
 * with the answer.
 *
 * Electron free: the office's functions and the clock are handed in.
 */
import { createHash } from 'node:crypto';
import { inferAgentProvider } from '../../shared/agentProvider';
import { askLabels, askRef } from '../../shared/askOptions';
import { askClosed, isDoneCard, type HumanAskLike, type HumanQARef } from '../../shared/humanAsk';
import { rawChosen, type HumanQA } from '../../shared/humanQuestion';
import type { GoOnAnswer, GoOnHow, GoOnProblem, Job } from '../../shared/jobs';
import { PART_BYTES } from '../../shared/phone/channel';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import {
  ASK_IDS, readFromPhone, type Command, type CommandOutcome, type FromOffice, type FromPhone, type OutcomeDetail, type Permission, type RefusedWhy, type Stage
} from '../../shared/phone/protocol';
import { redactSecrets as clean } from '../../shared/redactSecrets';
import { resolveTask } from '../../shared/ticketKeys';
import type { ApprovalDesk, Held, Settled } from '../../core/approvals';
import type { HookServer } from '../../core/hookServer';
import type { ControlRegistry, QueuedSteer } from '../control';
import type { Registry } from '../hive';
import type { answerAsPerson } from '../humanAnswers';
import { createCommandRecord, recordRows, type CommandRow } from './commandRecord';
import type { RecordRow } from '../../shared/phoneDesk';
import { REMOTE_APPROVALS } from './remoteApprovals';
import { REMOTE_INSTRUCTIONS } from './remoteInstructions';
import type { PhoneSession } from './sessions';
import { startOf } from './view';

export type { RecordRow };

export interface CommandGate {
  take(s: PhoneSession, m: Extract<FromPhone, { t: 'command' }>): Promise<void>;
  ask(s: PhoneSession, ids: string[]): void;
  /** The phone's own command that sent this message to the bear. */
  sentBy(mail: string): { device: string; id: string } | undefined;
  /** The phone that answered this question. */
  answeredBy(o: { taskId: string; ref: HumanQARef }): { device: string; at: number } | undefined;
  /** Newest first. */
  record(): RecordRow[];
  /** A phone was removed: nothing more is waited for on its behalf. */
  dropDevice(id: string): void;
  /** Recheck stored grant (`can`) for a device and immediately invalidate any pending commands no longer permitted. */
  recheckPermissions(id: string): void;
  /** Every second or so: a stop or a steer whose session is over, or any waiting command whose office changed, is taken back. */
  tick(): void;
  /** Nothing is run, said or written after this. */
  close(): void;
}

/** What the gate reads of the office, and the desktop's own functions it runs. */
export interface GateOffice {
  registry(): Registry;
  /** The agent's terminal, while its process runs. */
  terminal(agentId: string): { id: string; startedAt: number } | undefined;
  cards(): readonly unknown[];
  jobs(): readonly Job[];
  /** Is there a hive to send into? */
  enabled(): boolean;
  /** A request to the bear from the person. */
  tellBear(text: string): { id: string };
  /** The person's answer to a job that waits for one. */
  reply(job: Job, text: string): void;
  answer: typeof answerAsPerson;
  control: Pick<ControlRegistry, 'steer' | 'haltWhile' | 'shouldHalt' | 'pause' | 'resume' | 'snapshot' | 'onChange' | 'onDropped'>;
  onLanded: HookServer['onLanded'];
  goOn(job: string, how: GoOnHow): Promise<GoOnAnswer>;
  /** Is the engine's `stop` feature available? Pause and steer go by the same hooks. */
  canStop(engine: string): boolean;
  /** Permission requests that wait for an answer (core/approvals.ts). */
  approvals?: Pick<ApprovalDesk, 'list' | 'answer' | 'onSettled'> & Partial<Pick<ApprovalDesk, 'release'>>;
  /** An agent waiting for an approval isn't stopped. */
  awaitingApproval?(agentId: string): boolean;
}

/** Before each of the seven points, for the fixture and the tests to wait or die at. */
export type GatePoint = 'known' | 'check' | 'target' | 'save' | 'ack' | 'run' | 'outcome';

export interface GateDeps {
  /** `<userData>/phone/commands.jsonl`. */
  file: string;
  office: GateOffice;
  /** False: every command is refused, whatever the phone may do. */
  remoteInstructions?: boolean;
  /** The same for approvals alone. */
  remoteApprovals?: boolean;
  /** The paired phone as it is now. */
  phone(device: string): { name: string; can: readonly Permission[] } | undefined;
  /** To the phone's connection as it is now, if it has one. */
  send(device: string, m: FromOffice): void;
  /** The active office ID, checked at execution time and across pending commands. */
  officeId?: () => string;
  now?: () => number;
  log?: (line: string) => void;
  at?: (point: GatePoint, command?: Command) => Promise<void> | void;
}

type Outcome = { stage: Stage; handed?: boolean; reason?: RefusedWhy; by?: 'desktop' | 'phone'; byAt?: string; problems?: GoOnProblem[] };
type Refusal = Outcome & { stage: 'refused' };
/** What to do about a command whose target is as the phone saw it. */
type Run = (row: CommandRow) => Outcome | Promise<Outcome>;
/**
 * A steer, a stop or an approval on its way. `start`: the session a stop or a steer is for. `queued`: which note it is.
 * `off`: why a steer may not go any more. It is settled only once it's known whether it went. `quiet`: its phone is gone.
 * `early`: what became of an approval, heard before its answer was known to have arrived. An approval waits from the
 * moment its answer is being written. `out`: a hook was told of the stop in a reply that ends the turn, and it may arrive.
 */
type Waiting = { row: CommandRow; agent: string; officeId: string } & (
  { what: 'stop'; start: string; out?: boolean } | { what: 'steer'; start: string; queued: QueuedSteer; off?: RefusedWhy; quiet?: boolean } | { what: 'approve'; id: string; early?: { how: Settled; at: number } });

const refused = (reason: RefusedWhy, more: Partial<Refusal> = {}): Refusal => ({ stage: 'refused', reason, ...more });
const applied: Outcome = { stage: 'applied' };
/** `at`: when the office heard it, which is the time said for an answer given at the desk. */
const approved = (how: Settled, at: number): Outcome => how === 'desk'
  ? refused('answered', { by: 'desktop', byAt: new Date(at).toISOString() })
  : how === 'applied' ? applied : { stage: 'unknown' };
const keyOf = (row: { device: string; id: string }): string => `${row.device}\n${row.id}`;

const questionKey = (taskId: string, ref: HumanQARef): string =>
  createHash('sha256').update(JSON.stringify([taskId, ref.q, ref.askedAt, ref.nth])).digest('base64url').slice(0, 22);

function canonicalTarget(command: Command): string | null {
  switch (command.a) {
    case 'tell-bear': return null;
    case 'answer': return command.taskId;
    case 'steer':
    case 'pause':
    case 'resume':
    case 'stop':
      return JSON.stringify([command.agent, command.start]);
    case 'go-on': return JSON.stringify([command.job, command.stoppedSeq, command.fresh ?? null]);
    case 'reply': return JSON.stringify([command.job, command.since]);
    case 'approve': return command.approval;
  }
}

/** SHA-256 hex of canonical `{ a, on, text, tool, decision, digest, asked }` without storing raw text (`X8`). */
function hashCommand(command: Command): string {
  const canonical = {
    a: command.a,
    on: canonicalTarget(command),
    text: 'text' in command ? command.text : null,
    tool: null,
    decision: command.a === 'approve' ? command.decision : null,
    digest: command.a === 'approve' ? command.digest : null,
    // Left out when it wasn't sent, so that rows written before it existed still match.
    ...(command.a === 'approve' && command.until !== undefined ? { until: command.until } : {}),
    asked: command.a === 'answer'
      ? JSON.stringify([command.ref.q, command.ref.askedAt ?? null, command.ref.nth ?? null, command.ref.labels ?? null, command.chosen ?? null])
      : null
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

type Entry = HumanAskLike & HumanQA;
const isEntry = (e: unknown): e is Entry => !!e && typeof e === 'object' && typeof (e as Entry).q === 'string';

/** Is this the entry the phone showed? As `view.ts` names it. */
function shownAs(qa: Entry[], e: Entry, ref: HumanQARef): boolean {
  const own = askRef({ humanQA: qa }, e);
  return own.q === ref.q && own.askedAt === ref.askedAt && own.nth === ref.nth
    && (ref.labels === undefined || JSON.stringify(own.labels) === JSON.stringify(ref.labels));
}

export function createCommandGate(deps: GateDeps): CommandGate {
  const { office } = deps;
  const remoteApprovals = deps.remoteApprovals ?? REMOTE_APPROVALS;
  const remoteInstructions = deps.remoteInstructions ?? REMOTE_INSTRUCTIONS;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(line));
  const record = createCommandRecord({ file: deps.file, now, log });
  /** IDs between being seen and being settled, mapped to `payloadHash` so a second copy doesn't get through. */
  const flight = new Map<string, string | undefined>();
  const waiting = new Map<string, Waiting>();
  /** What a refused go-on said. Paths and errors, so it isn't written down. */
  const problems = new Map<string, GoOnProblem[]>();
  let closed = false;

  /** The agent's session now, as the phone names it. */
  function session(agent: string): string | undefined {
    const run = office.terminal(agent);
    return run && startOf(run.id, run.startedAt);
  }

  /**
   * How far these got, in one frame of the relay: 100 of them take about a third of it. What a go-on found wrong
   * goes along as far as it fits, the last ones first. Going on again says what is still wrong.
   */
  function outcomesOf(rows: readonly CommandRow[]): CommandOutcome[] {
    const outcomes = rows.map((row): CommandOutcome => {
      const detail: OutcomeDetail = { ...(row.handed ? { handed: true } : {}), ...(row.by ? { by: row.by } : {}), ...(row.byAt ? { at: row.byAt } : {}) };
      return { id: row.id, stage: row.stage, ...(row.reason ? { reason: row.reason } : {}), ...(Object.keys(detail).length ? { detail } : {}) };
    });
    const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v));
    let left = PART_BYTES - bytes({ t: 'outcomes', outcomes });
    for (let i = rows.length - 1; i >= 0; i--) {
      const list = problems.get(keyOf(rows[i]));
      if (!list) continue;
      const fits: GoOnProblem[] = [];
      left -= bytes({ detail: { problems: [] } });
      for (const problem of list) {
        left -= bytes(problem) + 1;
        if (left < 0) break;
        fits.push(problem);
      }
      if (fits.length) outcomes[i].detail = { ...outcomes[i].detail, problems: fits };
      if (left < 0) break;
    }
    return outcomes;
  }

  const message = (row: CommandRow): FromOffice => ({ t: 'outcome', ...outcomesOf([row])[0] });

  /** A connection that is gone must not undo what was done. */
  function tell(device: string, m: FromOffice): void {
    try { deps.send(device, m); } catch { log('[phone] a phone could not be told how its command went'); }
  }

  /** What one event settled, by phone, until all of it is said. */
  let ended: Map<string, CommandRow[]> | undefined;

  /** One event can end every command that waits, and there can be hundreds: they're said together. */
  function together(run: () => void): void {
    if (ended) return run();
    const all = (ended = new Map<string, CommandRow[]>());
    try {
      run();
    } finally {
      ended = undefined;
      for (const [device, rows] of all) {
        if (rows.length === 1) tell(device, message(rows[0]));
        else for (let i = 0; i < rows.length; i += ASK_IDS) tell(device, { t: 'outcomes', outcomes: outcomesOf(rows.slice(i, i + ASK_IDS)) });
      }
    }
  }

  function settle(row: CommandRow, { problems: list, ...outcome }: Outcome, quietly = false): void {
    if (closed) return;
    Object.assign(row, outcome);
    if (list) problems.set(keyOf(row), list);
    if (!record.put([row])) record.hold(row);
    if (quietly) return;
    if (!ended) return tell(row.device, message(row));
    const rows = ended.get(row.device);
    if (rows) rows.push(row); else ended.set(row.device, [row]);
  }

  // ── Stops and steers on their way ──────────────────────────────────────────

  function activeOffice(): string {
    return deps.officeId?.() ?? '';
  }

  function finish(key: string, outcome: Outcome, quietly = false): void {
    const w = waiting.get(key);
    if (!w) return;
    waiting.delete(key);
    if (w.what === 'stop') office.control.shouldHalt(w.agent); // Drops the halt.
    settle(w.row, outcome, quietly);
  }

  /** Why a queued note may not go to the agent, if so. */
  function steerOff(w: Extract<Waiting, { what: 'steer' }>): RefusedWhy | undefined {
    if (w.off) return w.off;
    if (w.officeId !== activeOffice()) return 'changed';
    if (!deps.phone(w.row.device)?.can.includes('command')) return 'not-permitted';
    return w.start === session(w.agent) ? undefined : 'changed';
  }

  /** How a stop or an approval taken back ends. What may have reached the engine isn't called refused. */
  const over = (w: Waiting, why: RefusedWhy): Outcome =>
    (w.what === 'approve' || (w.what === 'stop' && w.out) ? { stage: 'unknown' } : refused(why));

  function waitingInvalidated(key: string, w: Waiting): boolean {
    if (w.what === 'steer') {
      w.off = steerOff(w);
      // Taken from the queue it is settled by `onDropped`. One on its way is settled when it arrives or comes back.
      if (w.off) w.queued.withdraw();
      return !!w.off;
    }
    if (w.officeId !== activeOffice()) {
      finish(key, over(w, 'changed'));
      return true;
    }
    const need: Permission = w.what === 'approve' ? 'approve' : 'command';
    if (!deps.phone(w.row.device)?.can.includes(need)) {
      finish(key, over(w, 'not-permitted'));
      return true;
    }
    return false;
  }

  const stops = [
    office.onLanded(({ agentId, what, note, unsure }) => together(() => {
      for (const [key, w] of [...waiting]) {
        if (w.agent !== agentId || w.what !== what) continue;
        if (w.what === 'steer') {
          if (w.queued.note !== note) continue;
          w.queued.arrived();
          finish(key, unsure ? { stage: 'unknown' } : applied, w.quiet);
          continue;
        }
        if (waitingInvalidated(key, w)) continue;
        if (w.what === 'stop') finish(key, w.start === session(agentId) ? applied : over(w, 'changed'));
      }
    })),
    office.control.onDropped((note) => {
      for (const [key, w] of [...waiting]) {
        if (w.what === 'steer' && w.queued.note === note) finish(key, refused(steerOff(w) ?? 'not-available'), w.quiet);
      }
    }),
    ...(office.approvals ? [office.approvals.onSettled((id, how) => {
      for (const [key, w] of [...waiting]) {
        if (w.what !== 'approve' || w.id !== id) continue;
        if (waitingInvalidated(key, w)) continue;
        if (w.row.handed) finish(key, approved(how, now())); else w.early = { how, at: now() };
      }
    })] : []),
    // A resume, or the desktop's second thoughts, takes a stop back before it lands.
    office.control.onChange((agentId) => together(() => {
      if (office.control.snapshot(agentId).halted) return;
      for (const [key, w] of [...waiting]) if (w.agent === agentId && w.what === 'stop' && !waitingInvalidated(key, w)) finish(key, over(w, 'changed'));
    }))
  ];

  // ── Steps 2 and 3 ──────────────────────────────────────────────────────────

  function barred(device: string, command: Command, s?: PhoneSession): Refusal | undefined {
    if (s?.ready?.() === false) return refused('not-permitted');
    const need: Permission = command.a === 'approve' ? 'approve' : 'command';
    if (!remoteInstructions || (need === 'approve' && !remoteApprovals)) return refused('not-permitted');
    if (s && !s.can().includes(need)) return refused('not-permitted');
    return deps.phone(device)?.can.includes(need) ? undefined : refused('not-permitted');
  }

  const expired = (expires: number): Refusal | undefined =>
    (expires < now() || expires > now() + PHONE_LIMITS.commandMs ? refused('expired') : undefined);

  function answer(command: Extract<Command, { a: 'answer' }>): Run | Refusal {
    const { taskId, ref, text } = command;
    const card = resolveTask(office.cards() as { id: string; status?: string; humanQA?: unknown }[], taskId);
    const qa = Array.isArray(card?.humanQA) ? card.humanQA.filter(isEntry) : [];
    const open = isDoneCard(card) ? undefined : qa.find((e) => !askClosed(e) && shownAs(qa, e, ref));
    if (!open) {
      const was = qa.find((e) => !!e.a && shownAs(qa, e, ref));
      if (was) {
        const phone = answeredBy({ taskId, ref });
        const at = phone ? new Date(phone.at).toISOString() : typeof was.answeredAt === 'string' ? clean(was.answeredAt) : undefined;
        return refused('answered', { by: phone ? 'phone' : 'desktop', ...(at ? { byAt: at } : {}) });
      }
      // The same question with other options is still there.
      return refused(!isDoneCard(card) && qa.some((e) => !askClosed(e) && e.q === ref.q) ? 'changed' : 'gone');
    }
    // Without the labels there is no telling which options a pick was made among.
    if (ref.labels === undefined && askLabels(open.options).length) return refused('invalid');
    // The phone picks among the options it shows. The card stores raw positions.
    const chosen = rawChosen(open, command.chosen);
    if (chosen.length !== (command.chosen?.length ?? 0)) return refused('invalid');
    return (row) => {
      row.asked = questionKey(taskId, ref);
      const got = office.answer({
        taskId, ref, change: { a: text, answeredAt: new Date(now()).toISOString(), ...(chosen.length ? { chosen } : {}) }
      });
      if (got.ok) return applied;
      return refused(got.error === 'invalid' ? 'invalid' : 'gone');
    };
  }

  function atAgent(command: Extract<Command, { agent: string }>, startOffice: string): Run | Refusal {
    const agent = office.registry().agents[command.agent];
    if (!agent || agent.archived) return refused('gone');
    if (session(command.agent) !== command.start) return refused('changed');
    if (command.a !== 'resume' && !office.canStop(inferAgentProvider(undefined, agent.provider))) return refused('not-available');
    if (command.a === 'stop' && office.awaitingApproval?.(command.agent)) return refused('not-available');
    const { control } = office;
    switch (command.a) {
      case 'pause': return () => (control.pause(command.agent, true), applied);
      case 'resume': return () => (control.resume(command.agent), applied);
      case 'stop': return (row) => {
        const key = keyOf(row);
        waiting.set(key, { row, agent: command.agent, officeId: startOffice, what: 'stop', start: command.start });
        control.haltWhile(command.agent, (ends) => {
          const holds = waiting.has(key) && session(command.agent) === command.start && activeOffice() === startOffice;
          // One reply carries every stop for the agent.
          if (holds && ends) for (const w of waiting.values()) if (w.what === 'stop' && w.agent === command.agent) w.out = true;
          return holds;
        });
        return { stage: 'acknowledged' };
      };
      case 'steer': return (row) => {
        const queued = control.steer(command.agent, command.text);
        if (!queued) return refused('invalid');
        const key = keyOf(row);
        const w = { row, agent: command.agent, officeId: startOffice, what: 'steer' as const, start: command.start, queued };
        waiting.set(key, w);
        queued.onlyWhile(() => waiting.has(key) && !steerOff(w));
        return { stage: 'acknowledged' };
      };
    }
  }

  function reply(command: Extract<Command, { a: 'reply' }>): Run | Refusal {
    const job = office.jobs().find((j) => j.id === command.job);
    if (job?.state !== 'open') return refused('gone');
    if (!job.asks) return refused('answered', { by: 'desktop' });
    if (job.asks.at !== command.since) return refused('changed');
    if (!office.enabled()) return refused('not-available');
    return () => (office.reply(job, command.text), applied);
  }

  function goOn(command: Extract<Command, { a: 'go-on' }>): Run | Refusal {
    const job = office.jobs().find((j) => j.id === command.job);
    if (job?.state !== 'open') return refused('gone');
    const seq = job.events.filter((e) => e.kind === 'stopped').at(-1)?.seq ?? 0;
    if (!job.stopped?.length || seq !== command.stoppedSeq) return refused('changed');
    return async () => {
      const got = await office.goOn(job.id, command.fresh ? { fresh: command.fresh } : {});
      if (got.ok) return applied;
      if (!got.problems.length) return refused('changed');
      return refused('problems', {
        problems: got.problems.map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'string' && k !== 'kind' && k !== 'agent' ? clean(v) : v])) as GoOnProblem)
      });
    };
  }

  const heldAs = (command: Extract<Command, { a: 'approve' }>) => office.approvals?.list().find((h) => h.id === command.approval);

  /** The hook that asks has passed the pause, the stop and the blocked tools already. An allow has to look again. */
  function heldBack(command: Extract<Command, { a: 'approve' }>, { agent, tool }: Held): Refusal | undefined {
    if (command.decision !== 'allow') return undefined;
    const { paused, gatedTools } = office.control.snapshot(agent);
    if (paused || office.control.shouldHalt(agent)) return refused('paused');
    return gatedTools.includes(tool) ? refused('gated') : undefined;
  }

  function approve(command: Extract<Command, { a: 'approve' }>, startOffice: string): Run | Refusal {
    const { approvals } = office;
    if (!approvals) return refused('not-available');
    const held = heldAs(command);
    if (!held) return refused('gone');
    if (held.digest !== command.digest) return refused('changed');
    if (command.until !== undefined && command.until !== held.until) return refused('changed');
    if (now() >= held.until) {
      approvals.release?.(held.id, 'timeout');
      return refused('expired');
    }
    const back = heldBack(command, held);
    if (back) return back;
    return async (row) => {
      const key = keyOf(row);
      const w: Waiting = { row, agent: held.agent, officeId: startOffice, what: 'approve', id: held.id };
      waiting.set(key, w);
      const got = await approvals.answer(held.id, command.digest, command.decision, row.device);
      // The phone, its permission or the office went meanwhile, and its command is settled.
      if (waiting.get(key) !== w) return { stage: 'acknowledged' };
      if (got !== 'handed') {
        waiting.delete(key);
        return refused(got);
      }
      settle(row, { stage: 'acknowledged', handed: true });
      if (w.early) finish(key, approved(w.early.how, w.early.at));
      return { stage: 'acknowledged' };
    };
  }

  function plan(command: Command, startOffice: string): Run | Refusal {
    switch (command.a) {
      case 'tell-bear':
        if (!office.enabled()) return refused('not-available');
        return (row) => {
          row.mail = office.tellBear(command.text).id;
          return applied;
        };
      case 'answer': return answer(command);
      case 'reply': return reply(command);
      case 'go-on': return goOn(command);
      case 'approve': return approve(command, startOffice);
      default: return atAgent(command, startOffice);
    }
  }

  /** What the record says it was about. Never any of its text, nor an ID the office doesn't have: a phone could write anything there. */
  function on(command: Command): string | undefined {
    const agents = office.registry().agents;
    const named = (id: string | null | undefined): string | undefined => (id && agents[id] ? clean(agents[id].name) : undefined);
    switch (command.a) {
      case 'tell-bear': return named(office.registry().godId);
      case 'answer': return office.cards().some((c) => (c as { id?: unknown } | null)?.id === command.taskId) ? clean(command.taskId) : undefined;
      case 'go-on': case 'reply': return office.jobs().some((j) => j.id === command.job) ? clean(command.job) : undefined;
      case 'approve': return named(heldAs(command)?.agent);
      default: return named(command.agent);
    }
  }

  /** What else the record keeps of an approval. The action itself stays out: it's what the agent wrote. */
  function approval(command: Command): Pick<CommandRow, 'tool' | 'decision' | 'digest'> {
    if (command.a !== 'approve') return {};
    const tool = heldAs(command)?.tool;
    return { ...(tool ? { tool: clean(tool) } : {}), decision: command.decision, digest: command.digest };
  }

  // ── The door ───────────────────────────────────────────────────────────────

  async function run(device: string, m: Extract<FromPhone, { t: 'command' }>, computedHash?: string, s?: PhoneSession): Promise<void> {
    const read = readFromPhone(m);
    if (read?.t !== 'command') return tell(device, { t: 'outcome', id: String(m.id).slice(0, 64), stage: 'refused', reason: 'invalid' });
    const { id, expires, do: command } = read;
    if (record.full(device)) return tell(device, { t: 'outcome', id, stage: 'refused', reason: 'not-available' });
    const payloadHash = computedHash ?? hashCommand(command);

    // Waited for only when something holds it: otherwise the checks, the effect and the
    // saving of the outcome happen in one go, with no other command in between.
    let held: Promise<void> | void;
    if ((held = deps.at?.('check', command))) await held;
    const startOffice = activeOffice();
    const officeMismatch = deps.officeId && s?.office && s.office() !== startOffice ? refused('changed') : undefined;
    const early = officeMismatch ?? barred(device, command, s) ?? expired(expires);
    if ((held = deps.at?.('target', command))) await held;
    const planned = early ?? plan(command, startOffice);
    const name = deps.phone(device)?.name ?? '';
    const what = on(command);
    const row: CommandRow = {
      device, id, at: now(), name, a: command.a, ...(what ? { on: what } : {}), ...approval(command), payloadHash, stage: 'acknowledged'
    };
    if (typeof planned !== 'function') {
      const { problems: _, ...outcome } = planned;
      Object.assign(row, outcome);
    }
    if ((held = deps.at?.('save', command))) await held;
    if (!record.put([row])) {
      Object.assign(row, refused('failed'));
      record.hold(row);
      return tell(device, message(row));
    }
    if (typeof planned !== 'function') return tell(device, message(row));
    if ((held = deps.at?.('ack', command))) await held;
    tell(device, message(row));

    if ((held = deps.at?.('run', command))) await held;
    if (closed) return;
    // The phone may have been removed, lost its permission, or switched office in between.
    const officeChanged = deps.officeId !== undefined && (activeOffice() !== startOffice || (s?.office !== undefined && s.office() !== startOffice));
    const again = (officeChanged ? refused('changed') : undefined) ?? barred(device, command, s) ?? plan(command, startOffice);
    if (typeof again !== 'function') return settle(row, again);
    let outcome: Outcome;
    try {
      const got = again(row);
      outcome = got instanceof Promise ? await got : got;
    } catch (e) {
      // It may have got half way.
      log(`[phone] a command failed: ${(e as Error)?.name}`);
      waiting.delete(keyOf(row));
      outcome = { stage: 'unknown' };
    }
    if ((held = deps.at?.('outcome', command))) await held;
    // A stop or a steer on its way is settled when it lands.
    if (outcome.stage !== 'acknowledged') settle(row, outcome);
  }

  function answeredBy({ taskId, ref }: { taskId: string; ref: HumanQARef }): { device: string; at: number } | undefined {
    const asked = questionKey(taskId, ref);
    for (const row of record.all()) if (row.asked === asked && row.stage === 'applied') return { device: row.device, at: row.at };
    return undefined;
  }

  return {
    async take(s, m) {
      if (closed) return;
      try {
        const held = deps.at?.('known', m.do);
        if (held) await held;
        const { device } = s;
        const read = readFromPhone(m);
        const payloadHash = read?.t === 'command' ? hashCommand(read.do) : undefined;
        const known = record.get(device, m.id);
        if (known) {
          if (known.payloadHash && (!payloadHash || known.payloadHash !== payloadHash)) {
            return s.send({ t: 'outcome', id: known.id, stage: 'refused', reason: 'invalid' });
          }
          return s.send(message(known));
        }
        const key = keyOf({ device, id: m.id });
        if (flight.has(key)) {
          if (flight.get(key) !== undefined && flight.get(key) !== payloadHash) {
            s.send({ t: 'outcome', id: String(m.id).slice(0, 64), stage: 'refused', reason: 'invalid' });
          }
          return;
        }
        flight.set(key, payloadHash);
        try {
          await run(device, m, payloadHash, s);
        } finally {
          flight.delete(key);
        }
      } catch (e) {
        log(`[phone] a command from a phone failed: ${(e as Error)?.name}`);
      }
    },

    ask(s, ids) {
      if (closed) return;
      const { device } = s;
      const rows: CommandRow[] = [];
      const unseen: CommandRow[] = [];
      for (const id of new Set(ids)) {
        const row = record.get(device, id);
        if (row) rows.push(row);
        else if (!flight.has(keyOf({ device, id })) && !record.full(device)) {
          unseen.push({ device, id, at: now(), name: deps.phone(device)?.name ?? '', stage: 'refused', reason: 'never-arrived' });
        }
      }
      // Said only once it's written down, so a late copy is refused after a restart too.
      if (unseen.length && record.put(unseen)) rows.push(...unseen);
      if (rows.length) s.send({ t: 'outcomes', outcomes: outcomesOf(rows) });
    },

    sentBy(mail) {
      for (const row of record.all()) if (row.mail === mail) return { device: row.device, id: row.id };
      return undefined;
    },

    answeredBy,

    record() {
      return recordRows(record.all(), now())
        .map(({ at, device, name, a, on: what, tool, decision, digest, stage, reason }) => ({
          at, device, name, a: a!, ...(what ? { on: what } : {}),
          ...(tool ? { tool } : {}), ...(decision ? { decision } : {}), ...(digest ? { digest } : {}), stage, ...(reason ? { reason } : {})
        }));
    },

    dropDevice(id) {
      for (const [key, w] of [...waiting]) {
        if (w.row.device !== id) continue;
        if (w.what === 'steer') {
          w.off = 'not-permitted';
          w.quiet = true;
          w.queued.withdraw();
          continue;
        }
        // It is queued already, so whether it arrives isn't the phone's to know any more.
        finish(key, { stage: 'unknown' }, true);
      }
    },

    recheckPermissions(id) {
      together(() => {
        for (const [key, w] of [...waiting]) if (w.row.device === id) waitingInvalidated(key, w);
      });
    },

    tick() {
      together(() => {
        for (const [key, w] of [...waiting]) {
          if (waitingInvalidated(key, w)) continue;
          if (w.what !== 'stop' || w.start === session(w.agent)) continue;
          // Drops the halt, unless the desktop asked for one too.
          finish(key, over(w, 'changed'));
        }
      });
    },

    close() {
      closed = true;
      record.close();
      for (const stop of stops) stop();
      waiting.clear();
    }
  };
}
