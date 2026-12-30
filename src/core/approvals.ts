/**
 * HOLDING APPROVALS (design 5.7, contract P10). An engine's permission request
 * is kept here with the hook that asked, so that a phone can answer it.
 *
 * Only `answer(…, 'allow', …)` ever writes an allow, and only to the hook that
 * asked. However else a request ends, its hook gets `null`: no decision, and the
 * engine asks in the terminal.
 *
 * Claude Code's main agent shows its prompt while its hook waits, so its request
 * is held whether or not somebody is at the desk, and the first answer counts.
 * Codex and helpers show nothing until the hook ends. Theirs is held only while
 * nobody is there, unless the person has chosen otherwise in Settings.
 *
 * Electron free. The clock, "is somebody there" and what phones can do are
 * handed in. Commands, paths and errors are never logged: they are what agents
 * wrote.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { ApprovalEngine, Held } from '../shared/approval';
import type { DeskReason } from '../shared/attention';
import { classifyHook } from '../shared/hookClassify';
import { isHumanQuestionTool } from '../shared/openQuestion';
import { PHONE_LIMITS } from '../shared/phone/limits';
import { redactSecrets } from '../shared/redactSecrets';
import { tooDeep } from '../shared/showAction';

export type { ApprovalEngine, Held };
export type ReleaseWhy = 'terminal' | 'back' | 'timeout' | 'closed' | 'over' | 'off';
export type Settled = 'applied' | 'desk' | 'unconfirmed';

export interface HookRequest {
  agent: string;
  /** The sub agent that asks, by the engine's own ID. */
  helper?: string;
  engine: ApprovalEngine; session?: string; cwd: string; tool?: string; input?: unknown; reason?: string;
  /** true: written. null: no output, "no decision". */
  reply(body: object | null): Promise<boolean>;
  onClosed(cb: () => void): void;
}

export interface ApprovalDesk {
  /** Undefined: don't hold, let the engine ask. 'open': it asks in the terminal, but keep the hook. */
  request(r: HookRequest): Held | 'open' | undefined;
  /** 'handed': written to the engine. What became of it comes from onSettled. */
  answer(id: string, digest: string, decision: 'allow' | 'deny', device: string): Promise<'handed' | 'gone' | 'changed'>;
  release(id: string, why: ReleaseWhy): void;
  list(): Held[];
  /** Every other hook of a Claude Code or Codex agent. */
  noteHook(agent: string, event: string, o: {
    helper?: string; session?: string; tool?: string; input?: unknown; source?: string; message?: string; notificationType?: unknown;
  }): void;
  noteTerminal(agent: string, up: boolean): void;
  /** Typed into the agent's terminal. `person: false`: a key the app pressed by itself, so nobody saw anything. */
  noteKeys(agent: string, data: string, person?: boolean): void;
  /**
   * true: nothing may be typed for the app, since an engine's prompt is, or may be, waiting there. 'look': somebody
   * has typed there since, so the prompt is probably gone. Type only if the same look at the screen shows it gone.
   */
  holdsInput(agent: string): boolean | 'look';
  /** Call once a second while `watching()`, when the screen is locked or unlocked, and when phone access changes. */
  tick(now: number): void;
  /** Is a hook open, held or not? */
  watching(): boolean;
  onSettled(cb: (id: string, how: Settled) => void): () => void;
  onChange(cb: () => void): () => void;
  /** A held request went back to its terminal because somebody came, or time ran out: the engine asks there now.
   *  Not said of one that was dropped, since no terminal asks about it. */
  onReturned(cb: (held: Held) => void): () => void;
  /** Requests that were dropped and that nothing has ended yet, the newest of each agent and helper. */
  dropped(): Held[];
  onDropped(cb: () => void): () => void;
  /** The person has seen that one was dropped. */
  forget(id: string): void;
  /** The app quits: everything held is let go, and nothing is held after. */
  close(): void;
}

