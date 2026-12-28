/**
 * Keeps the history of each job (shared/jobs.ts) in the office folder, and
 * feeds it from what the harness already sees: the bear's prompts, the mail it
 * routes and the task board. No electron import, so tests can run it.
 *
 * `jobs.json` is ours alone. The bear learns job IDs from his prompt.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wakeIds } from '../shared/hiveNudge';
import { type Job, emptyJobs, goOnText, isJobData, JobBook, answerContext, askedSomething, directContext, jobContext, newSessionContext, unfinished, type WorkPlace, type JobBehind, type JobAsks, type JobCard, type JobChange, type JobMail } from '../shared/jobs';

export interface JobHistoryDeps {
  root: () => string | null;
  godId: () => string;
  /** The board, or null when it couldn't be read. */
  cards: () => readonly JobCard[] | null;
  /** Did a person type this agent's latest prompt? */
  personTyped: (agent: string) => boolean;
  /** Senders who speak for the person. */
  people: () => ReadonlySet<string>;
  seesPickup: (agent: string) => boolean;
  nameOf?: (agent: string) => string | undefined;
  /** Can this agent be woken? A temp from before a restart can't. */
  canWake?: (agent: string) => boolean;
  /** Where this agent's files stand now. */
  place?: (agent: string) => WorkPlace | undefined;
  /** Has this agent had a new session since the app started? Then it wasn't there for what was cut off. */
  newSession?: (agent: string) => boolean;
  /** Has this agent nothing coming that will start another turn: no sub agent, mail or prompt? */
  resting?: (agent: string) => boolean;
  /** Are temps switched on? */
  maySpawn?: () => boolean;
  /** Tell the bear something. */
  notify: (subject: string, body: string, job: string | null, to?: string) => void;
  /** Tell the windows. */
  announce: (change: JobChange) => void;
  log?: (event: Record<string, unknown>) => void;
  now?: () => number;
}

/** Prompts the CLI makes for itself, and commands. */
const NOT_A_REQUEST = /^\s*(?:\/[a-z][\w:-]*(?:\s|$)|<(?:task-notification|command-name|local-command|system-reminder)\b)/i;
/** The brief an engine with no system prompt gets as its first message (hive.ts injectedPrompt). */
export const BRIEF_MARK = 'WORDS: an "agent" is a member of this office with a lasting session.';

const SAW_EVERY_MS = 10_000;
/** The prompt Claude Code makes when a background task of its own ends. */
const TASK_DONE = /^\s*<task-notification\b/i;
/** How long after a turn ends before its open job is said to wait. His "done" is routed just after the hook. */
export const ASKS_AFTER_MS = 6000;
/** How long what's typed can still be the answer to a question. Later it's more likely something new. */
export const ANSWERS_FOR_MS = 30 * 60_000;

/** Is a temp of the bear's still to start for this job: queued, held for the person's say, or starting? */
function hiring(root: string, maySpawn: boolean, isFor: (job: unknown) => boolean): boolean {
  // With temps switched off, a queued one waits for the person, so the job does too.
  return (maySpawn ? ['', '.asking'] : ['.asking']).some((sub) => {
    const dir = join(root, 'spawn-requests', sub);
    let files: string[];
    try { files = readdirSync(dir); } catch { return false; }
    return files.some((file) => {
      if (!file.endsWith('.json')) return false;
      try {
        const request = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { job?: unknown; origin?: unknown };
        // A person's message that the app queued for a temp isn't his.
        if (request.origin === 'slack' || request.origin === 'inbound') return false;
        // One that names no job could be for any.
        return !request.job || isFor(request.job);
      } catch { return false; }
    });
  });
}

/** What a Stop hook says about the turn that ended. */
export interface TurnEnd {
  /** The last thing he said. */
  said?: string;
  /** A background task or a scheduled wake of his own will start him again. */
  waits?: boolean;
}

export class JobHistory {
  private book: JobBook | null = null;
  /** What the windows were last told waits behind what. */
  private waits = '{}';
  private loadedFrom: string | null = null;
  /** The job the bear's turn is about. Not saved: after a restart he has no turn. */
  private current: string | null = null;
  private turnOpen = false;
  /** The job of each worker's turn, while it lasts. */
  private turns = new Map<string, string>();

