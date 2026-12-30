/**
 * What happened to each request, from the moment the bear gets it to the one
 * final result he hands back.
 *
 * A job is one request. Its pieces are the work given out for it. A piece can
 * be on the task board, in the mail, or both, so a card marked done and a
 * "done" message about the same work count once. Everything that changes adds an
 * event with a number that only goes up: a window that knows the last number it
 * saw can catch up without showing anything twice.
 *
 * Only the bear's own "done" to the human delivers a job, and only his "refuse"
 * gives one up. A quiet terminal and
 * an empty board say nothing about it.
 *
 * Plain data in, plain data out. src/main/jobHistory.ts saves it and feeds it.
 */
import { openQuestion } from './humanAsk';
import { redactSecrets } from './redactSecrets';

export type JobState =
  | 'open' | 'delivered'
  /** The bear says it can't be done. `result` is why. */
  | 'failed'
  /** The person closed it. */
  | 'dismissed'
  /** It turned out to be more of another job (`joined`). */
  | 'joined'
  /** The bear was asked something else and never recorded any work for it. */
  | 'lapsed';

export type PieceState =
  | 'planned' | 'assigned' | 'working' | 'blocked' | 'finished'
  /** The agent said no. */
  | 'returned'
  /** Its card was deleted, or the bear delivered without it. */
  | 'dropped';

export type JobEventKind =
  | 'requested' | 'assigned' | 'taken' | 'blocked' | 'question' | 'unblocked'
  | 'finished' | 'returned' | 'retried' | 'dropped'
  | 'delivered' | 'failed' | 'dismissed' | 'joined' | 'lapsed'
  /** The app closed in the middle of it, and later the person said to go on. */
  | 'stopped' | 'continued'
  /** The bear stopped with it still open, and later something moved it again. */
  | 'asks' | 'resumed';

export interface JobEvent {
  seq: number;
  at: string;
  job: string;
  kind: JobEventKind;
  piece?: string;
  /** Who did it. */
  agent?: string;
  /** Who gave the work out. */
  from?: string;
  /** Which try this is, from 1. */
  attempt?: number;
}

export interface JobPiece {
  id: string;
  title: string;
  owner?: string;
  state: PieceState;
  attempt: number;
  /** It waits on the person's answer. */
  question?: boolean;
  card?: string;
  /** What the bear called the card before the harness gave it a key. */
  alias?: string;
  /** The card's status when last seen, so only a change counts. */
  cardStatus?: string;
  /** What the message called it, until a card by that name turns up. */
  work?: string;
  /** The messages that gave out this try, and the ones before it. */
  mail: string[];
  oldMail: string[];
  conversation?: string;
  /** The last tool its owner finished with, for picking up after a restart. */
  seen?: { at: string; tool: string };
  /** Where its owner's files stood then. */
  place?: WorkPlace;
}

export interface WorkPlace { path: string; repo?: string; branch?: string; commit?: string }

/** Why somebody can't simply go on. */
export type GoOnProblem = { agent: string } & (
  | { kind: 'running'; pid: number }
  | { kind: 'gone'; path: string }
  | { kind: 'changed'; path: string; was: string; now: string }
  | { kind: 'session' }
  | { kind: 'failed'; why: string });
export interface GoOnAnswer { ok: boolean; problems: GoOnProblem[] }
/** What the person decided, by agent: a folder to work in, and who starts a new session. */
export interface GoOnHow { folders?: Record<string, string>; fresh?: string[] }

export interface Job {
  id: string;
  title: string;
  state: JobState;
  openedAt: string;
  closedAt?: string;
  /** The bear's one line result, or why there isn't one. */
  result?: string;
  /** Where the result is: an https address, or a file's full path. */
  link?: string;
  joined?: string;
  /** The message that asked, when it came by mail. */
  mail?: string;
  /** Messages about this job that the bear received. */
  replies: string[];
  pieces: JobPiece[];
  events: JobEvent[];
  /** Asked of this agent directly, not of the bear. */
  by?: string;
  /** What everyone in it was called, for after a temp has left. */
  names?: Record<string, string>;
  /** Whose work was cut off when the app closed. Nobody's mail wakes them until the person says to go on. */
  stopped?: string[];
  /** The bear ended a turn with this still open and nothing else to move it, so it waits for the person. */
  asks?: JobAsks;
  /** The bear's turn on it has ended, and it isn't clear yet whether it waits. Saved, so a restart keeps it. */
  ending?: { at: string; text?: string };
}

/** Since when, who stopped, and the end of what they last said. */
export interface JobAsks { at: string; by: string; text?: string }

const ASKS_MAX = 1500;
/** Events that say something is moving a job again, or that it's over. */
const MOVED: ReadonlySet<JobEventKind> = new Set(['assigned', 'taken', 'blocked', 'question', 'retried', 'delivered', 'failed', 'dismissed', 'joined', 'lapsed', 'stopped']);

/** Was there a question in the end of what was said? */
export const askedSomething = (text: string | undefined): boolean => /[?？؟]/.test(text?.slice(-300) ?? '');

