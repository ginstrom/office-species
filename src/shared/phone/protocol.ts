/**
 * What the office and a phone say to each other, and the checks for it.
 *
 * Both ends use this one definition. The office trusts nothing from a phone:
 * `readFromPhone` refuses whatever doesn't fit and returns a new object made of
 * the fields named here. `readFromOffice` doesn't limit text, but refuses what
 * would break a screen. No I/O: it runs in a browser and in Node.
 */
import { MAX_OPTIONS, MAX_RAW_OPTIONS } from '../askOptions';
import type { AttentionNow, DeskReason, Need, NeedKind } from '../attention';
import { ENGINE_FEATURES, type EngineFeature, type FeatureAnswer, type FeatureReason, type FeatureState } from '../engineFeatures';
import type { HumanQARef } from '../humanAsk';
import type { GoOnProblem, JobEvent, JobEventKind, JobState, PieceState } from '../jobs';
import type { JobStage } from '../jobShow';
import { PHONE_LIMITS } from './limits';
import {
  BAD, anything, bool, exactly, isRecord, list, map, matching, nullable, num, object, oneOf, optional, own, str, whole, words,
  type Fields, type Reader
} from './read';
import { CHANNEL_ID_RE, TICKET_RE } from './relayProtocol';

export type { DeskReason } from '../attention';

export const PHONE_PROTOCOL = 6;
export const MIN_PHONE_PROTOCOL = 6;
export interface ProtocolRange { min: number; max: number }
export const SUPPORTED_PHONE_PROTOCOL: ProtocolRange = { min: MIN_PHONE_PROTOCOL, max: PHONE_PROTOCOL };
/** The most commands one `ask` is about. */
export const ASK_IDS = 100;
export type PhoneKind = 'ios' | 'android' | 'other';
/** Reading needs neither. 'approve' is only given together with 'command'. */
export type Permission = 'command' | 'approve';
export type AlertKind = 'decision' | 'failure' | 'delivery';

/** `n` is the number of the phone's last `alerts` message that the office has taken on this connection, or 0. */
export interface AlertSettings { key: string; kinds: AlertKind[]; stopped: boolean; n: number }

export type FromOffice =
  | { t: 'hello'; v: number; minV?: number; office: string; run: string; nonce: string; lang: string }
  | { t: 'no'; why: 'auth' | 'full' | 'declined' }
  | { t: 'welcome'; v?: number; time: number; can: Permission[]; n: number; snapshot: PhoneSnapshot;
      alerts: AlertSettings }
  /** The alert settings changed. Without the office, which can be 1 MB. */
  | { t: 'alerts'; alerts: AlertSettings }
  | { t: 'update'; n: number; change: Change }
  | { t: 'beat'; time: number }
  | { t: 'outcome' } & CommandOutcome
  /** Several at once: the answer to `ask`, and commands that end together. In one frame, so that they can't add up. */
  | { t: 'outcomes'; outcomes: CommandOutcome[] }
  | { t: 'open'; alert: string; need?: string; job?: string }
  | { t: 'bye'; why: 'quit' | 'sleep' | 'off' | 'removed' | 'replaced' | 'version' };

export type FromPhone =
  | { t: 'auth'; v?: number; minV?: number; device: string; sig: string }
  | { t: 'command'; id: string; expires: number; do: Command }
  | { t: 'ask'; ids: string[] }
  /** `n` rises with each one. The answer repeats it. */
  | { t: 'alerts'; n: number; kinds: AlertKind[]; subscription: PushSubscriptionJSON | null }
  | { t: 'opened'; alert: string }
  | { t: 'front'; visible: boolean };

export type Command =
  | { a: 'tell-bear'; text: string }
  | { a: 'answer'; taskId: string; ref: HumanQARef; text: string; chosen?: number[] }
  | { a: 'steer'; agent: string; start: string; text: string }
  | { a: 'pause' | 'resume' | 'stop'; agent: string; start: string }
  | { a: 'go-on'; job: string; stoppedSeq: number; fresh?: string[] }
  /** To a job that waits for one. `since` is when the question the phone showed was asked. */
  | { a: 'reply'; job: string; since: string; text: string }
  /** `until` is the deadline the phone showed. An app from before it existed leaves it out. */
  | { a: 'approve'; approval: string; digest: string; decision: 'allow' | 'deny'; until?: number };

