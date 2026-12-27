/**
 * The one path for a person's answer to an open question (contracts K7, P4).
 * The window and the phone both answer here, so the card and the notice to the
 * agent that asked are the same whoever answered.
 *
 * A question the app itself asked (levelGate.ts) is checked here first, since
 * a click may start something and agents can edit the card. Nothing else
 * approves one.
 */
import type { HiveManager, HiveTask, HumanQA, HumanQAChange } from './hive';
import type { LevelGate } from './levelGate';
import { resolveTask } from '../shared/ticketKeys';
import { answerRecipient } from '../shared/askMeBadge';
import { answerNotice } from '../shared/answerNotice';
import { normalizeOptionsIndexed } from '../shared/askOptions';
import { askClosed, type HumanQARef } from '../shared/humanAsk';

interface AnswerHost {
  hive: Pick<HiveManager, 'enabled' | 'answerQuestions' | 'tasks' | 'registry' | 'send'>;
  /** A person's notice went out. */
  noticeSent?: () => void;
  /** The app's own questions. */
  gate?: Pick<LevelGate, 'check'>;
}

let host: AnswerHost | null = null;

export function bindHumanAnswers(h: AnswerHost): void { host = h; }

/** `told`: who heard of it already, for a question of the app's own. */
type Result = { taskId: string; ok: boolean; error?: 'gone' | 'invalid'; told?: string };

export function answerHumanQuestions(items: ReadonlyArray<{ taskId: string; ref: HumanQARef; change: HumanQAChange }>): Result[] {
  if (!host?.hive.enabled()) return items.map(({ taskId }) => ({ taskId, ok: false, error: 'gone' as const }));
  const { gate, hive } = host;
  const checks = items.map((item) => gate?.check(item) ?? null);
  const refused = (n: number): 'gone' | 'invalid' | undefined => { const c = checks[n]; return c && 'error' in c ? c.error : undefined; };
  const saved = hive.answerQuestions(items.filter((_, n) => !refused(n)));
  let next = 0;
  return items.map(({ taskId }, n) => {
    const error = refused(n);
    if (error) return { taskId, ok: false, error };
    const result = saved[next++];
    const check = checks[n];
    return check && 'settle' in check && result.ok ? { taskId, ...check.settle() } : result;
  });
}

export function answerAsPerson(o: {
  taskId: string; ref: HumanQARef; change: { a: string; answeredAt: string; chosen?: number[] };
}): { ok: true; told: string } | { ok: false; error: 'gone' | 'invalid' } {
  const { taskId, ref, change } = o ?? {};
  const text = typeof change?.a === 'string' ? change.a.trim() : '';
  if (typeof taskId !== 'string' || !taskId || typeof ref?.q !== 'string' || !text
    || typeof change.answeredAt !== 'string' || (change.chosen !== undefined && !Array.isArray(change.chosen))) {
    return { ok: false, error: 'invalid' };
  }
  if (!host?.hive.enabled()) return { ok: false, error: 'gone' };
  const { hive } = host;
  // Read before saving: the recipient is worked out from the question as it was open.
  const before = cardOf(hive, taskId);
  const roster = hive.registry();
  const { answeredAt, chosen } = change;
  const [saved] = answerHumanQuestions([{ taskId, ref, change: { a: text, answeredAt, ...(chosen ? { chosen } : {}) } }]);
  if (!saved.ok || !before) return { ok: false, error: saved.error ?? 'gone' };
  if (saved.told) { host.noticeSent?.(); return { ok: true, told: saved.told }; }
  let to = 'god';
  try {
    const open = answeredEntry(before, cardOf(hive, taskId), text, answeredAt);
    // The answered question's own asker: the card may hold a newer question by now.
    if (open) to = answerRecipient({ ...before, humanQA: [open] }, roster);
    if (!open) throw new Error('the answered question is no longer on the card');
    hive.send(answerNotice(before, open, text, shownPositions(open, chosen), to), 'human');
    host.noticeSent?.();
  } catch (e) {
    console.error(`[askme] the answer on ${before.id} is saved, but the notice to ${to} failed:`, e);
  }
  return { ok: true, told: to };
}

function cardOf(hive: AnswerHost['hive'], taskId: string): HiveTask | undefined {
  const ledger = hive.tasks() as { tasks?: HiveTask[] };
  return resolveTask(Array.isArray(ledger?.tasks) ? ledger.tasks : [], taskId) ?? undefined;
}

/** The entry the answer landed on, as it was while open. */
function answeredEntry(before: HiveTask, after: HiveTask | undefined, a: string, answeredAt: string): HumanQA | undefined {
  return before.humanQA?.find((entry, i) => {
    const now = after?.humanQA?.[i];
    // A hand written card can hold entries that are no question.
    return !!entry && typeof entry === 'object' && !askClosed(entry) && now?.a === a && now.answeredAt === answeredAt;
  });
}

/** `chosen` is kept as stored positions; the notice counts among the options a card shows. */
function shownPositions(open: HumanQA, chosen: number[] | undefined): number[] | undefined {
  const rawIndex = normalizeOptionsIndexed(open.options)?.rawIndex ?? [];
  return chosen?.map((i) => rawIndex.indexOf(i));
}
