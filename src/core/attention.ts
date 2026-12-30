/**
 * Who needs the person, and what each agent is doing, worked out in main so it
 * can be told to a phone. The tray takes its line from here.
 *
 * The statuses follow the window's (renderer/hooks/useHive.ts, its hook,
 * breaker, exit and quiet terminal listeners). The window keeps its own, so a
 * change there has to be made here too: test/phone-attention.test.cjs runs both
 * on the same events. The count is `glance`, the same function as before.
 */
import { bridgeOf, providerPreset, type AgentProvider } from '../shared/agentProvider';
import { statusAfterDelivery, statusWhenBreakerClears } from '../shared/agentStatus';
import { askLabels, askRef } from '../shared/askOptions';
import type { AttentionNow, DeskReason, Need, NeedKind } from '../shared/attention';
import { AT_WORK, STOPPED, glance, type Glance } from '../shared/glance';
import { classifyHook } from '../shared/hookClassify';
import { askClosed, isDoneCard, type HumanAskLike } from '../shared/humanAsk';
import type { Job } from '../shared/jobs';
import { OpenQuestionTracker } from '../shared/openQuestion';
import { PHONE_LIMITS } from '../shared/phone/limits';
import { RESPONSE_STYLE_TAG } from '../shared/responseStyle';

/** The window's QUIESCE_IDLE_MS. */
const QUIET_MS = 12_000;
/** How long a need that was there before a reload keeps its ID while it's away. */
const RELOAD_MS = 60_000;
/** How long a person's message may sit untaken by an idle bear before it needs them. */
export const TAKEN_MS = 30_000;
/** What the window types in front of a message for an engine without hooks. */
const STANDING = new RegExp(`^\\s*(?:<(${RESPONSE_STYLE_TAG}|goal)>[\\s\\S]*?</\\1>\\s*)+`);

export interface Attention {
  now(): AttentionNow;
  onChange(cb: (now: AttentionNow) => void): () => void;
  noteHook(agentId: string | undefined, event: string, o?: { message?: string; tool?: string; source?: string; notificationType?: unknown }): void;
  noteBreaker(agentId: string, level: string): void;
  noteTerminal(agentId: string, up: boolean): void;
  /** The agent's process ended on its own, which the window is told. A terminal
   *  the app takes down itself only goes to noteTerminal. */
  noteExit(agentId: string): void;
  /** Cards, jobs or the roster changed. */
  refresh(): void;
  setHeld(list: { id: string; agent: string; at: number }[]): void;
  /** Why its terminal waits. `dropped`: a dropped request stands too, whichever reason is told. */
  setDesk(agentId: string, why: DeskReason | null, dropped?: boolean): void;
  /** The prompt its terminal seemed to be waiting at was answered from a phone. */
  answered(agentId: string): void;
  /** What the window read off an agent's terminal (hooks/usePtyParser.ts). */
  screen(agentId: string, status: 'working' | 'idle' | 'waiting' | 'blocked'): void;
  /** The window typed this message into the agent's terminal and it went. */
  delivered(agentId: string, text: string): void;
  /** Every few seconds: a turn that ended without a hook goes idle. */
  tick(): void;
  /** The window loaded again and starts every agent at idle. */
  windowReloaded(): void;
  /** The tray's line. */
  glance(): Glance;
}

export interface AttentionHost {
  now(): number;
  roster(): ReadonlyArray<{ id: string; provider?: AgentProvider; sleeping?: boolean; archived?: boolean }>;
  jobs(): readonly Job[];
  cards(): ReadonlyArray<{ id?: unknown; status?: unknown; humanQA?: unknown }>;
  /** When the agent's terminal last printed, or undefined. */
  lastOutputAt(agentId: string): number | undefined;
  /** A person's message about a job that the agent hasn't taken. `closed`: the office isn't open for them to take it. */
  untaken?(): { agent: string; job: string; closed?: boolean } | null;
}

interface Agent { status: string; up: boolean; exited?: boolean; breaker?: string }

type Found = Omit<Need, 'id' | 'since'> & { key: string; since?: number };