export type Stage = 'acknowledged' | 'applied' | 'refused' | 'unknown';
/** `paused`: the agent is paused or stopped. `gated`: its tool is blocked. Both only for an approval's "allow". */
export type RefusedWhy = 'expired' | 'answered' | 'gone' | 'changed' | 'not-permitted' | 'not-available'
  | 'invalid' | 'problems' | 'failed' | 'never-arrived' | 'paused' | 'gated';
/** `handed`: an approval's answer reached the engine. The stage is still 'acknowledged'. */
export interface OutcomeDetail { handed?: boolean; by?: 'desktop' | 'phone'; at?: string; problems?: GoOnProblem[] }
/** How far a command got. */
export interface CommandOutcome { id: string; stage: Stage; reason?: RefusedWhy; detail?: OutcomeDetail }

export interface PhoneSnapshot {
  /** `left`: how many jobs were left out because the view was too large to send. Not there when none was. */
  office: { name: string; lang: string; left?: number;
    /** The same for open questions. They are on the computer. */
    leftQuestions?: number };
  people: number;
  needs: Need[]; questions: PhoneQuestion[]; approvals: PhoneApproval[];
  jobs: PhoneJob[]; agents: PhoneAgent[]; controls: PhoneControl[];
  features: Record<'claude' | 'codex', Record<EngineFeature, FeatureAnswer> | null>;
}
export interface PhoneJob {
  id: string; title: string; state: JobState; stage: JobStage; openedAt: string; closedAt?: string;
  result?: string; link?: string; joined?: string; by?: string; names?: Record<string, string>;
  stopped?: { agents: string[]; seq: number };
  /** This phone's own command ID, if it sent the job. */
  sent?: string;
  /** The bear's current turn is about this one. */
  turn?: boolean;
  /** It waits for the person's reply: since when, and the end of what the bear said. */
  asks?: { at: string; text?: string };
  /** Nobody starts this one until that job is gone on with, or closed at the computer. */
  behind?: { job: string; agent: string };
  pieces: { id: string; title: string; owner?: string; state: PieceState; attempt: number; question?: boolean }[];
  events: JobEvent[];
}
export interface PhoneAgent { id: string; name: string; character: string; title: string; engine: string;
  state: AttentionNow['agents'][string]; bear: boolean; start: string | null; work?: string }
export interface PhoneQuestion { taskId: string; ref: HumanQARef; card: string; agent?: string; q: string;
  options?: { label: string; detail?: string }[]; recommended?: number; multi?: boolean;
  earlier: { q: string; a: string; answeredAt?: string }[] }
export interface PhoneApproval { id: string; agent: string; helper?: string; engine: 'claude' | 'codex'; tool: string; at: number; until: number;
  /** How many waiting requests are exactly like this one, itself included. */
  same?: number;
  /** Only for a phone with 'approve'. */
  action?: { digest: string; cwd: string; input: unknown; reason?: string } }
export interface PhoneControl { agent: string; paused: boolean; stopping: boolean; steers: number }

export type Change =
  | { job: PhoneJob } | { dropJob: string } | { office: PhoneSnapshot['office'] }
  | { needs: Need[]; people: number } | { questions: PhoneQuestion[] } | { approvals: PhoneApproval[] }
  | { agents: PhoneAgent[] } | { controls: PhoneControl[] } | { features: PhoneSnapshot['features'] };

// ── Shared by both directions ────────────────────────────────────────────────

const permission = oneOf<Permission>({ command: true, approve: true });
const alertKind = oneOf<AlertKind>({ decision: true, failure: true, delivery: true });
const alertKinds = list(alertKind, 3);

/** A reader chosen by the text in one field. */
function tagged<T>(key: string, readers: Record<string, Reader<T>>): Reader<T> {
  return (v) => {
    const tag = isRecord(v) ? own(v, key) : undefined;
    return typeof tag === 'string' && Object.prototype.hasOwnProperty.call(readers, tag) ? readers[tag](v) : BAD;
  };
}

// ── From a phone ─────────────────────────────────────────────────────────────