export interface ApprovalHost {
  now(): number;
  /** Is phone access on? */
  on(): boolean;
  away(now: number): boolean;
  /** Has the person let phones also have what shows no prompt meanwhile (Codex, helpers) while they are at the desk? */
  always(): boolean;
  /** Is a phone paired that may approve? */
  paired(): boolean;
  /** Is one of those connected, or can a decision alert reach it? */
  reach(): boolean;
  /** Is the engine's `approvals` feature available? */
  available(engine: ApprovalEngine): boolean;
  attention: {
    setHeld(list: { id: string; agent: string; at: number }[]): void;
    /** `dropped`: a dropped request stands there too. */
    setDesk(agent: string, why: DeskReason | null, dropped?: boolean): void;
    /** The prompt that its terminal seemed to be waiting at is answered. */
    answered(agent: string): void;
  };
  log?(line: string): void;
}

export const ALLOW = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}';
const DENY_MESSAGE = 'The person said no to this from their phone. Do not try it another way. Ask them, or go on without it.';
const reply = (decision: 'allow' | 'deny'): object => (decision === 'allow'
  ? JSON.parse(ALLOW) as object
  : { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: DENY_MESSAGE } } });

/** More than an office makes. An agent could send any number. */
const MAX_HELD = 50;
const MAX_ANSWERED = 500;
const MAX_AT_DESK = 200;
/** The engines' own limit for a tool's name is far below this. */
const MAX_TOOL_BYTES = 256;
/** Claude Code's notification comes about 6 s after its request, answered or not. */
const NOTICE_MS = 20_000;
/** After an answer, the engine's next prompt may take a moment to be drawn. */
const NEXT_PROMPT_MS = 2000;

// ── What a phone can answer ──────────────────────────────────────────────────

const isText = (v: unknown): boolean => typeof v === 'string';
type Shape = Record<string, (v: unknown) => boolean>;

/**
 * The tools whose answer was seen to work, and what their input has to hold for
 * the whole action to be shown (docs/architecture/phone-spike-s3.md, the second
 * run). A tool that isn't here stays at the desk.
 */
const TESTED: Record<ApprovalEngine, Record<string, Shape>> = {
  claude: {
    Bash: { command: isText },
    Write: { file_path: isText, content: isText },
    Edit: { file_path: isText, old_string: isText, new_string: isText },
    Monitor: { command: isText }
  },
  codex: { Bash: { command: isText }, apply_patch: { command: isText } }
};
/** What a Codex command came with. Another permission, or a field nobody has seen, may mean more than it shows. */
const CODEX_COMMAND = new Set(['command', 'description', 'sandbox_permissions']);
const MCP = /^mcp__./;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON with sorted keys, so that the same action is always the same text. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

const clean = (text: string): boolean => redactSecrets(text) === text;
function cleanAll(v: unknown): boolean {
  if (typeof v === 'string') return clean(v);
  if (Array.isArray(v)) return v.every(cleanAll);
  return !isObject(v) || Object.entries(v).every(([k, inside]) => clean(k) && cleanAll(inside));
}

/** No number that JavaScript rounds or JSON has no word for: the phone would show another one than the engine uses. */
function exact(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v));
  if (Array.isArray(v)) return v.every(exact);
  return !isObject(v) || Object.values(v).every(exact);
}

/** Why a phone couldn't answer this, whoever is where. */
function barred({ engine, tool, input, cwd }: HookRequest): DeskReason | undefined {
  if (isHumanQuestionTool(tool)) return 'needs-more';
  const shape: Shape | undefined = tool === undefined ? undefined
    : Object.prototype.hasOwnProperty.call(TESTED[engine], tool) ? TESTED[engine][tool] : MCP.test(tool) ? {} : undefined;
  if (!shape) return 'not-proven';
  // Two tools could look the same with a part of their names taken out.
  if (Buffer.byteLength(tool!) > MAX_TOOL_BYTES || !clean(tool!)) return 'cannot-show';
  // Nothing held is so deep that a window, a phone or this program can't take it whole.
  if (!cwd || !isObject(input) || tooDeep(input) || !Object.entries(shape).every(([field, fits]) => fits(input[field]))) return 'cannot-show';
  if (engine === 'codex' && tool === 'Bash') {
    const asked = input.sandbox_permissions;
    if (!Object.keys(input).every((k) => CODEX_COMMAND.has(k)) || (asked !== undefined && asked !== 'require_escalated')) return 'not-proven';
  }
  try {
    const text = JSON.stringify(input);
    if (Buffer.byteLength(text) > PHONE_LIMITS.actionBytes || !exact(input)) return 'cannot-show';
    // Also as JSON: a secret may be known only by the field it's in.
    return clean(cwd) && clean(text) && cleanAll(input) ? undefined : 'cannot-show';
  } catch {
    return 'cannot-show';
  }
}