  /** The job the bear was on when he ended a turn to wait for something of his own. */
  private carried: string | null = null;
  /** The job that what was typed this turn is taken to answer. */
  private answering: { job: string; asks: JobAsks } | null = null;

  constructor(private deps: JobHistoryDeps) {}

  /** A hook from any agent's CLI. Returns what to add to the bear's prompt. */
  onHook(agent: string, event: string, prompt?: string, source?: string, tool?: string, end?: TurnEnd): string | null {
    const book = this.load();
    if (!book) return null;
    const god = agent === this.deps.godId();
    if (event === 'SessionStart' && god) {
      // A compaction starts one in the middle of a turn.
      if (source !== 'compact') { this.turnOpen = false; this.current = null; }
      return jobContext(book, this.current);
    }
    // At work with no prompt: something of his own woke him.
    if (god && !this.turnOpen && (event === 'PreToolUse' || event === 'PostToolUse')) {
      const ending = book.open().filter((j) => j.ending);
      for (const j of ending) delete j.ending;
      if (ending.length) this.save();
    }
    if (event === 'PostToolUse' && tool) {
      // The step is worth losing in a crash, and a write for every tool isn't worth having.
      const now = this.deps.now?.() ?? Date.now();
      const saw = book.saw(agent, tool, this.placeFor(book, agent));
      // Where the files stand has to be right after a crash, or their own commit looks like somebody else's.
      if (saw === 'moved' || (saw && now - this.sawAt >= SAW_EVERY_MS)) { this.sawAt = now; this.save(); }
      return null;
    }
    if (god && (event === 'Stop' || event === 'StopFailure' || event === 'SessionEnd')) {
      const job = book.find(book.data.turn ?? this.carried);
      this.carried = job && end?.waits ? job.id : null;
      if (job?.state === 'open') {
        if (event === 'Stop' && !end?.waits) book.endTurn(job, end?.said);
        else delete job.ending;
      }
      // `answering` stays: what he wrote in his outbox about it is routed after this hook.
      this.turnOpen = false; delete book.data.turn; this.save();
      return null;
    }
    if (!god && event === 'PreToolUse') {
      const job = this.turns.get(agent);
      if (job) { book.begin(agent, job); this.save(); }
      return null;
    }
    if (!god && (event === 'Stop' || event === 'StopFailure' || event === 'SessionEnd')) {
      this.turns.delete(agent);
      if (book.saw(agent, '', this.placeFor(book, agent)) === 'moved') this.save();
      return null;
    }
    if (event !== 'UserPromptSubmit' || typeof prompt !== 'string') return null;

    // Cards the last turn made belong to the last turn.
    this.look();
    const { filed, yours } = wakeIds(prompt);
    const about = book.read(agent, [...filed, ...yours], this.deps.godId());
    // From the first moment: it may be cut off before it has used a tool.
    book.saw(agent, '', this.placeFor(book, agent));
    const asked = !filed.length && !yours.length && !NOT_A_REQUEST.test(prompt) && !prompt.includes(BRIEF_MARK)
      // The app starts Claude's remote control under the agent's name, and that comes back as a prompt.
      && prompt.trim() !== this.deps.nameOf?.(agent) && this.deps.personTyped(agent);
    const began = asked ? book.waiting(agent).filter((j) => j.pieces.some((p) => p.owner === agent && p.state === 'working')) : [];
    if (asked) book.spoken(agent);
    if (!god) {
      const job = asked && !this.deps.people().has(agent) ? book.direct(agent, prompt, this.turns.has(agent)) : null;
      if (job) this.turns.set(agent, job.id);
      this.save();
      const lost = began.length > 0 && this.deps.newSession?.(agent) ? newSessionContext(began) : null;
      return [lost, job && directContext(book, job)].filter(Boolean).join('\n') || null;
    }

    const busy = this.turnOpen;
    this.turnOpen = true;
    this.answering = null;
    let told = about;
    let answer: string | null = null;
    if (asked) {
      // The last one he asked about is what's being answered. A stop with no question in it takes a new request.
      // An old one, or one with another request since, is more likely not what this is about.
      const waits = busy ? undefined : book.open()
        .filter((j) => askedSomething(j.asks?.text) && this.now() - Date.parse(j.asks!.at) <= ANSWERS_FOR_MS
          && !book.data.jobs.some((other) => !other.by && other.openedAt >= j.asks!.at))
        .sort((a, b) => a.asks!.at.localeCompare(b.asks!.at)).at(-1);
      if (waits) {
        this.answering = { job: waits.id, asks: book.resume(waits)! };
        answer = answerContext(waits);
        told = waits.id;
      } else told = book.request(prompt, undefined, busy).id;
    } else if (!told && TASK_DONE.test(prompt)) told = this.carried;
    if (told) {
      this.carried = null;
      const on = book.find(told);
      if (on) { book.resume(on); delete on.ending; }
    }
    // Asked in the middle of a turn, the bear may still be on the last job. Then only his own words count.
    this.current = busy ? null : told;
    if (told) book.data.turn = told; else if (!busy) delete book.data.turn;
    this.save();
    return [jobContext(book, told), answer].filter(Boolean).join('\n') || null;
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  /** A job whose turn ended a moment ago waits for the person, unless something is on its way to it. */
  private settle(book: JobBook): void {
    for (const job of book.open()) {
      const { ending } = job;
      if (!ending || this.now() - Date.parse(ending.at) < ASKS_AFTER_MS) continue;
      if (!book.canAsk(job)) { delete job.ending; this.save(); continue; }
      // Asked again on a later beat: his turn isn't over, or something is still on its way to him.
      if (this.turnOpen || this.deps.resting?.(this.deps.godId()) === false
        || hiring(this.deps.root()!, this.deps.maySpawn?.() !== false, (id) => book.find(id) === job)) continue;
      book.ask(job, this.deps.godId(), ending.text);
      this.save();
    }
  }

  /** The bear says that what was taken as an answer is a request of its own. */
  private apart(book: JobBook, msg: JobMail): boolean {
    const was = this.answering;
    if (!msg.new_job || msg.from !== this.deps.godId() || msg.to !== 'human' || !was || book.find(msg.job)?.id !== was.job) return false;
    this.answering = null;
    const old = book.find(was.job)!;
    const job = book.request(msg.subject || msg.body || '', undefined, true);
    // His turn may be over already. Then what he said last was about the new one.
    if (!this.turnOpen && old.ending) job.ending = old.ending;
    if (book.canAsk(old)) book.waitsFor(old, was.asks);
    this.current = job.id;
    if (this.turnOpen) book.data.turn = job.id;
    this.save();
    return true;
  }

  /** What a worker says to the human about a job asked of it directly. */
  isDirect(msg: JobMail): boolean {
    return (msg.act === 'done' || msg.act === 'refuse' || !!msg.joins) && this.load()?.find(msg.job)?.by === msg.from;
  }

  /** A message the router has just handled. */
  onMail(msg: JobMail, delivered: readonly string[]): void {
    const book = this.load();
    if (!book) return;
    // A card and the message about it are often written together.
    this.look();
    if (this.apart(book, msg)) return;
    const notice = book.mail(msg, {
      godId: this.deps.godId(), delivered, current: this.current, people: this.deps.people(), seesPickup: this.deps.seesPickup
    });
    this.save();
    if (notice) this.deps.notify(notice.subject, notice.body, notice.job, notice.to);
  }

  /** Look at the board. Called on the router's beat. */
  tick(): void {
    const book = this.load();
    if (!book) return;
    this.settle(book);
    if (!this.stale && this.deps.cards() === this.looked) return;
    this.look();
    this.stale = false;
    this.save();
  }

  /** Every job, and the events after `seq`. Ask with the last number seen. */
  since(seq = 0): JobChange {
    const book = this.load();
    if (!book) return { seq: 0, events: [], jobs: [], stamps: 0 };
    return {
      seq: book.data.seq,
      events: book.data.jobs.flatMap((j) => j.events).filter((e) => e.seq > seq).sort((a, b) => a.seq - b.seq),
      jobs: structuredClone(book.data.jobs),
      stamps: book.stamps,
      behind: book.behind(this.deps.godId())
    };
  }

  /**
   * The job the bear's turn is about, while it lasts and that is known. Asked again in the middle of it, the bear
   * may be on either, so none is named. Not `data.turn`, which moves on: an interruption goes to the newest.
   */
  turn(): string | undefined {
    return this.load() && this.turnOpen ? this.current ?? undefined : undefined;
  }

  /** Every job, to read. Unlike `since` it copies nothing. */
  all(): readonly Job[] {
    return this.load()?.data.jobs ?? [];
  }

  /** Is this agent waiting for the person to say go on? Mail doesn't wake it until then. */
  holds(agent: string): boolean {
    return this.load()?.holds(agent, this.deps.godId()) ?? false;
  }

  behind(): Record<string, JobBehind> {
    return this.load()?.behind(this.deps.godId()) ?? {};
  }

  takenBack(id: string): ReturnType<JobBook['takenBack']> {
    return this.load()?.takenBack(id) ?? (() => false);
  }

  /** Is this mail about work that still waits, for somebody who has other work to go on with? */
  mailWaits(agent: string, msg: { id?: string; job?: string }): boolean {
    return this.load()?.mailWaits(agent, msg) ?? false;
  }

  /** Everybody who can be woken and had started on a job that waits, and where their files stood. */
  begun(id: string): Array<{ agent: string; place?: WorkPlace }> | null {
    const job = this.load()?.find(id);
    if (job?.state !== 'open' || !job.stopped) return null;
    return job.stopped.flatMap((agent) => {
      const work = job.pieces.filter((p) => p.owner === agent && p.state === 'working');
      if (this.deps.canWake?.(agent) === false) return [];
      if (work.length) return [{ agent, place: work.find((p) => p.place)?.place }];
      // They hadn't started on this, but they had on something else, and going on starts them.
      const [place] = this.holds(agent) && job.pieces.some((p) => p.owner === agent && unfinished(p)) ? this.begunBy(agent) : [];
      return place ? [{ agent, place: place.path ? { ...place, path: place.path } : undefined }] : [];
    });
  }

  /** Where the files stood for each job this agent had started on and that waits. Empty when it had started on none. */
  begunBy(agent: string): Array<Partial<WorkPlace>> {
    return (this.load()?.waiting(agent) ?? []).flatMap((j) => {
      const work = j.pieces.filter((p) => p.owner === agent && p.state === 'working');
      return work.length ? [work.find((p) => p.place)?.place ?? {}] : [];
    });
  }

  setPlace(id: string, agent: string, place: WorkPlace): void {
    for (const p of this.load()?.find(id)?.pieces ?? []) if (p.owner === agent && unfinished(p)) p.place = place;
    this.save();
  }

  /** They couldn't go on after all. True when they have work that waits again. */
  holdAgain(agent: string): boolean {
    const any = this.load()?.holdAgain(agent) ?? false;
    if (any) this.save();
    return any;
  }

  private placeFor(book: JobBook, agent: string): WorkPlace | undefined {
    return book.open().some((j) => j.pieces.some((p) => p.owner === agent && p.state === 'working')) ? this.deps.place?.(agent) : undefined;
  }

  /** The person says to go on with a job the app cut off. */
  carryOn(id: string, fresh: ReadonlySet<string> = new Set()): boolean {
    const book = this.load();
    const on = book?.carryOn(id);
    if (!on) return false;
    // Saved first: if the app dies here, they're asked again and nobody is told twice.
    this.save();
    const god = this.deps.godId();
    const lost: string[] = [];
    let bear = on.who.includes(god);
    for (const agent of on.who) {
      if (agent === god) continue;
      const work = on.job.pieces.filter((p) => p.owner === agent && unfinished(p));
      if (!work.length) continue;
      if (this.deps.canWake?.(agent) === false) {
        lost.push(...work.map((p) => `"${p.title}" (${on.job.names?.[agent] ?? agent})`));
        bear = true;
      } else if (work.some((p) => p.state === 'working' || !p.mail.length)) {
        // Work nobody had started is still in the mail, and that wakes them now.
        const { subject, body } = goOnText(on.job, work, work.some((p) => p.state === 'working') && (fresh.has(agent) || !!this.deps.newSession?.(agent)), book!.waiting(agent));
        this.deps.notify(subject, body, on.job.id, agent);
      }
    }
    if (bear) {
      const { subject, body } = goOnText(on.job, [], !!this.deps.newSession?.(god));
      this.deps.notify(subject, body + (lost.length ? ` Whoever had this work has left, so find out how far it got and give it out again: ${lost.join(', ')}.` : ''), on.job.id);
    }
    return true;
  }

  /** The oldest job with a person's message the bear hasn't taken: still unread, and his turn isn't on it. */
  untaken(unread: () => ReadonlyArray<{ id: string; from: string }>): Job | undefined {
    const book = this.load();
    const jobs = book?.open().filter((j) => !j.by && !j.stopped && j.id !== book.data.turn && ((j.mail && !j.pieces.length) || j.replies.length));
    if (!jobs?.length) return undefined;
    // Workers' reports are among a job's replies too, and aren't the person's.
    const people = this.deps.people();
    const ids = new Set(unread().filter((m) => people.has(m.from)).map((m) => m.id));
    return jobs.find((j) => (!j.pieces.length && j.mail !== undefined && ids.has(j.mail)) || j.replies.some((id) => ids.has(id)));
  }

  dismiss(id: string): boolean {
    const done = this.load()?.dismiss(id) ?? false;
    if (done) this.save();
    return done;
  }

  private look(): void {
    const cards = this.deps.cards();
    this.looked = cards;
    this.stale = true;
    if (cards) this.book?.board(cards, this.current);
  }

  /** The board last looked at. hive.ts hands out the same one until the file changes. */
  private looked: readonly JobCard[] | null = null;
  private stale = true;

  private load(): JobBook | null {
    const root = this.deps.root();
    if (!root || !existsSync(root)) return null;
    if (this.book && this.loadedFrom === root) return this.book;
    const file = join(root, 'jobs.json');
    let data = emptyJobs();
    let raw: string | null = null;
    try { raw = readFileSync(file, 'utf8'); } catch (e) {
      // Not there yet is a new office. Anything else may pass, so leave the file be and ask again.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    if (raw !== null) {
      let read: unknown;
      try { read = JSON.parse(raw); } catch { read = null; }
      if (isJobData(read)) data = read;
      else {
        // Keep the damaged file, and never hand out a number it used.
        try { copyFileSync(file, `${file}.damaged-${this.deps.now?.() ?? Date.now()}`); } catch { return null; }
        data = emptyJobs(Math.max(0, ...[...raw.matchAll(/job-(\d+)/g)].map((m) => Number(m[1]))) + 1);
        const stamps = Number(raw.match(/"stamps":(\d+)/)?.[1]);
        if (stamps) data.stamps = stamps;
        this.deps.log?.({ kind: 'jobs-damaged' });
      }
    }
    this.book = new JobBook(data, this.deps.now);
    this.loadedFrom = root;
    this.current = null;
    this.answering = this.carried = null;
    this.book.interrupt(this.deps.godId());
    this.save();
    return this.book;
  }

  /** Saved before anyone is told, so nothing is announced twice after a crash. */
  private save(): void {
    const book = this.book;
    if (!book || !this.loadedFrom) return;
    for (const job of book.data.jobs) {
      for (const { agent } of job.events) {
        if (!agent || job.names?.[agent]) continue;
        const name = this.deps.nameOf?.(agent);
        if (name) (job.names ??= {})[agent] = name;
      }
    }
    const text = JSON.stringify(book.data);
    if (text !== this.saved) {
      const file = join(this.loadedFrom, 'jobs.json');
      try {
        writeFileSync(`${file}.tmp`, text, 'utf8');
        renameSync(`${file}.tmp`, file);
        this.saved = text;
      } catch (e) {
        // The events wait for a save that works.
        this.deps.log?.({ kind: 'jobs-not-saved', error: e instanceof Error ? e.message : String(e) });
        return;
      }
    }
    const events = book.take();
    // Who waits behind what can change with no job changing: typing to somebody frees them.
    const behind = book.behind(this.deps.godId());
    const waits = JSON.stringify(behind);
    if (!events.length && waits === this.waits) return;
    this.waits = waits;
    const touched = new Set(events.map((e) => e.job));
    this.deps.announce({ seq: book.data.seq, stamps: book.stamps, behind, events, jobs: structuredClone(book.data.jobs.filter((j) => touched.has(j.id) || (j.joined && touched.has(j.joined)))) });
  }
  private saved = '';
  private sawAt = 0;
}