/** A command's, a device's, an alert's or an approval's ID. */
const id = matching(/^[A-Za-z0-9_-]{8,64}$/);
/** An ID the office made and the phone hands back: an agent, a card, a job, a terminal. */
const name = words(200);
/** A card's question is whatever an agent wrote; this is far past any real one. */
const question = words(16_384);
/** At most what a P-256 signature takes in DER. Its form is checked with the key, so that every wrong one gets the same answer. */
const signature = matching(/^[A-Za-z0-9_-]{1,96}$/);
const base64url = (length: number): Reader<string> => matching(new RegExp(`^[A-Za-z0-9_-]{${length}}$`));

const refFromPhone = object<HumanQARef>({
  q: question,
  // A card's own words, which may be blank: it only has to come back as it was.
  askedAt: optional(matching(/^[\s\S]{0,200}$/)),
  nth: optional(whole(10_000)),
  labels: optional(list(name, MAX_OPTIONS))
});

const agentCommand = <A extends 'pause' | 'resume' | 'stop'>(a: A) =>
  object<{ a: A; agent: string; start: string }>({ a: exactly(a), agent: name, start: name } as Fields<{ a: A; agent: string; start: string }>);

const command: Reader<Command> = tagged<Command>('a', {
  'tell-bear': object<Extract<Command, { a: 'tell-bear' }>>({ a: exactly('tell-bear'), text: words(PHONE_LIMITS.tellChars) }),
  answer: object<Extract<Command, { a: 'answer' }>>({
    a: exactly('answer'), taskId: name, ref: refFromPhone, text: words(PHONE_LIMITS.answerChars),
    chosen: optional(list(whole(MAX_RAW_OPTIONS - 1), MAX_OPTIONS))
  }),
  steer: object<Extract<Command, { a: 'steer' }>>({ a: exactly('steer'), agent: name, start: name, text: words(PHONE_LIMITS.steerChars) }),
  pause: agentCommand('pause'),
  resume: agentCommand('resume'),
  stop: agentCommand('stop'),
  reply: object<Extract<Command, { a: 'reply' }>>({ a: exactly('reply'), job: name, since: name, text: words(PHONE_LIMITS.answerChars) }),
  'go-on': object<Extract<Command, { a: 'go-on' }>>({ a: exactly('go-on'), job: name, stoppedSeq: whole(), fresh: optional(list(name, 100)) }),
  approve: object<Extract<Command, { a: 'approve' }>>({
    a: exactly('approve'), approval: id, digest: matching(/^[A-Za-z0-9_-]{1,128}$/),
    decision: oneOf<'allow' | 'deny'>({ allow: true, deny: true }),
    until: optional(whole())
  })
});

const subscription = object<PushSubscriptionJSON>({
  endpoint: optional(matching(/^https:\/\/[^\s]{1,2040}$/)),
  expirationTime: optional(nullable(whole())),
  keys: optional(object<Record<string, string>>({ p256dh: base64url(87), auth: base64url(22) } as Fields<Record<string, string>>))
});
/** The type allows a subscription with no address or keys, and nothing could be sent to one. */
const usable: Reader<PushSubscriptionJSON> = (v) => {
  const read = subscription(v);
  return read !== BAD && read.endpoint && read.keys ? read : BAD;
};

function withVersionBounds<T extends { v?: number; minV?: number }>(read: Reader<T>, minAllowed: number): Reader<T> {
  return (v) => {
    const out = read(v);
    if (out === BAD) return BAD;
    if (out.v !== undefined && out.v < minAllowed) return BAD;
    if (out.minV !== undefined && (out.v === undefined || out.minV < 1 || out.minV > out.v)) return BAD;
    return out;
  };
}

const fromPhone: Reader<FromPhone> = tagged<FromPhone>('t', {
  auth: withVersionBounds(
    object<Extract<FromPhone, { t: 'auth' }>>({ t: exactly('auth'), v: optional(whole()), minV: optional(whole()), device: id, sig: signature }),
    MIN_PHONE_PROTOCOL
  ),
  command: object<Extract<FromPhone, { t: 'command' }>>({ t: exactly('command'), id, expires: whole(), do: command }),
  ask: object<Extract<FromPhone, { t: 'ask' }>>({ t: exactly('ask'), ids: list(id, ASK_IDS) }),
  alerts: object<Extract<FromPhone, { t: 'alerts' }>>({ t: exactly('alerts'), n: whole(), kinds: alertKinds, subscription: nullable(usable) }),
  opened: object<Extract<FromPhone, { t: 'opened' }>>({ t: exactly('opened'), alert: id }),
  front: object<Extract<FromPhone, { t: 'front' }>>({ t: exactly('front'), visible: bool })
});