// ── Telling requests and events apart ────────────────────────────────────────

/** The engines give no call ID, so what ran is known by who ran it, the tool and its input. */
function matchOf(o: { helper?: string; session?: string; tool?: string; input?: unknown }, engine: ApprovalEngine): string {
  // Codex adds fields to the request that its other hooks don't have.
  const input = engine === 'codex' && isObject(o.input) && typeof o.input.command === 'string' ? { command: o.input.command } : o.input;
  return canonical([o.session ?? '', o.helper ?? '', o.tool ?? '', input ?? null]);
}

/** Events that end the turn of whoever sent them. */
const TURN_ENDS = new Set(['Stop', 'StopFailure', 'UserPromptSubmit']);
const RAN = new Set(['PostToolUse', 'PostToolUseFailure']);

/** Keys that answer a prompt or close it, as terminals send them. */
const CLOSES = /^(?:\x1b|\x03|\x1b\[27(?:;1)?u|\x1b\[99;5u)$/;
/** Codex shows a letter with each choice. Claude Code's prompt has only numbers. */
const ANSWERS: Record<ApprovalEngine, RegExp> = {
  claude: /^(?:[1-9]?[\r\n]+|[1-9]|\x1b\[13(?:;1)?u)$/,
  codex: /^(?:[1-9yapdnc]?[\r\n]+|[1-9yapdnc]|\x1b\[13(?:;1)?u)$/i
};

/** `near`: what was answered to identical Codex requests while this one waited for its end. */
interface Mark { agent: string; helper?: string; engine: ApprovalEngine; match: string; near?: Set<'allow' | 'deny'> }
/** `idle`: its Codex turn ended while its hook waited. An allow still runs it, but no prompt is left without one. */
interface Waiting extends Mark {
  held: Held; request: HookRequest; idle?: boolean;
  /** Claude Code said that its prompt is on screen, so the hook can stay open with somebody at the desk. */
  seen?: boolean;
}
interface Answered extends Mark { id: string; decision: 'allow' | 'deny'; writing: boolean; how?: Settled }
/** `gone`: a key seems to have answered it. That's a guess, so only an event takes it off the list. */
interface AtDesk {
  gone?: boolean; agent: string; helper?: string; engine?: ApprovalEngine; match?: string; why: DeskReason;
  /** A dropped request: what it was. */
  held?: Held;
  /** Its hook is still open, so a phone can have it once one is within reach. */
  open?: Waiting;
}
/** Keys that may answer Claude Code's prompt too. Not sure enough to say that it's gone, but no phone gets it after one. */
const MAY_ANSWER = /^(?:[yn]|\x1bOM|\x1b\[13(?:;\d+)?u|\x1b\[Z|\x1b[\r\n])$/i;
/** Does its terminal ask while its hook waits? */
const asksToo = (m: { engine: ApprovalEngine; helper?: string }): boolean => m.engine === 'claude' && !m.helper;
/** Dropped requests have no prompt in any terminal. */
const asks = (d: AtDesk): boolean => d.why !== 'dropped';

export function createApprovalDesk(host: ApprovalHost): ApprovalDesk {
  const log = host.log ?? ((line: string) => console.error(line));
  const waiting = new Map<string, Waiting>();
  const answered = new Map<string, Answered>();
  /** Prompts in the terminals that a phone can't answer, oldest first. */
  let atDesk: AtDesk[] = [];
  /** Why each agent's terminal waits, as last told. */
  const told = new Map<string, string>();
  /** What was typed into each agent's terminal while prompts were up: answers not yet matched to one, and when, if since the newest request. */
  const typed = new Map<string, { answers: number; at?: number }>();
  const askedAt = new Map<string, number>();
  /** When somebody last typed what could be an answer: Claude Code's prompt can be there before its hook gets here. */
  const answeredAt = new Map<string, number>();
  /** Until when Claude Code's notice may still come about a prompt that a phone has answered. */
  const noticeOwed = new Map<string, number>();
  const settledListeners = new Set<(id: string, how: Settled) => void>();
  const changeListeners = new Set<() => void>();
  const returnedListeners = new Set<(held: Held) => void>();
  const droppedListeners = new Set<() => void>();
  let saidDropped = '';
  let closed = false;

  /** A part that fails means no: nothing is held on a guess. */
  function sure(what: string, ask: () => boolean): boolean {
    try { return ask() === true; } catch (e) {
      log(`[approvals] ${what} could not be asked: ${(e as Error)?.name}`);
      return false;
    }
  }
  const on = (): boolean => !closed && sure('phone access', () => host.on());

  function each(listeners: Iterable<() => void>): void {
    for (const cb of [...listeners]) {
      try { cb(); } catch (e) { log(`[approvals] a listener failed: ${(e as Error)?.name}`); }
    }
  }

  function changed(): void {
    each([() => host.attention.setHeld([...waiting.values()].map(({ held: { id, agent, at } }) => ({ id, agent, at }))), ...changeListeners]);
  }

  const dropped = (): Held[] => [...new Map(atDesk.flatMap((d) => (d.held && !d.gone ? [[JSON.stringify([d.agent, d.helper ?? '']), d.held] as const] : []))).values()];

  /** Tells who needs the person why each terminal waits: the newest reason of each agent, and a prompt that is
   *  still there before anything that was dropped. */
  function tellDesk(): void {
    const left = atDesk.filter((d) => !d.gone);
    const now = new Map([...left.filter((d) => !asks(d)), ...left.filter(asks)].map((d) => [d.agent, d.why]));
    for (const agent of [...told.keys()]) if (!now.has(agent)) { told.delete(agent); each([() => host.attention.setDesk(agent, null)]); }
    for (const [agent, why] of now) {
      const stands = left.some((d) => d.agent === agent && !asks(d));
      const say = `${why} ${stands}`;
      if (told.get(agent) !== say) { told.set(agent, say); each([() => host.attention.setDesk(agent, why, stands)]); }
    }
    const ids = dropped().map((h) => h.id).join();
    if (ids === saidDropped) return;
    saidDropped = ids;
    each(droppedListeners);
  }
  function putAtDesk(...entries: AtDesk[]): void {
    for (const { agent } of entries) {
      const t = typed.get(agent);
      if (!atDesk.some((d) => d.agent === agent && asks(d))) typed.delete(agent);
      else if (t) t.at = undefined;
    }
    const all = [...atDesk, ...entries];
    atDesk = all.slice(-MAX_AT_DESK);
    all.slice(0, -MAX_AT_DESK).forEach(hangUp);
    tellDesk();
  }
  /** Its prompt stays in the terminal, or is gone: either way no phone gets it any more. */
  function hangUp(d: AtDesk): void {
    const request = d.open?.request;
    d.open = undefined;
    try { void request?.reply(null).catch(() => {}); } catch { /* it's gone already */ }
  }
  function dropAtDesk(which: (d: AtDesk) => boolean): void {
    const left = atDesk.filter((d) => !which(d));
    if (left.length === atDesk.length) return;
    atDesk.filter(which).forEach(hangUp);
    // The answer to one that's gone doesn't count for the next.
    for (const [agent, t] of typed) {
      t.answers = Math.max(0, t.answers - atDesk.filter((d) => d.agent === agent && !d.gone && asks(d) && which(d)).length);
      if (!left.some((d) => d.agent === agent && asks(d))) typed.delete(agent);
    }
    atDesk = left;
    tellDesk();
  }

  function say(a: Answered, how: Settled): void {
    // Codex sends no ID, so with another answer to the same command nobody can say which of the two was which.
    if (a.near?.has(a.decision === 'allow' ? 'deny' : 'allow')) how = 'unconfirmed';
    if (a.writing) { a.how ??= how; return; }
    if (!answered.delete(a.id)) return;
    each([...settledListeners].map((cb) => () => cb(a.id, how)));
  }

  /** Lets go of them: each hook ends with no output. `closed` ones have ended already. An `idle` one is dropped:
   *  nothing ran and no engine asks, so that is what's said of it. */
  function letGo(which: Waiting[], why: ReleaseWhy): void {
    const gone = which.filter((w) => waiting.delete(w.held.id));
    if (!gone.length) return;
    if (why !== 'closed') {
      for (const { request } of gone) {
        try { void request.reply(null).catch(() => {}); } catch { /* it's gone already */ }
      }
    }
    changed();
    if (why === 'back' || why === 'timeout') each(gone.filter((w) => !w.idle).flatMap(({ held }) => [...returnedListeners].map((cb) => () => cb(held))));
    // The prompt is in the terminal now. After 'over' and 'closed' there's none.
    const reason: DeskReason | undefined = why === 'timeout' ? 'timed-out' : why === 'terminal' || why === 'back' ? 'at-desk'
      : why === 'off' ? 'not-held' : undefined;
    const entries = gone.flatMap(({ agent, helper, engine, match, idle, held }): AtDesk[] => {
      if (idle) return [{ agent, helper, engine, match, why: 'dropped', held: { ...held, dropped: true } }];
      return reason ? [{ agent, helper, engine, match, why: reason }] : [];
    });
    if (entries.length && on()) putAtDesk(...entries);
  }

  /** May a phone keep it while somebody is at the desk? Not if that could leave them with nothing to answer. */
  const stays = (w: Waiting, now: number): boolean => (asksToo(w)
    // Claude Code's notice says that its prompt is there. Without one, the hook may be what keeps it away.
    ? w.seen === true || now - w.held.at <= NOTICE_MS
    : sure('the choice in Settings', () => host.always()));

  /** Its prompt was answered in the terminal, or may have been: no phone gets it any more. `gone`: its hook has ended. */
  function takeBack(which: Waiting[], gone = false): void {
    const taken = which.filter((w) => waiting.delete(w.held.id));
    if (!taken.length) return;
    const entries = taken.map((w): AtDesk => ({ agent: w.agent, engine: w.engine, match: w.match, why: 'at-desk', ...(gone ? { gone } : { open: w }) }));
    // Ended before anybody is told, so that no listener can hand it over again.
    entries.forEach(hangUp);
    putAtDesk(...entries);
    if (gone) for (const { agent } of entries) typed.set(agent, { answers: typed.get(agent)?.answers ?? 0, at: host.now() });
    changed();
  }

  /** A phone is within reach again: it can have the prompts whose hooks are open. */
  function handOver(): void {
    for (const d of atDesk.filter((x) => x.open)) {
      // A listener may have changed it.
      if (!d.open) continue;
      waiting.set(d.open.held.id, d.open);
      d.open = undefined;
      // Said first, so that the agent is waiting for somebody all the time.
      changed();
      dropAtDesk((x) => x === d);
    }
  }

  /** The hook ended by itself. In Claude Code that's a "No" or Esc at its prompt. */
  function hungUp(entry: Waiting): void {
    if (waiting.has(entry.held.id)) {
      return asksToo(entry) ? takeBack([entry], true) : letGo([entry], 'closed');
    }
    const d = atDesk.find((x) => x.open === entry);
    if (!d) return;
    d.open = undefined;
    d.gone = true;
    typed.set(d.agent, { answers: typed.get(d.agent)?.answers ?? 0, at: host.now() });
    tellDesk();
  }

  /** An identical one still waits: whatever runs later may be its doing as much as this one's. */
  const twinWaits = (a: Mark): boolean => [...waiting.values()].some((w) => w.agent === a.agent && w.match === a.match);

  /** Somebody's turn ended, or the whole session did. `keep`: what goes on waiting all the same. */
  function ended(who: (m: { agent: string; helper?: string }) => boolean, turn = false, keep: (w: Waiting) => boolean = () => false): void {
    const theirsWaiting = [...waiting.values()].filter(who);
    // With the session or its terminal gone, there is nobody to ask again.
    if (!turn) for (const w of theirsWaiting) w.idle = false;
    letGo(theirsWaiting.filter((w) => !keep(w)), 'over');
    const theirs = [...answered.values()].filter(who);
    const mixed = mixedIn(theirs);
    for (const a of theirs) say(a, a.decision === 'deny' && !mixed.has(a.match) && !twinWaits(a) ? 'applied' : 'unconfirmed');
    // That a request was dropped outlasts turns: the next one may be seconds away, and nothing else says it.
    dropAtDesk((d) => who(d) && !(turn && d.why === 'dropped'));
  }

  /** What was allowed once and denied once, so nobody can say which of them ran. */
  function mixedIn(list: Answered[]): Set<string> {
    const allowed = new Set(list.filter((a) => a.decision === 'allow').map((a) => a.match));
    return new Set(list.filter((a) => a.decision === 'deny' && allowed.has(a.match)).map((a) => a.match));
  }

  /** A tool ran. */
  function ran(agent: string, o: Parameters<ApprovalDesk['noteHook']>[2]): void {
    const same = (m: Mark | AtDesk): boolean => m.agent === agent && !!m.engine && m.match === matchOf(o, m.engine);
    const waits = [...waiting.values()].filter(same);
    const got = [...answered.values()].filter(same);
    const allow = got.find((a) => a.decision === 'allow');
    if (mixedIn(got).size) for (const a of got) say(a, 'unconfirmed');
    else if (allow) say(allow, 'applied');
    else if (got.length) for (const a of got) say(a, waits.length ? 'unconfirmed' : 'desk');

    // It ran after all, so nothing is left to say about a dropped one.
    dropAtDesk((d) => !asks(d) && same(d));

    if (waits.length > 1 || (waits.length && !allow)) {
      const asking = waits.filter((w) => !w.idle);
      // Idle ones have no prompt. When the allow explains the run they go on waiting. When nothing does, they are let
      // go without a word: a match has just run, so "nothing ran" may not be true.
      const gone = allow ? asking : waits;
      for (const w of gone) w.idle = false;
      const still = asking.slice(allow ? 0 : 1);
      letGo(gone, 'over');
      // One of them ran. The others are asking in the terminal now.
      if (on()) putAtDesk(...still.map(({ helper, engine, match }) => ({ agent, helper, engine, match, why: 'not-held' as const })));
    } else if (!waits.length && !got.length) {
      const first = atDesk.find(same);
      dropAtDesk((d) => d === first);
    }
  }

  const answeredLately = (agent: string, now: number): boolean => now - (answeredAt.get(agent) ?? -Infinity) <= NEXT_PROMPT_MS;
  const watching = (): boolean => waiting.size > 0 || atDesk.some((d) => d.open);

  return {
    request(r) {
      if (!on()) return undefined;
      const now = host.now();
      askedAt.set(r.agent, now);
      let why: DeskReason | undefined;
      let match = '';
      try {
        why = barred(r)
          ?? (!sure('the engine', () => host.available(r.engine)) ? 'engine'
            : waiting.size >= MAX_HELD || !sure('the phones', () => host.paired() && host.reach()) ? 'not-held'
              : sure('the desk', () => host.away(now)) ? undefined
                // Claude Code's prompt can be there before its hook gets here, and so can the answer to it.
                : asksToo(r) ? (answeredLately(r.agent, now) ? 'at-desk' : undefined)
                  : sure('the choice in Settings', () => host.always()) ? undefined : 'at-desk');
        match = matchOf(r, r.engine);
      } catch {
        why ??= 'cannot-show';
      }
      // Asked again: what was said of the dropped one is over. Anything else it asks may be the app's own work, which
      // nobody has seen.
      dropAtDesk((d) => !asks(d) && d.agent === r.agent && d.match === match);
      const open = why === 'not-held' && asksToo(r) && !answeredLately(r.agent, now)
        && waiting.size + atDesk.filter((d) => d.open).length < MAX_HELD
        && sure('the phones', () => host.paired());
      if (why && !open) {
        putAtDesk({ agent: r.agent, helper: r.helper, engine: r.engine, match, why });
        return undefined;
      }
      const input = r.input as Record<string, unknown>;
      const reason = r.reason ?? (typeof input.description === 'string' ? input.description : undefined);
      const held: Held = {
        id: randomBytes(18).toString('base64url'),
        digest: createHash('sha256').update(canonical([r.engine, r.agent, r.session ?? null, r.cwd, r.tool, r.input])).digest('base64url'),
        agent: r.agent, ...(r.helper ? { helper: r.helper } : {}), engine: r.engine, cwd: r.cwd, tool: r.tool!, input: r.input,
        ...(reason ? { reason } : {}), at: now, until: now + PHONE_LIMITS.holdMs
      };
      const entry: Waiting = { held, request: r, agent: r.agent, helper: r.helper, engine: r.engine, match };
      if (why) putAtDesk({ agent: r.agent, engine: r.engine, match, why, open: entry });
      else waiting.set(held.id, entry);
      r.onClosed(() => hungUp(entry));
      changed();
      return why ? 'open' : held;
    },

    async answer(id, digest, decision) {
      const entry = waiting.get(id);
      if (!entry || (decision !== 'allow' && decision !== 'deny')) return 'gone';
      if (digest !== entry.held.digest) return 'changed';
      if (!on()) { letGo([entry], 'off'); return 'gone'; }
      if (host.now() >= entry.held.until) { letGo([entry], 'timeout'); return 'gone'; }
      // Taken out first, so that nobody answers it twice.
      waiting.delete(id);
      const { agent, helper, engine, match, near } = entry;
      const a: Answered = { id, agent, helper, engine, match, near, decision, writing: true };
      for (const old of [...answered.values()].slice(0, Math.max(0, answered.size + 1 - MAX_ANSWERED))) say(old, 'unconfirmed');
      answered.set(id, a);
      changed();
      let written = false;
      try { written = await entry.request.reply(reply(decision)) === true; } catch { /* the hook hung up */ }
      if (!written) {
        answered.delete(id);
        return 'gone';
      }
      a.writing = false;
      if (engine === 'codex') {
        for (const twin of [...waiting.values(), ...answered.values()]) {
          if (twin !== a && twin.agent === agent && twin.match === match) (twin.near ??= new Set()).add(decision);
        }
      }
      if (asksToo(entry) && !entry.seen) noticeOwed.set(agent, entry.held.at + NOTICE_MS);
      if (!helper) each([() => host.attention.answered(agent)]);
      if (a.how) say(a, a.how);
      // No further end of turn comes to say it, and a denied command can't run.
      else if (entry.idle && decision === 'deny') say(a, mixedIn([...answered.values()].filter((x) => x.agent === agent)).has(match) || twinWaits(a) ? 'unconfirmed' : 'applied');
      return 'handed';
    },

    release(id, why) {
      const entry = waiting.get(id);
      if (entry) letGo([entry], why);
    },

    list: () => [...waiting.values()].map((w) => w.held),

    noteHook(agent, event, o) {
      const own = (m: { agent: string; helper?: string }): boolean => m.agent === agent && m.helper === o.helper;
      if (event === 'Notification') {
        if (!on() || o.helper || classifyHook(event, o.message, o.notificationType) !== 'needsHuman') return;
        for (const w of [...waiting.values(), ...atDesk.flatMap((d) => d.open ?? [])]) if (own(w)) w.seen = true;
        const mine = [...waiting.values(), ...atDesk.filter((d) => !d.gone)].some(own);
        // It comes even if the tool has run by now. Only one does, so the next is about another prompt.
        const owed = !mine && host.now() <= (noticeOwed.get(agent) ?? -Infinity);
        if (!mine) noticeOwed.delete(agent);
        if (!mine && (owed || [...answered.values()].some(own))) each([() => host.attention.answered(agent)]);
        else if (!mine && host.now() - (askedAt.get(agent) ?? -Infinity) > NOTICE_MS) putAtDesk({ agent, why: 'no-hook' });
        return;
      }
      // The key was for what came before this step: a message that was sent, or an earlier prompt.
      if (!o.helper && (event === 'UserPromptSubmit' || event === 'PreToolUse')) answeredAt.delete(agent);
      if (event === 'SessionEnd' || (event === 'SessionStart' && o.source !== 'compact')) return ended(o.helper ? own : (m) => m.agent === agent);
      if (TURN_ENDS.has(event) || (event === 'SubagentStop' && o.helper)) {
        // Codex's model may end its turn while the hook still waits (seen with 0.180.0). After an agent's own `Stop`
        // an allow was seen to run the command, so it stays held. A helper's was never tried: it is dropped.
        if (event === 'Stop' || event === 'SubagentStop') {
          for (const w of waiting.values()) if (own(w) && w.engine === 'codex') w.idle = true;
        }
        return ended(own, true, (w) => event === 'Stop' && w.engine === 'codex');
      }
      if (RAN.has(event)) ran(agent, o);
      // Claude Code asks for one thing at a time, so its next step means that the prompt is gone.
      dropAtDesk((d) => own(d) && (d.why === 'no-hook' || (event === 'PreToolUse' && d.engine === 'claude')));
    },

    noteTerminal(agent, up) {
      if (up) return;
      answeredAt.delete(agent);
      noticeOwed.delete(agent);
      ended((m) => m.agent === agent);
    },

    noteKeys(agent, data, person = true) {
      const closes = CLOSES.test(data);
      // A paste can hold the Enter too.
      const may = MAY_ANSWER.test(data) || /[\r\n]/.test(data);
      if (closes || may || ANSWERS.claude.test(data)) {
        answeredAt.set(agent, host.now());
        if (person) takeBack([...waiting.values()].filter((w) => w.agent === agent && asksToo(w)));
      }
      const all = atDesk.filter((d) => d.agent === agent);
      if (!all.length) return;
      const mine = all.filter((d) => !d.gone);
      const asking = mine.filter(asks);
      const answer = ANSWERS[all.at(-1)!.engine ?? 'claude'].test(data);
      if (may) all.forEach(hangUp);
      if (!closes && !answer && (!data || data.startsWith('\x1b'))) return;
      // With several prompts nobody knows whose answer it is, and a phone mustn't be shown one that was answered.
      if (closes || answer) all.forEach(hangUp);
      const answers = (typed.get(agent)?.answers ?? 0) + (answer && asking.length ? 1 : 0);
      // After a "No" neither engine sends a hook. With several prompts, each answer is only one's.
      const gone = mine.length > 0 && (asking.length ? closes || answers >= asking.length : person && (closes || answer));
      // What was only dropped leaves no prompt to count answers for.
      if (mine.length === asking.length || asking.length) typed.set(agent, { answers: gone ? 0 : answers, at: host.now() });
      if (!gone) return;
      for (const d of asking) d.gone = true;
      // Whoever answers at the terminal has seen what was dropped there too.
      if (person) dropAtDesk((d) => d.agent === agent && !asks(d));
      tellDesk();
    },

    holdsInput(agent) {
      if ([...waiting.values()].some((w) => w.agent === agent)) return true;
      // A dropped request left no prompt.
      if (!atDesk.some((d) => d.agent === agent && asks(d))) return false;
      // One "No" may have ended several, so any key is enough for a look.
      const at = typed.get(agent)?.at;
      return at !== undefined && host.now() - at >= NEXT_PROMPT_MS ? 'look' : true;
    },

    tick(now) {
      if (!on()) {
        letGo([...waiting.values()], 'off');
        dropAtDesk(() => true);
        return;
      }
      // Claude Code's notice says that its prompt is there. Without one, the hook may be what keeps it away.
      for (const { open } of [...atDesk]) {
        if (open && (now >= open.held.until || (!open.seen && now - open.held.at > NOTICE_MS))) hangUp(atDesk.find((d) => d.open === open)!);
      }
      if (!watching()) return;
      if (!sure('the phones', () => host.paired())) {
        atDesk.forEach(hangUp);
        return letGo([...waiting.values()], 'off');
      }
      if (!sure('the desk', () => host.away(now))) letGo([...waiting.values()].filter((w) => !stays(w, now)), 'back');
      letGo([...waiting.values()].filter((w) => now >= w.held.until), 'timeout');
      if (atDesk.some((d) => d.open) && sure('the phones', () => host.reach())) handOver();
    },
    watching,

    onSettled(cb) { settledListeners.add(cb); return () => { settledListeners.delete(cb); }; },
    onChange(cb) { changeListeners.add(cb); return () => { changeListeners.delete(cb); }; },
    onReturned(cb) { returnedListeners.add(cb); return () => { returnedListeners.delete(cb); }; },
    dropped,
    onDropped(cb) { droppedListeners.add(cb); return () => { droppedListeners.delete(cb); }; },
    forget(id) {
      const one = atDesk.find((d) => d.held?.id === id);
      if (one) dropAtDesk((d) => !asks(d) && d.agent === one.agent && d.helper === one.helper);
    },

    close() {
      closed = true;
      letGo([...waiting.values()], 'off');
      dropAtDesk(() => true);
    }
  };
}