export function createAttention(host: AttentionHost): Attention {
  const agents = new Map<string, Agent>();
  const questions = new OpenQuestionTracker();
  const desk = new Map<string, DeskReason>();
  const drops = new Set<string>();
  let held: { id: string; agent: string; at: number }[] = [];
  /** A need's ID, kept while the thing it is about lasts. */
  const known = new Map<string, { id: string; since: number }>();
  /** After the window loads again, what it reported is gone until it says it again: those IDs wait for it. */
  let spared = { keys: new Set<string>(), until: 0 };
  const run = host.now().toString(36);
  let made = 0;
  const listeners = new Set<(now: AttentionNow) => void>();
  /** Since when the message about this job has been seen waiting for an agent that isn't at work. */
  let waiting: { job: string; since: number } | null = null;
  let current: AttentionNow = { agents: {}, needs: [], people: 0 };
  let line: Glance = { working: 0, needYou: 0, jobs: 0 };
  let told = JSON.stringify([current, line]);

  const agent = (id: string): Agent => {
    let a = agents.get(id);
    if (!a) agents.set(id, a = { status: 'idle', up: false });
    return a;
  };
  const armed = (a: Agent): boolean => a.breaker === 'constrained' || a.breaker === 'stopped';

  function questionNeeds(jobs: readonly Job[]): Found[] {
    const out: Found[] = [];
    let cards: ReturnType<AttentionHost['cards']> | undefined;
    for (const job of jobs) {
      if (job.state !== 'open') continue;
      if (job.asks) {
        const { at, by } = job.asks;
        out.push({ key: `reply:${job.id}:${at}`, kind: 'question', reply: true, job: job.id, agent: by, since: Date.parse(at) });
      }
      for (const piece of job.pieces) {
        if (!piece.question || piece.state !== 'blocked') continue;
        cards ??= host.cards();
        const base = { kind: 'question' as NeedKind, job: job.id, ...(piece.owner ? { agent: piece.owner } : {}) };
        const card = cards.find((c) => c?.id === piece.card);
        const qa = (!isDoneCard(card) && Array.isArray(card?.humanQA) ? card.humanQA : []) as Array<HumanAskLike & { q: string; options?: unknown }>;
        // Agents write cards, so an entry can be anything.
        const asks = qa.filter((e) => !!e && typeof e.q === 'string');
        const open = asks.filter((e) => !askClosed(e));
        for (const e of open) {
          const ref = askRef({ humanQA: asks }, e);
          if (!askLabels(e.options).length) ref.labels = [];
          const taskId = card!.id as string;
          out.push({ ...base, key: `question:${taskId}:${JSON.stringify([ref.q, ref.askedAt, ref.nth])}`, question: { taskId, ref } });
        }
        // The card is gone or unreadable: the count still has this piece.
        if (!open.length) out.push({ ...base, key: `question:piece:${piece.id}` });
      }
    }
    return out;
  }

  function compute(): void {
    const roster = host.roster().filter((r) => !r.archived);
    const jobs = host.jobs();
    const states: AttentionNow['agents'] = {};
    const found: Found[] = [];
    const counted: { id: string; status: string }[] = [];
    for (const r of roster) {
      const a = agent(r.id);
      // The window shows a sleeper as asleep whatever it was doing, and as idle when it wakes.
      if (r.sleeping) { a.status = 'idle'; questions.forget(r.id); }
      const approvals = r.sleeping ? [] : held.filter((h) => h.agent === r.id);
      // Codex never says that its terminal asks, so the reason from the approvals is enough.
      const asks = approvals.length > 0 || (desk.has(r.id) && !STOPPED.has(a.status));
      const status = r.sleeping ? 'sleeping' : asks ? 'waiting' : a.status;
      counted.push({ id: r.id, status });
      const hooked = providerPreset(r.provider ?? 'claude').hiveAware || !!bridgeOf(r.provider);
      states[r.id] = r.sleeping ? 'asleep' : !a.up ? 'gone' : !hooked ? 'unknown'
        : STOPPED.has(status) ? 'waiting' : AT_WORK.has(status) ? 'working' : 'idle';
      for (const h of approvals) found.push({ key: `approval:${h.id}`, kind: 'approval', agent: r.id, approval: h.id, since: h.at });
      if (!approvals.length && STOPPED.has(status)) {
        const kind = status === 'looping' ? 'held' : 'terminal';
        let why = desk.get(r.id);
        // A dropped request is no prompt: its need has its own ID, and gives way to one that is there.
        const gone = why === 'dropped' && !STOPPED.has(a.status);
        if (why === 'dropped' && !gone) why = undefined;
        found.push({ key: `${gone ? 'dropped' : kind}:${r.id}`, kind, agent: r.id, ...(why ? { why } : {}) });
      }
    }
    found.push(...questionNeeds(jobs));

    const untaken = host.untaken?.();
    const its = untaken && counted.find((c) => c.id === untaken.agent);
    if (!untaken || !its || (!untaken.closed && AT_WORK.has(its.status))) waiting = null;
    else {
      // The wait to be taken starts when the office opens.
      if (untaken.closed) waiting = null;
      else if (waiting?.job !== untaken.job) waiting = { job: untaken.job, since: host.now() };
      // A prompt that is shown already says why.
      const shown = found.some((n) => n.agent === untaken.agent && (n.kind !== 'question'));
      const why = untaken.closed ? 'office-closed' : waiting && host.now() - waiting.since >= TAKEN_MS ? 'not-taken' : undefined;
      if (!shown && why) {
        found.push({ key: `${why}:${untaken.job}`, kind: 'terminal', agent: untaken.agent, job: untaken.job, why, ...(waiting ? { since: waiting.since } : {}) });
        its.status = 'waiting';
        states[untaken.agent] = 'waiting';
      }
    }

    const kept = new Set<string>();
    const needs = found.map(({ key, since, ...need }): Need => {
      let was = known.get(key);
      if (!was) known.set(key, was = { id: `need-${run}-${++made}`, since: since ?? host.now() });
      kept.add(key);
      return { id: was.id, since: was.since, ...need };
    });
    // It keeps its ID while something else is shown, so that nobody is told of it twice.
    for (const id of drops) kept.add(`dropped:${id}`);
    // Nor of a request that went back to its terminal and may come again.
    for (const [key, { since }] of known) {
      if (key.startsWith('approval:') && host.now() - since < PHONE_LIMITS.holdMs) kept.add(key);
    }
    for (const key of [...known.keys()]) {
      if (!kept.has(key) && !(host.now() < spared.until && spared.keys.has(key))) known.delete(key);
    }

    line = glance(counted, jobs);
    current = { agents: states, needs, people: line.needYou };
  }

  function refresh(): void {
    try {
      compute();
      const next = JSON.stringify([current, line]);
      if (next === told) return;
      told = next;
      for (const cb of [...listeners]) cb(current);
    } catch (e) {
      console.error('[attention] could not work out who needs you:', e);
    }
  }

  /** The window's hook listener, without what it only draws. */
  function hook(id: string, event: string, o: Parameters<Attention['noteHook']>[2] = {}): void {
    const a = agent(id);
    a.up = true;
    a.exited = false;
    const pinned = armed(a);
    const to = (status: string): void => { if (!pinned) a.status = status; };
    if (questions.note(id, event, o.tool) === 'open') to('waiting');
    else if (event === 'PreCompact') to('compacting');
    else if (event === 'PreToolUse') { if (o.tool) to('working'); }
    else if (event === 'PostCompact' || event === 'PostToolUse' || event === 'UserPromptSubmit' || event === 'PreInvocation') to('working');
    else if (event === 'PostInvocation') to('idle');
    else if (event === 'Stop' || event === 'SubagentStop') { a.breaker = 'healthy'; a.status = 'idle'; }
    else if (event === 'Notification' && !pinned) {
      if (classifyHook(event, o.message, o.notificationType) === 'needsHuman') a.status = 'waiting';
      else if (!questions.isOpen(id)) a.status = 'idle';
    }
  }

  return {
    now: () => current,
    glance: () => line,
    onChange(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    refresh,
    noteHook(agentId, event, o) {
      if (!agentId) return;
      hook(agentId, event, o);
      refresh();
    },
    noteBreaker(agentId, level) {
      const a = agent(agentId);
      a.breaker = level;
      if (armed(a)) a.status = 'looping';
      else a.status = statusWhenBreakerClears(a.status, a.exited)?.status ?? a.status;
      refresh();
    },
    noteTerminal(agentId, up) {
      const a = agent(agentId);
      a.up = up;
      // The window's row keeps a guardrail stop on it: nobody tells it the terminal went.
      if (up || !(armed(a) && a.status === 'looping')) a.status = 'idle';
      if (up) a.exited = false;
      else questions.forget(agentId);
      refresh();
    },
    noteExit(agentId) {
      const a = agent(agentId);
      a.exited = true;
      a.status = 'idle';
      questions.forget(agentId);
      refresh();
    },
    answered(agentId) {
      const a = agent(agentId);
      if (a.status !== 'waiting' || questions.isOpen(agentId)) return;
      a.status = 'working';
      refresh();
    },
    screen(agentId, status) {
      agent(agentId).status = status;
      refresh();
    },
    delivered(agentId, text) {
      const a = agent(agentId);
      a.status = statusAfterDelivery(text.replace(STANDING, ''), armed(a), a.exited)?.status ?? a.status;
      refresh();
    },
    tick() {
      for (const [id, a] of agents) {
        if (a.status !== 'working') continue;
        const last = host.lastOutputAt(id);
        if (last !== undefined && last > 0 && host.now() - last > QUIET_MS) a.status = 'idle';
      }
      refresh();
    },
    windowReloaded() {
      spared = { keys: new Set(known.keys()), until: host.now() + RELOAD_MS };
      for (const [id, a] of agents) {
        a.status = 'idle';
        delete a.breaker;
        questions.forget(id);
      }
      refresh();
    },
    setHeld(list) { held = list.map((h) => ({ ...h })); refresh(); },
    setDesk(agentId, why, dropped) {
      if (why) desk.set(agentId, why); else desk.delete(agentId);
      if (why && (dropped || why === 'dropped')) drops.add(agentId); else drops.delete(agentId);
      refresh();
    }
  };
}