// ── From the office ──────────────────────────────────────────────────────────

const ref = object<HumanQARef>({ q: str, askedAt: optional(str), nth: optional(num), labels: optional(list(str)) });

const need = object<Need>({
  id: str,
  kind: oneOf<NeedKind>({ approval: true, question: true, terminal: true, held: true }),
  agent: optional(str),
  job: optional(str),
  since: num,
  approval: optional(str),
  question: optional(object<{ taskId: string; ref: HumanQARef }>({ taskId: str, ref })),
  why: optional(oneOf<DeskReason>({
    'needs-more': true, 'cannot-show': true, 'not-proven': true, 'no-hook': true, engine: true, 'at-desk': true, 'timed-out': true, 'not-held': true, dropped: true, 'not-taken': true, 'office-closed': true
  })),
  reply: optional(bool as Reader<true>)
});

const phoneQuestion = object<PhoneQuestion>({
  taskId: str,
  ref,
  card: str,
  agent: optional(str),
  q: str,
  options: optional(list(object<{ label: string; detail?: string }>({ label: str, detail: optional(str) }))),
  recommended: optional(num),
  multi: optional(bool),
  earlier: list(object<PhoneQuestion['earlier'][number]>({ q: str, a: str, answeredAt: optional(str) }))
});

const engine = oneOf<'claude' | 'codex'>({ claude: true, codex: true });

const approval = object<PhoneApproval>({
  id: str, agent: str, helper: optional(str), engine, tool: str, at: num, until: num, same: optional(num),
  action: optional(object<NonNullable<PhoneApproval['action']>>({ digest: str, cwd: str, input: anything, reason: optional(str) } as Fields<NonNullable<PhoneApproval['action']>>))
});

const jobState: Record<JobState, true> = { open: true, delivered: true, failed: true, dismissed: true, joined: true, lapsed: true };

const job = object<PhoneJob>({
  id: str,
  title: str,
  state: oneOf<JobState>(jobState),
  stage: oneOf<JobStage>({
    delivered: true, failed: true, dismissed: true, joined: true, lapsed: true,
    asked: true, waiting: true, working: true, blocked: true, question: true, finishing: true, reply: true,
  }),
  openedAt: str,
  closedAt: optional(str),
  result: optional(str),
  link: optional(str),
  joined: optional(str),
  by: optional(str),
  names: optional(map(str)),
  stopped: optional(object<NonNullable<PhoneJob['stopped']>>({ agents: list(str), seq: num })),
  sent: optional(str),
  turn: optional(bool),
  asks: optional(object<NonNullable<PhoneJob['asks']>>({ at: str, text: optional(str) })),
  behind: optional(object<NonNullable<PhoneJob['behind']>>({ job: str, agent: str })),
  pieces: list(object<PhoneJob['pieces'][number]>({
    id: str,
    title: str,
    owner: optional(str),
    state: oneOf<PieceState>({ planned: true, assigned: true, working: true, blocked: true, finished: true, returned: true, dropped: true }),
    attempt: num,
    question: optional(bool)
  })),
  events: list(object<JobEvent>({
    seq: num,
    at: str,
    job: str,
    kind: oneOf<JobEventKind>({
      requested: true, assigned: true, taken: true, blocked: true, question: true, unblocked: true, finished: true, returned: true,
      retried: true, dropped: true, delivered: true, failed: true, dismissed: true, joined: true, lapsed: true, stopped: true, continued: true,
      asks: true, resumed: true
    }),
    piece: optional(str),
    agent: optional(str),
    from: optional(str),
    attempt: optional(num)
  }))
});

const agent = object<PhoneAgent>({
  id: str,
  name: str,
  character: str,
  title: str,
  engine: str,
  state: oneOf<PhoneAgent['state']>({ working: true, idle: true, waiting: true, asleep: true, gone: true, unknown: true }),
  bear: bool,
  start: nullable(str),
  work: optional(str)
});