/** The end of what an agent said, which is where the question is, with no secrets in it. */
function lastWords(said: unknown): string | undefined {
  // eslint-disable-next-line no-control-regex
  const all = redactSecrets(typeof said === 'string' ? said : '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]+/g, ' ').trim();
  const letters = [...all];
  return (letters.length > ASKS_MAX ? `…${letters.slice(1 - ASKS_MAX).join('')}` : all) || undefined;
}

export interface JobData {
  version: 1; seq: number; next: number; jobs: Job[];
  /** Jobs ever delivered here: one each, however much work they took. It outlives the jobs themselves. */
  stamps?: number;
  /** The job the bear's turn is about, while it lasts. */
  turn?: string;
}

/** What changed, and the jobs it changed. */
export interface JobChange {
  seq: number; events: JobEvent[]; jobs: Job[]; stamps: number;
  /** `JobBook.behind`, as things stand. */
  behind?: Record<string, JobBehind>;
}

/** Who holds a new job up, and the job of theirs that waits for the person. */
export interface JobBehind { job: string; agent: string }

/** The parts of a hive message this reads. */
export interface JobMail {
  id: string;
  from: string;
  to: string;
  act: string;
  subject?: string;
  body?: string;
  conversation?: string;
  in_reply_to?: string | null;
  work?: string;
  job?: string;
  joins?: string;
  final?: boolean;
  link?: string;
  /** The conversation this request goes on from: the same work, tried again by another temp. */
  after?: string;
  /** From the bear: what was taken as an answer about `job` is a new request. */
  new_job?: boolean;
}

export interface JobCard {
  id?: unknown;
  alias?: unknown;
  title?: unknown;
  status?: unknown;
  assignee?: unknown;
  job?: unknown;
  humanQA?: unknown;
}

export interface MailContext {
  godId: string;
  /** Who took delivery. Mail that bounced gave nobody any work. */
  delivered: readonly string[];
  /** The job the bear's current turn is about, if that's known. */
  current: string | null;
  /** Senders who speak for the person. */
  people: ReadonlySet<string>;
  /** Can we tell when this agent reads its mail? */
  seesPickup?: (agent: string) => boolean;
}

/** Something the bear has to be told. */
export interface JobNotice { job: string | null; subject: string; body: string; to?: string }

export const JOBS_KEPT = 100;
const MAIL_KEPT = 50;
const TITLE_MAX = 120;
const SYSTEM = new Set(['', 'system', 'scheduler', 'breaker', 'heartbeat']);
const JOB_ID = /^job-\d+$/;

/** The first line that says something, short and with no secrets in it. */
export function jobTitle(text: unknown): string {
  const line = redactSecrets(typeof text === 'string' ? text : '')
    .split(/[\r\n]+/)
    // eslint-disable-next-line no-control-regex
    .map((l) => l.replace(/<\/?pasted_content[^>]*>/g, '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').replace(/\s+/g, ' ').trim())
    .find(Boolean) ?? '';
  const letters = [...line];
  return letters.length > TITLE_MAX ? `${letters.slice(0, TITLE_MAX - 1).join('')}…` : line;
}

/** Where a result is, if it's somewhere we'd take a person: never a scheme that runs something, or a secret. */
export function jobLink(link: unknown): string | undefined {
  const at = typeof link === 'string' ? link.trim() : '';
  // eslint-disable-next-line no-control-regex
  if (!at || at.length > 2048 || /[\x00-\x1f\x7f]/.test(at) || redactSecrets(at) !== at) return undefined;
  // Two slashes, either way round, are another computer's on Windows, and looking there signs you in to it.
  return /^https:\/\/[^\s/]\S*$/i.test(at) || /^(?:\/(?![\\/])|~\/|[a-z]:[\\/])/i.test(at) ? at : undefined;
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
/** Given out and not finished. Blocked work is waiting for something else. */
export const unfinished = (p: JobPiece): boolean => p.state === 'assigned' || p.state === 'working';
const over = (p: JobPiece): boolean => p.state === 'finished' || p.state === 'dropped';
const pushCapped = (list: string[], id: string): void => {
  if (!list.includes(id)) list.push(id);
  if (list.length > MAIL_KEPT) list.splice(0, list.length - MAIL_KEPT);
};

export const emptyJobs = (next = 1): JobData => ({ version: 1, seq: 0, next, jobs: [] });

const stampsIn = ({ stamps, jobs }: JobData): number =>
  (Number.isInteger(stamps) && stamps! >= 0 ? stamps! : jobs.filter((j) => j.state === 'delivered').length);

export function isJobData(v: unknown): v is JobData {
  const d = v as JobData | null;
  return !!d && typeof d === 'object' && d.version === 1 && Number.isInteger(d.seq) && Number.isInteger(d.next) && Array.isArray(d.jobs)
    && d.jobs.every((j) => !!j && JOB_ID.test(j.id) && Array.isArray(j.pieces) && Array.isArray(j.events) && Array.isArray(j.replies));
}

export class JobBook {
  /** Cards on the board at the last look. A card that was already there isn't
   *  the current turn's work. */
  private known: Set<string> | null = null;
  private fresh: JobEvent[] = [];
  /** Who the person has let go on with something since the app started. The rest of
   *  what they were cut off in still waits, so only its mail is held back. */
  private going = new Set<string>();

  constructor(readonly data: JobData = emptyJobs(), private now: () => number = Date.now) {
    // An office from before there were stamps gets them for the jobs it still remembers.
    data.stamps = stampsIn(data);
  }

  get stamps(): number { return stampsIn(this.data); }

  /** The events since the last call, for whoever saves and announces them. */
  take(): JobEvent[] {
    const out = this.fresh;
    this.fresh = [];
    return out;
  }

  // ── Closing the app in the middle of things ───────────────────────────────

  /** The app has just started, so nobody is at work. Mark what was cut off. */
  interrupt(godId: string): void {
    for (const job of this.open()) {
      const who = new Set(job.stopped ?? []);
      for (const p of job.pieces) if (p.owner && unfinished(p)) who.add(p.owner);
      if (this.find(this.data.turn) === job) who.add(godId);
      if (!who.size) continue;
      const had = !!job.stopped;
      job.stopped = [...who];
      if (!had) this.add(job, 'stopped');
    }
    delete this.data.turn;
  }

  /** Is this agent waiting for the person to say go on? One word about any of its jobs lets it work. */
  holds(agent: string, godId: string): boolean {
    return !this.going.has(agent) && this.open().some((j) => this.stops(j, agent, godId));
  }

  private stops(job: Job, agent: string, godId: string): boolean {
    return !!job.stopped?.includes(agent) && (agent === godId || job.pieces.some((p) => p.owner === agent && unfinished(p)));
  }

  /**
   * The open jobs that nobody will start until the person goes on with another, or closes it: asked of the
   * bear while he is held, or given out only to people who are.
   */
  behind(godId: string): Record<string, JobBehind> {
    const blocker = (agent: string): Job | undefined => (this.holds(agent, godId) ? this.open().find((j) => this.stops(j, agent, godId)) : undefined);
    const behind: Record<string, JobBehind> = {};
    for (const job of this.open()) {
      if (job.stopped || job.by) continue;
      const live = job.pieces.filter((p) => p.state !== 'dropped');
      // One he was typed to about, with no mail, let him go already.
      const who = !live.length ? (job.mail ? [godId] : []) : live.every((p) => p.state === 'assigned' && p.owner) ? live.map((p) => p.owner!) : [];
      if (who.length && who.every(blocker)) behind[job.id] = { job: blocker(who[0])!.id, agent: who[0] };
    }
    return behind;
  }

  /**
   * Which unread mail goes with a job being closed, and with those joined into it: what the person asked, and
   * requests that name it. A hand-out that names no job was only counted under one on a guess, so it stays.
   */
  takenBack(id: string): (msg: { id?: string; job?: string; act?: string }) => boolean {
    const jobs = this.find(id) ? [id] : [];
    // A joined job may have had others joined into it first.
    for (let i = 0; i < jobs.length; i++) for (const j of this.data.jobs) if (j.joined === jobs[i]) jobs.push(j.id);
    // Not `find`, which answers for a joined job with the one it was joined into.
    const asked = new Set(this.data.jobs.filter((j) => jobs.includes(j.id)).map((j) => j.mail));
    return (msg) => (!!msg.id && asked.has(msg.id)) || (msg.act === 'request' && !!msg.job && jobs.includes(msg.job));
  }

  /** The jobs where this agent's work still waits for the person. */
  waiting(agent: string): Job[] {
    return this.open().filter((j) => j.stopped?.includes(agent) && j.pieces.some((p) => p.owner === agent && unfinished(p)));
  }

  /** Is this mail about work that still waits? */
  mailWaits(agent: string, msg: { id?: string; job?: string }): boolean {
    const jobs = this.waiting(agent);
    return jobs.length > 0 && jobs.some((j) => j === (msg.job ? this.find(msg.job) : undefined)
      || j.pieces.some((p) => p.owner === agent && unfinished(p) && !!msg.id && p.mail.includes(msg.id)));
  }

  /** The person typed to them, which is as good as pressing the button. Returns the work it let go on. */
  spoken(agent: string): Job[] {
    const jobs = this.open().filter((j) => j.stopped?.includes(agent));
    for (const job of jobs) {
      job.stopped = job.stopped!.filter((a) => a !== agent);
      if (!job.stopped.length) this.goOn(job);
    }
    if (jobs.length) this.going.add(agent);
    return jobs;
  }

  /** Go on with a job. Returns whose work was cut off, or null when none was. */
  carryOn(id: string): { job: Job; who: string[] } | null {
    const job = this.find(id);
    if (job?.state !== 'open' || !job.stopped) return null;
    const who = job.stopped;
    for (const agent of who) this.going.add(agent);
    this.goOn(job);
    return { job, who };
  }

  /** They couldn't go on after all, so their work waits again. */
  holdAgain(agent: string): boolean {
    let any = false;
    this.going.delete(agent);
    for (const job of this.open()) {
      if (!job.pieces.some((p) => p.owner === agent && unfinished(p))) continue;
      any = true;
      if (job.stopped?.includes(agent)) continue;
      const had = !!job.stopped;
      job.stopped = [...(job.stopped ?? []), agent];
      if (!had) this.add(job, 'stopped');
    }
    return any;
  }

  private goOn(job: Job): void {
    delete job.stopped;
    this.add(job, 'continued');
  }

  /** An agent has finished with a tool. */
  saw(agent: string, tool: string, place?: WorkPlace): 'moved' | 'same' | null {
    let any: 'moved' | 'same' | null = null;
    for (const { job, piece } of this.all()) {
      if (job.state !== 'open' || piece.owner !== agent || piece.state !== 'working') continue;
      // Where the files stand is the same for all their work. What they last did belongs to the work they're on.
      if (tool && !job.stopped?.includes(agent)) piece.seen = { at: this.stamp(), tool: tool.slice(0, 80) };
      const moved = !!place && JSON.stringify(place) !== JSON.stringify(piece.place);
      if (moved) piece.place = place;
      if (moved || !any) any = moved ? 'moved' : 'same';
    }
    return any;
  }

  /** A job by its ID, or the one it was joined to. */
  find(id: unknown): Job | undefined {
    let job = this.data.jobs.find((j) => j.id === id);
    for (let hops = 0; job?.state === 'joined' && hops < 20; hops++) job = this.data.jobs.find((j) => j.id === job!.joined);
    return job;
  }

  open(): Job[] {
    return this.data.jobs.filter((j) => j.state === 'open');
  }

  // ── What the person asks for ──────────────────────────────────────────────

  /** A request. `mail` is the message it came in, or nothing when it was typed.
   *  `busy` when the bear was still on his last turn. */
  request(words: string, mail?: string, busy = false, by?: string): Job {
    const had = mail ? this.data.jobs.find((j) => j.mail === mail) : undefined;
    if (had) return had;
    const title = jobTitle(words);
    if (!mail) {
      // The CLI can report one prompt twice.
      const last = this.data.jobs.at(-1);
      if (last && !last.mail && last.by === by && last.title === title && last.events.length === 1 && this.now() - Date.parse(last.openedAt) < 3000) return last;
      if (!busy) for (const j of this.open()) if (!j.mail && !j.pieces.length && j.by === by) this.close(j, 'lapsed');
    }
    const job: Job = {
      id: `job-${this.data.next++}`, title, state: 'open', openedAt: this.stamp(),
      ...(mail ? { mail } : {}), ...(by ? { by } : {}), replies: [], pieces: [], events: []
    };
    this.data.jobs.push(job);
    this.add(job, 'requested');
    this.prune();
    return job;
  }

  /** Someone typed to a worker. More of what it's still doing is the same job,
   *  and so is anything said about work the bear gave it (null). */
  direct(agent: string, words: string, busy: boolean): Job | null {
    const mine = this.open().filter((j) => j.by === agent && (busy || j.pieces.length)).at(-1);
    if (mine) return mine;
    if (this.all().some(({ job, piece }) => job.state === 'open' && piece.owner === agent && !over(piece))) return null;
    return this.request(words, undefined, busy, agent);
  }

  /** An agent asked directly has used a tool, so it isn't only chatting. */
  begin(agent: string, id: string): void {
    const job = this.find(id);
    if (job?.by === agent && job.state === 'open' && !job.pieces.length) this.start(job, this.addPiece(job, job.title, agent));
  }

  dismiss(id: string): boolean {
    const job = this.find(id);
    if (!job || (job.state !== 'open' && job.state !== 'lapsed')) return false;
    this.close(job, 'dismissed');
    return true;
  }

  // ── Waiting for the person ────────────────────────────────────────────────

  /** Is there nothing left in this job that could move it without the person? */
  canAsk(job: Job): boolean {
    return job.state === 'open' && !job.by && !job.stopped && !job.pieces.some((p) => unfinished(p) || (p.state === 'blocked' && p.question));
  }

  /** His turn on it has ended with this said. */
  endTurn(job: Job, said?: string): void {
    const text = lastWords(said);
    job.ending = { at: this.stamp(), ...(text ? { text } : {}) };
  }

  /** The bear stopped here, and this is what he last said. */
  ask(job: Job, by: string, said?: string): void {
    const text = lastWords(said);
    this.waitsFor(job, { at: this.stamp(), by, ...(text ? { text } : {}) });
  }

  /** It waits again, for what it waited for before: the same question, asked when it was. */
  waitsFor(job: Job, asks: JobAsks): void {
    delete job.ending;
    job.asks = asks;
    this.add(job, 'asks', undefined, undefined, asks.by);
  }

  /** It doesn't wait any more. Returns what it was waiting with. */
  resume(job: Job): JobAsks | undefined {
    const was = job.asks;
    if (!was) return undefined;
    delete job.asks;
    this.add(job, 'resumed');
    return was;
  }

  // ── Mail ──────────────────────────────────────────────────────────────────

  /** An agent was shown these messages. The bear's own answer: which job they
   *  were about, when it was only one. */
  read(agent: string, ids: readonly string[], godId: string): string | null {
    const about = new Set<string>();
    for (const job of this.data.jobs) {
      for (const p of job.pieces) {
        if (p.owner === agent && p.state === 'assigned' && ids.some((id) => p.mail.includes(id))) this.start(job, p);
      }
      if (agent === godId && job.state === 'open' && ids.some((id) => id === job.mail || job.replies.includes(id))) about.add(job.id);
    }
    return about.size === 1 ? [...about][0] : null;
  }

  /** One routed message. */
  mail(msg: JobMail, ctx: MailContext): JobNotice | null {
    if (SYSTEM.has(msg.from)) return null;
    const toGod = msg.to === 'god' || msg.to === 'human' || msg.to === ctx.godId;
    if (ctx.people.has(msg.from)) {
      if (toGod && msg.act === 'request' && !msg.in_reply_to) this.request(msg.body || msg.subject || '', msg.id);
      else {
        // An answer to a job that waits for one: not a new job.
        const job = toGod ? this.find(msg.job) : undefined;
        if (job?.asks) {
          if (ctx.delivered.includes(ctx.godId)) pushCapped(job.replies, msg.id);
          this.resume(job);
        }
      }
      return null;
    }
    if (msg.from === ctx.godId && msg.to === 'human') return this.toHuman(msg, ctx);
    const own = msg.to === 'human' ? (msg.job ? this.find(msg.job) : this.open().find((j) => j.by === msg.from)) : undefined;
    if (own?.by === msg.from) {
      const piece = own.pieces.find((p) => p.owner === msg.from && p.title === own.title);
      if (msg.act === 'done' && piece) this.finish(own, piece);
      const notice = this.toHuman({ ...msg, job: own.id }, ctx);
      return notice && { ...notice, to: msg.from };
    }
    if (msg.act === 'request' && !toGod) { this.assign(msg, ctx); return null; }

    const hit = this.replyTo(msg, ctx);
    const job = hit?.job ?? this.find(msg.job);
    if (job && ctx.delivered.includes(ctx.godId)) pushCapped(job.replies, msg.id);
    if (!hit || hit.stale) return null;
    if (msg.act === 'done') this.finish(hit.job, hit.piece);
    else if (msg.act === 'agree') { if (hit.piece.state === 'assigned') this.start(hit.job, hit.piece); }
    else if (msg.act === 'refuse' && !over(hit.piece) && hit.piece.state !== 'returned') {
      hit.piece.state = 'returned';
      this.add(hit.job, 'returned', hit.piece);
    }
    return null;
  }

  private toHuman(msg: JobMail, ctx: MailContext): JobNotice | null {
    if (msg.joins) {
      const from = this.find(msg.job), into = this.find(msg.joins);
      if (from && into && from !== into && (from.state === 'open' || from.state === 'lapsed') && (into.state === 'open' || into.state === 'lapsed')) {
        this.revive(into);
        this.join(from, into);
      }
      return null;
    }
    if (msg.act === 'refuse') return this.giveUp(msg);
    if (msg.act !== 'done') return null;
    const open = this.open().filter((j) => !j.by);
    const job = msg.job ? this.find(msg.job) : this.find(ctx.current) ?? (open.length === 1 ? open[0] : undefined);
    if (!job) {
      return open.length || msg.job ? this.which(msg, 'Which job is finished?') : null;
    }
    // Said twice, or after the person closed it: there's one result.
    if (job.state !== 'open' && job.state !== 'lapsed') return null;
    const left = job.pieces.filter((p) => !over(p));
    if (left.length && msg.final !== true) {
      return {
        job: job.id,
        subject: `${job.id} still has work open`,
        body: `You reported ${job.id} finished, but this is still open: ${left.map((p) => `${p.card ?? p.title} (${p.owner ?? 'nobody'}, ${p.state})`).join('; ')}. `
          + 'It has not been marked delivered. When that work is done, or its cards are, send your "done" again. If it is no longer needed, send it now with "final": true.'
      };
    }
    for (const p of left) { p.state = 'dropped'; delete p.question; this.add(job, 'dropped', p); }
    job.result = jobTitle(msg.subject || msg.body);
    const link = jobLink(msg.link);
    if (link) job.link = link;
    this.close(job, 'delivered', msg.from);
    return null;
  }

  /** It can't be done. He has to say which, because there's no taking it back. */
  private giveUp(msg: JobMail): JobNotice | null {
    const job = this.find(msg.job);
    if (!job) return this.open().some((j) => !j.by) || msg.job ? this.which(msg, "Which job can't be done?") : null;
    if (job.state !== 'open') return null;
    for (const p of job.pieces.filter((p) => !over(p))) { p.state = 'dropped'; delete p.question; this.add(job, 'dropped', p); }
    job.result = jobTitle(msg.subject || msg.body);
    this.close(job, 'failed', msg.from);
    return null;
  }

  /** Asks the bear to say it again, about a job there is. */
  private which(msg: JobMail, subject: string): JobNotice {
    const open = this.open().filter((j) => !j.by);
    return { job: null, subject, body: `Your "${msg.act}" to the human named ${msg.job ? `"${msg.job}", which isn't a job` : 'no job'}. Send it again with "job" set to one of: ${open.map((j) => `${j.id} (${j.title})`).join('; ') || 'none are open'}.` };
  }

  private assign(msg: JobMail, ctx: MailContext): void {
    if (msg.to === 'broadcast' || !ctx.delivered.includes(msg.to)) return;
    const known = this.pieceFor(msg, msg.to);
    // Work passed along stays with the job it came from.
    const thread = known?.job ?? this.all().find(({ piece }) =>
      piece.owner === msg.from && ((msg.in_reply_to && piece.mail.includes(msg.in_reply_to)) || (msg.conversation && piece.conversation === msg.conversation)))?.job;
    const theirs = new Set(this.all().filter(({ job: j, piece }) => j.state === 'open' && piece.owner === msg.from && !over(piece)).map(({ job: j }) => j));
    const job = this.find(msg.job) ?? (thread?.state === 'open' ? thread : undefined)
      ?? (msg.from === ctx.godId ? this.find(ctx.current) : theirs.size === 1 ? [...theirs][0] : undefined);
    if (!job || (job.state !== 'open' && job.state !== 'lapsed')) return;
    this.revive(job);

    let piece = known && known.job === job ? known.piece : undefined;
    if (!piece && !msg.work) {
      // A card made for this agent just before the message is the same work.
      const waiting = job.pieces.filter((p) => p.owner === msg.to && p.card && !p.mail.length && !over(p));
      if (waiting.length === 1) piece = waiting[0];
    }
    if (!piece) {
      piece = this.addPiece(job, jobTitle(msg.subject || msg.body), msg.to);
      this.add(job, 'assigned', piece, msg.from);
    } else if (piece.owner !== msg.to || over(piece) || piece.state === 'returned') {
      this.again(job, piece, msg.to, msg.from);
    }
    pushCapped(piece.mail, msg.id);
    if (msg.conversation) piece.conversation = msg.conversation;
    if (msg.work && !piece.card) piece.work = msg.work;
  }

  /** The piece a request to `owner` is about, if it was given out before. */
  private pieceFor(msg: JobMail, owner: string): { job: Job; piece: JobPiece } | undefined {
    const all = this.all().sort((a, b) => Number(b.job.state === 'open') - Number(a.job.state === 'open'));
    return all.find(({ piece }) => !!msg.work && this.called(piece, msg.work))
      ?? all.find(({ job, piece }) => job.state === 'open' && piece.owner === owner && !msg.work && !!msg.conversation && piece.conversation === msg.conversation)
      ?? all.find(({ job, piece }) => job.state === 'open' && !!msg.after && piece.conversation === msg.after);
  }

  /** The piece an agent's message is about. `stale` when it answers an earlier try. */
  private replyTo(msg: JobMail, ctx: MailContext): { job: Job; piece: JobPiece; stale?: boolean } | undefined {
    const mine = this.all().filter(({ job, piece }) => job.state === 'open' && piece.owner === msg.from);
    if (msg.in_reply_to) {
      const now = mine.find(({ piece }) => piece.mail.includes(msg.in_reply_to!));
      if (now) return now;
      const before = mine.find(({ piece }) => piece.oldMail.includes(msg.in_reply_to!));
      if (before) return { ...before, stale: true };
    }
    const named = (msg.work ? mine.find(({ piece }) => this.called(piece, msg.work!)) : undefined)
      ?? (msg.conversation ? mine.find(({ piece }) => piece.conversation === msg.conversation) : undefined);
    const live = mine.filter(({ job, piece }) => !over(piece) && (!msg.job || job === this.find(msg.job)));
    const hit = named ?? (live.length === 1 ? live[0] : undefined);
    // A new try nobody has started: this is the last one's message, come late.
    if (hit && hit.piece.attempt > 1 && hit.piece.state === 'assigned' && ctx.seesPickup?.(msg.from)) return { ...hit, stale: true };
    return hit;
  }

  private called(piece: JobPiece, name: string): boolean {
    return piece.card === name || piece.alias === name || piece.id === name || (!piece.card && piece.work === name);
  }

  // ── The board ─────────────────────────────────────────────────────────────

  /** The whole board. Only pass one that was read: an unreadable board isn't an empty one. */
  board(cards: readonly JobCard[], current: string | null): void {
    const seen = new Set<string>();
    for (const card of cards) {
      const id = text(card?.id);
      if (!id) continue;
      seen.add(id);
      this.card(id, card, this.known && !this.known.has(id) && !this.known.has(text(card.alias) ?? id) ? current : null);
    }
    this.known = seen;
    for (const { job, piece } of this.all()) {
      if (job.state !== 'open' || !piece.card || over(piece) || seen.has(piece.card)) continue;
      piece.state = 'dropped';
      delete piece.question;
      this.add(job, 'dropped', piece);
    }
  }

  private card(id: string, card: JobCard, current: string | null): void {
    const status = text(card.status) ?? 'todo';
    const owner = text(card.assignee);
    const alias = text(card.alias);
    const named = this.find(card.job);
    const mine = ({ piece }: { piece: JobPiece }): boolean => this.called(piece, id) || (!!alias && this.called(piece, alias));
    const held = this.all().filter(mine);
    let hit = held.find(({ job }) => job.state === 'open') ?? held.at(-1);

    if (hit && named && named !== hit.job && named.state === 'open' && hit.job.state === 'open') {
      // The bear has said which job it's for since we guessed.
      hit.job.pieces.splice(hit.job.pieces.indexOf(hit.piece), 1);
      hit.piece.id = this.pieceId(named);
      named.pieces.push(hit.piece);
      hit = { job: named, piece: hit.piece };
      this.add(named, 'assigned', hit.piece);
    }
    if (hit && hit.job.state !== 'open') {
      // Reopened after its job ended, it belongs to what the bear is on now.
      const moved = hit.piece.cardStatus !== status;
      hit.piece.cardStatus = status;
      if (!moved || status === 'done') return;
      const next = named?.state === 'open' ? named : this.find(current);
      if (next?.state !== 'open') return;
      hit = undefined;
      current = next.id;
    }

    let piece = hit?.piece;
    const job = hit?.job ?? (named?.state === 'open' || named?.state === 'lapsed' ? named : status === 'done' ? undefined : this.find(current));
    if (!job || (job.state !== 'open' && job.state !== 'lapsed')) return;
    this.revive(job);
    if (!piece) {
      const waiting = job.pieces.filter((p) => !p.card && !over(p) && !!owner && p.owner === owner);
      if (waiting.length === 1) piece = waiting[0];
    }
    if (!piece) {
      piece = this.addPiece(job, jobTitle(card.title) || id, owner);
      if (owner) this.add(job, 'assigned', piece);
    }
    piece.card = id;
    if (alias) piece.alias = alias;
    delete piece.work;
    piece.title = jobTitle(card.title) || piece.title;

    const before = piece.cardStatus;
    piece.cardStatus = status;
    if (owner && owner !== piece.owner) {
      if (piece.owner && piece.state !== 'finished') this.again(job, piece, owner);
      else if (!piece.owner) { piece.owner = owner; if (piece.state === 'planned') piece.state = 'assigned'; this.add(job, 'assigned', piece); }
    }
    if (status === 'done') { this.finish(job, piece); return; }
    if (before === 'done' || piece.state === 'dropped') this.again(job, piece, piece.owner);

    const asks = !!openQuestion(card as { humanQA?: unknown; status?: unknown });
    const asked = piece.question === true;
    if (asks) piece.question = true; else delete piece.question;
    if (asks && !asked) {
      piece.state = 'blocked';
      this.add(job, 'question', piece);
    } else if (status === 'blocked') {
      if (before !== 'blocked') { piece.state = 'blocked'; this.add(job, 'blocked', piece); }
    } else if (piece.state === 'blocked' && !asks) {
      piece.state = status === 'doing' ? 'working' : piece.owner ? 'assigned' : 'planned';
      this.add(job, 'unblocked', piece);
    } else if (status === 'doing' && before !== 'doing' && (piece.state === 'assigned' || piece.state === 'planned')) {
      this.start(job, piece);
    }
  }

  // ── Changes ───────────────────────────────────────────────────────────────

  private all(): Array<{ job: Job; piece: JobPiece }> {
    return this.data.jobs.flatMap((job) => job.pieces.map((piece) => ({ job, piece })));
  }

  private pieceId(job: Job): string {
    const used = job.pieces.map((p) => Number(p.id.split('.').at(-1)) || 0);
    const old = job.events.map((e) => Number(e.piece?.split('.').at(-1)) || 0);
    return `${job.id}.${Math.max(0, ...used, ...old) + 1}`;
  }

  private addPiece(job: Job, title: string, owner?: string): JobPiece {
    const piece: JobPiece = { id: this.pieceId(job), title, ...(owner ? { owner } : {}), state: owner ? 'assigned' : 'planned', attempt: 1, mail: [], oldMail: [] };
    job.pieces.push(piece);
    return piece;
  }

  private start(job: Job, piece: JobPiece): void {
    if (job.state !== 'open') return;
    piece.state = 'working';
    this.add(job, 'taken', piece);
  }

  private finish(job: Job, piece: JobPiece): void {
    if (job.state !== 'open' || over(piece)) return;
    piece.state = 'finished';
    this.add(job, 'finished', piece);
  }

  /** Another try, by the same agent or a different one. */
  private again(job: Job, piece: JobPiece, owner?: string, from?: string): void {
    piece.attempt++;
    piece.state = owner ? 'assigned' : 'planned';
    if (owner) piece.owner = owner;
    delete piece.question;
    for (const id of piece.mail) pushCapped(piece.oldMail, id);
    piece.mail = [];
    this.add(job, 'retried', piece, from);
  }

  /** Work was recorded for a job we'd given up on. */
  private revive(job: Job): void {
    if (job.state !== 'lapsed') return;
    job.state = 'open';
    delete job.closedAt;
  }

  private join(from: Job, into: Job): void {
    for (const piece of from.pieces) {
      piece.id = this.pieceId(into);
      into.pieces.push(piece);
    }
    from.pieces = [];
    for (const id of [...from.replies, ...(from.mail ? [from.mail] : [])]) pushCapped(into.replies, id);
    // More has been said about it, so it isn't waiting for that any more.
    this.resume(into);
    from.joined = into.id;
    this.close(from, 'joined');
  }

  private close(job: Job, state: Exclude<JobState, 'open'>, agent?: string): void {
    job.state = state;
    delete job.stopped;
    job.closedAt = this.stamp();
    if (state === 'delivered') this.data.stamps = this.stamps + 1;
    this.add(job, state, undefined, undefined, agent);
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }

  private add(job: Job, kind: JobEventKind, piece?: JobPiece, from?: string, agent = piece?.owner): void {
    const event: JobEvent = {
      seq: ++this.data.seq, at: this.stamp(), job: job.id, kind,
      ...(piece ? { piece: piece.id, attempt: piece.attempt } : {}),
      ...(agent ? { agent } : {}), ...(from ? { from } : {})
    };
    job.events.push(event);
    this.fresh.push(event);
    if (MOVED.has(kind)) { delete job.asks; delete job.ending; }
    if (job.stopped && piece) {
      // What was cut off is over some other way: finished after all, or given to somebody else.
      const over = new Set(job.events.filter((e) => e.agent && e.piece).map((e) => e.agent!));
      job.stopped = job.stopped.filter((a) => !over.has(a) || job.pieces.some((p) => p.owner === a && unfinished(p)));
      if (!job.stopped.length) delete job.stopped;
    }
  }

  /** Forget the oldest finished jobs, never an open one. */
  private prune(): void {
    let extra = this.data.jobs.length - JOBS_KEPT;
    if (extra <= 0) return;
    this.data.jobs = this.data.jobs.filter((j) => j.state === 'open' || extra-- <= 0);
  }
}

// ── What the bear is told ───────────────────────────────────────────────────

const ENDINGS = ' If the result is a file or a page, add "link" with its full path or https address.'
  + ' If it cannot be done, tell the human why, and send the same message with "act":"refuse" and the reason as "subject".';

const brief = (job: Job): string => {
  const live = job.pieces.filter((p) => p.state !== 'dropped').map((p) => `${p.card ?? p.title}: ${p.owner ?? 'nobody'} ${p.question && p.state === 'blocked' ? 'needs the human' : p.state}`);
  return `${job.id} "${job.title}"${live.length ? ` (${live.slice(0, 6).join('; ')})` : ''}`;
};

/** The last thing asked, if it was dropped for the current job: "yes, do that" is often about it. */
function before(book: JobBook, job: Job): string {
  const last = book.data.jobs.filter((j) => j !== job && j.by === job.by && !j.mail).at(-1);
  return last?.state === 'lapsed'
    ? ` If the human is only answering you about ${last.id} "${last.title}", first send {"to":"human","act":"note","job":"${job.id}","joins":"${last.id}"}.` : '';
}

/** Added to a worker's prompt when a person typed it. */
export function directContext(book: JobBook, job: Job): string {
  return `[JOB] The human asked you this directly, and the app follows it as ${job.id} "${job.title}".`
    + ` When all of it is finished and you have told the human the result, write ONE outbox message: {"to":"human","act":"done","job":"${job.id}","subject":"<the result in one line>"}.${ENDINGS}${before(book, job)}`
    + ' For small talk, or a question you can answer at once, send nothing.';
}

/** Added to the bear's prompt. `current` is the job his prompt just opened. */
export function jobContext(book: JobBook, current: string | null): string | null {
  const job = book.find(current);
  const stopped = book.open().filter((j) => j !== job && !j.by && j.stopped).slice(-8);
  const others = book.open().filter((j) => j !== job && !j.by && !j.stopped).slice(-8);
  const lines: string[] = [];
  if (job) lines.push(`[JOB] This turn is about ${job.id}. Put "job":"${job.id}" on the cards, requests and temps you make for it.`
    + ` When all of it is finished and you have told the human the result, send {"to":"human","act":"done","job":"${job.id}","subject":"<the result in one line>"}.${ENDINGS}`
    + (others.length ? ` If the human was only adding to a job that is still open, send {"to":"human","act":"note","job":"${job.id}","joins":"<that job>"} instead.` : '')
    + before(book, job)
    + ' For small talk, or a question you can answer at once, send nothing.');
  if (others.length) lines.push(`[OPEN JOBS] ${others.map(brief).join(' | ')}`);
  if (stopped.length) lines.push(`[STOPPED JOBS] ${stopped.map(brief).join(' | ')}. The app closed in the middle of these. Leave them, and give their work to nobody, until the human or the app says to go on.`);
  return lines.length ? lines.join('\n') : null;
}

/** Added to the bear's prompt when what the person typed is taken as the answer to a job that waited. */
export const answerContext = (job: Job): string =>
  `[ANSWER] ${job.id} "${job.title}" was waiting for the human, so this prompt is taken as their answer about it and opens no new job.`
  + ` If it is a new request instead, first send {"to":"human","act":"note","job":"${job.id}","new_job":true,"subject":"<the new request in one line>"}, and the app opens a job for it.`
  + ' Then leave "job" out of what you send about it, your "done" too.';

const NEW_SESSION = 'This is a new session, not the one that work was done in. Read your memory and handoff files first.';

/** Added to the prompt when a person's own words started work again, and in a new session. */
export const newSessionContext = (jobs: readonly Job[]): string =>
  `[NEW SESSION] ${NEW_SESSION} You were cut off in the middle of ${jobs.map((j) => `${j.id} "${j.title}"`).join(', ')} when the app closed.`
  + ' Look at what is already there before you do any of it again, and before you repeat anything that sends, publishes, pays or deletes, check that it did not already happen.';

/** What an agent is told when the person says to go on with work that was cut off. `waiting` is their other work that still can't. */
export function goOnText(job: Job, work: readonly JobPiece[], fresh = false, waiting: readonly Job[] = []): { subject: string; body: string } {
  const seen = work.map((p) => p.seen).filter((x) => !!x).sort((a, b) => a!.at.localeCompare(b!.at)).at(-1);
  return {
    subject: `Go on with ${job.id} "${job.title}"`,
    body: `The app closed while you were on ${job.id}, and the human has said to go on.`
      + (work.length ? ` Your part: ${work.map((p) => `"${p.title}"`).join(', ')}.` : '')
      + (seen ? ` The last step the app saw you finish was ${seen.tool}, at ${seen.at}.` : '')
      + (fresh ? ` ${NEW_SESSION}` : '')
      + ' You may have done more than that, so look at what is already there before you do anything again.'
      + ' Before you repeat anything that sends, publishes, pays or deletes, check that it did not already happen.'
      + ' If you were waiting for an approval, ask for it again.'
      + (waiting.length ? ` You also have work that was cut off on ${waiting.map((j) => j.id).join(', ')}. Leave that, and any mail about it, until the human says to go on with it.` : '')
  };
}