const control = object<PhoneControl>({ agent: str, paused: bool, stopping: bool, steers: num });

const featureAnswer = object<FeatureAnswer>({
  state: oneOf<FeatureState>({ available: true, 'needs-setup': true, unavailable: true, unknown: true }),
  reason: optional(oneOf<FeatureReason>({
    'sign-in': true, 'claude-computer': true, os: true, 'os-version': true, 'not-offered': true, 'turned-off': true, undocumented: true, 'no-answer': true
  }))
});
const engineAnswers = nullable(object<Record<EngineFeature, FeatureAnswer>>(
  Object.fromEntries(ENGINE_FEATURES.map((f) => [f, featureAnswer])) as Fields<Record<EngineFeature, FeatureAnswer>>
));
const features = object<PhoneSnapshot['features']>({ claude: engineAnswers, codex: engineAnswers });

const office = object<PhoneSnapshot['office']>({ name: str, lang: str, left: optional(whole()), leftQuestions: optional(whole()) });
const needs = list(need);
const questions = list(phoneQuestion);
const approvals = list(approval);
const agents = list(agent);
const controls = list(control);

const snapshot = object<PhoneSnapshot>({ office, people: num, needs, questions, approvals, jobs: list(job), agents, controls, features });

/** One reader for each kind of change, by the field only it has. */
const changes: Record<string, Reader<Change>> = {
  job: object<{ job: PhoneJob }>({ job }),
  dropJob: object<{ dropJob: string }>({ dropJob: str }),
  office: object<{ office: PhoneSnapshot['office'] }>({ office }),
  needs: object<{ needs: Need[]; people: number }>({ needs, people: num }),
  questions: object<{ questions: PhoneQuestion[] }>({ questions }),
  approvals: object<{ approvals: PhoneApproval[] }>({ approvals }),
  agents: object<{ agents: PhoneAgent[] }>({ agents }),
  controls: object<{ controls: PhoneControl[] }>({ controls }),
  features: object<{ features: PhoneSnapshot['features'] }>({ features })
};
const change: Reader<Change> = (v) => {
  if (!isRecord(v)) return BAD;
  const kinds = Object.keys(changes).filter((key) => own(v, key) !== undefined);
  return kinds.length === 1 ? changes[kinds[0]](v) : BAD;
};

const problemKind = <K extends GoOnProblem['kind']>(kind: K, rest: object) =>
  object({ agent: str, kind: exactly(kind), ...rest } as unknown as Fields<GoOnProblem>);
const problem = tagged<GoOnProblem>('kind', {
  running: problemKind('running', { pid: num }),
  gone: problemKind('gone', { path: str }),
  changed: problemKind('changed', { path: str, was: str, now: str }),
  session: problemKind('session', {}),
  failed: problemKind('failed', { why: str })
});

const stage = oneOf<Stage>({ acknowledged: true, applied: true, refused: true, unknown: true });
const refusedWhy = oneOf<RefusedWhy>({
  expired: true, answered: true, gone: true, changed: true, 'not-permitted': true, 'not-available': true,
  invalid: true, problems: true, failed: true, 'never-arrived': true, paused: true, gated: true
});
const outcomeDetail = object<OutcomeDetail>({
  handed: optional(bool), by: optional(oneOf<'desktop' | 'phone'>({ desktop: true, phone: true })), at: optional(str),
  problems: optional(list(problem))
});
const commandOutcome = { id: str, stage, reason: optional(refusedWhy), detail: optional(outcomeDetail) };

const alertSettings = object<AlertSettings>({ key: str, kinds: list(alertKind), stopped: bool, n: whole() });

type Office<T extends FromOffice['t']> = Extract<FromOffice, { t: T }>;
const fromOffice: Reader<FromOffice> = tagged<FromOffice>('t', {
  hello: withVersionBounds(
    object<Office<'hello'>>({ t: exactly('hello'), v: whole(), minV: optional(whole()), office: str, run: str, nonce: str, lang: str }),
    0
  ),
  no: object<Office<'no'>>({ t: exactly('no'), why: oneOf<Office<'no'>['why']>({ auth: true, full: true, declined: true }) }),
  welcome: withVersionBounds(
    object<Office<'welcome'>>({
      t: exactly('welcome'), v: optional(whole()), time: num, can: list(permission), n: whole(), snapshot,
      alerts: alertSettings
    }),
    MIN_PHONE_PROTOCOL
  ),
  alerts: object<Office<'alerts'>>({ t: exactly('alerts'), alerts: alertSettings }),
  update: object<Office<'update'>>({ t: exactly('update'), n: whole(), change }),
  beat: object<Office<'beat'>>({ t: exactly('beat'), time: num }),
  outcome: object<Office<'outcome'>>({ t: exactly('outcome'), ...commandOutcome }),
  outcomes: object<Office<'outcomes'>>({ t: exactly('outcomes'), outcomes: list(object<CommandOutcome>(commandOutcome)) }),
  open: object<Office<'open'>>({ t: exactly('open'), alert: str, need: optional(str), job: optional(str) }),
  bye: object<Office<'bye'>>({
    t: exactly('bye'), why: oneOf<Office<'bye'>['why']>({ quit: true, sleep: true, off: true, removed: true, replaced: true, version: true })
  })
});

// ── The doors ────────────────────────────────────────────────────────────────

/** Null: refuse it. The caller has already limited the message's size. */
export function readFromPhone(v: unknown): FromPhone | null {
  const read = fromPhone(v);
  return read === BAD ? null : read;
}

export function readFromOffice(v: unknown): FromOffice | null {
  const read = fromOffice(v);
  return read === BAD ? null : read;
}

/** What a phone that was let in needs to come back. */
export interface Paired {
  type: 'paired'; channelId: string; phoneTicket: string; expiresAt: number; renewalToken: string; deviceId: string; deviceName: string;
}
/** The ticket has any form: the relay made it, and the phone asks for another if it is no good. Without the rest the pairing would be useless. */
const paired = object<Paired>({
  type: exactly('paired'), channelId: matching(CHANNEL_ID_RE), phoneTicket: str, expiresAt: num, renewalToken: matching(TICKET_RE),
  deviceId: id, deviceName: name
});
export function readPaired(v: unknown): Paired | null {
  const read = paired(v);
  return read === BAD ? null : read;
}

/** Negotiate the highest mutually supported inner protocol version, rejecting downgrades and malformed ranges. */
export function negotiatePhoneVersion(
  offered: { v: number; minV?: number },
  supported: ProtocolRange = SUPPORTED_PHONE_PROTOCOL
): number | null {
  if (!Number.isSafeInteger(offered.v) || offered.v < 1) return null;
  const offeredMin = offered.minV ?? offered.v;
  if (!Number.isSafeInteger(offeredMin) || offeredMin < 1 || offeredMin > offered.v) return null;
  if (!Number.isSafeInteger(supported.min) || !Number.isSafeInteger(supported.max) || supported.min < 1 || supported.min > supported.max) return null;
  const low = Math.max(offeredMin, supported.min);
  const high = Math.min(offered.v, supported.max);
  return low <= high ? high : null;
}

/** Which of two ends is too old for the other. Null when they have a version in common, or a range makes no sense. */
export function olderEnd(theirs: ProtocolRange, ours: ProtocolRange): 'theirs' | 'ours' | null {
  if (theirs.min > theirs.max) return null;
  if (theirs.max < ours.min) return 'theirs';
  return theirs.min > ours.max ? 'ours' : null;
}

/** Verify that `welcome.v` (when present) matches the negotiated protocol version and is not downgraded. */
export function verifyNegotiatedWelcome(
  welcome: Extract<FromOffice, { t: 'welcome' }>,
  expectedVersion: number,
  supported: ProtocolRange = SUPPORTED_PHONE_PROTOCOL
): boolean {
  if (welcome.v === undefined) return true;
  if (!Number.isSafeInteger(welcome.v)) return false;
  return welcome.v >= supported.min && welcome.v <= supported.max && welcome.v === expectedVersion;
}

/** What a phone's identity key signs at every connection, in the 'identity' statement (`phoneKeys.ts`). */
export function signedText(o: { office: string; run: string; nonce: string; device: string }): string {
  return ['office-species-phone-2', o.office, o.run, o.nonce, o.device].join('\n');
}
