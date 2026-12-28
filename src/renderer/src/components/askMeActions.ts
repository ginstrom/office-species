/**
 * What answering or dismissing an open ask DOES, shared by every surface that
 * offers it, so the surfaces cannot drift into two protocols.
 *
 * Main writes the answer (human:answer, which also tells the agent that asked)
 * and the dismissal (hive:answerQuestion). The window names the
 * card and the ONE entry (askRef: its q, askedAt or nth, the labels shown) and the change;
 * main finds that entry on the card as it is on disk and changes only it, so
 * an entry the god added or edited since the window's last poll, and every
 * field the window never read, stays as it is. No such entry: 'gone', nothing
 * is written and the caller keeps the draft. withAnswer, withDismissal and
 * recordAnswer only show the change at once in the caller's own view.
 */
import type { HiveTask, HumanQA } from './TasksKanban';
import { openQuestion } from './TasksKanban';
import { dismissAllAtOnce, type DismissAllResult } from './askMeBulk';
import { rawChosen } from './humanQuestion';
import { askRef, type AskRef } from '@shared/askOptions';
import { answerRecipient, type AnswerRoster } from '@shared/askMeBadge';
import { answerNotice } from '@shared/answerNotice';

export { answerNotice, askRef };
export type { AskRef } from '@shared/askOptions';

/** The card's humanQA with the open entry answered, for the caller's own view.
 *  `open` is matched by identity only: a text match could mark another entry. */
export function withAnswer(qa: HumanQA[] | undefined, open: HumanQA, text: string, now = new Date().toISOString()): HumanQA[] {
  return (qa ?? []).map((e) => (e === open ? { ...e, a: text, answeredAt: now } : e));
}

/** The card's humanQA with the open entry dismissed, for the caller's own view:
 *  no fabricated answer, the question stays on the card, openQuestion() stops
 *  returning it. Matched by identity only. */
export function withDismissal(qa: HumanQA[] | undefined, open: HumanQA, now = new Date().toISOString()): HumanQA[] {
  return (qa ?? []).map((e) => (e === open ? { ...e, dismissedAt: now } : e));
}

/** Answer the open entry (`open` is the STORED entry; `chosen` the picks as the
 *  card showed them, sent as RAW positions). Main writes it on the card and
 *  tells the agent that asked (main/humanAnswers.ts). */
export function saveAnswer(task: HiveTask, open: HumanQA, text: string, chosen?: number[], now = new Date().toISOString()): Promise<{ ok: boolean; error?: string }> {
  const raw = rawChosen(open, chosen);
  return window.cth.humanAnswer({ taskId: task.id, ref: askRef(task, open), change: { a: text, answeredAt: now, ...(raw.length ? { chosen: raw } : {}) } });
}

/** Write a dismissal on the open entry. */
export function saveDismissal(task: HiveTask, open: HumanQA, now = new Date().toISOString()): Promise<{ ok: boolean; error?: string }> {
  return window.cth.hiveAnswerQuestion(task.id, askRef(task, open), { dismissedAt: now });
}

/** What became of an answer: sent; `gone`, main found no such open question
 *  (changed or closed while the person wrote) and wrote nothing; or `failed`,
 *  anything else (the answer stays in the box to try again). */
export type AnswerOutcome = 'sent' | 'gone' | 'failed';

/** Answer the card's open question.
 *  `chosen`: the options picked, as the card showed them; `text` already
 *  names them (composeAnswer). */
export async function answerOpenQuestion(task: HiveTask, text: string, chosen?: number[]): Promise<AnswerOutcome> {
  const open = openQuestion(task);
  const body = text.trim();
  if (!open) return 'gone';
  if (!body) return 'failed';
  const result = await saveAnswer(task, open, body, chosen);
  if (!result.ok) return result.error === 'gone' ? 'gone' : 'failed';
  return 'sent';
}

/** The message that tells the agent that asked its question was declined, with
 *  the person's reason (Decline is the dismissal plus this notice). */
export function declineNotice(task: HiveTask, open: HumanQA, reason: string, to = 'god'): { to: string; act: 'inform'; subject: string; body: string } {
  return {
    to,
    act: 'inform',
    subject: `HUMAN DECLINED on task "${task.title}"`,
    body: [
      `The human declined the open question on task ${task.id} ("${task.title}"):`,
      `Q: ${open.q}`,
      `Reason: ${reason}`,
      'The question is closed on the card\'s humanQA (dismissedAt). Do not wait for an answer: act on the reason and continue the work.'
    ].join('\n')
  };
}

/** Decline the card's open question: write the dismissal, then tell the agent
 *  that asked, with the reason. The reason is required: none, nothing is
 *  written ('failed'). Once the dismissal is written it is sent: a notice that
 *  fails is logged, as with an answer. */
export async function declineOpenQuestion(task: HiveTask, reason: string): Promise<AnswerOutcome> {
  const open = openQuestion(task);
  const why = reason.trim();
  if (!open) return 'gone';
  if (!why) return 'failed';
  const result = await saveDismissal(task, open);
  if (!result.ok) return result.error === 'gone' ? 'gone' : 'failed';
  let roster: AnswerRoster | null = null;
  try { roster = await window.cth.hiveRegistry(); } catch { /* unread: the god hears it */ }
  const to = answerRecipient(task, roster);
  try { await window.cth.hiveSend(declineNotice(task, open, why, to), 'human'); }
  catch (e) { console.error(`[askme] the decline on ${task.id} is saved, but the notice to ${to} failed:`, e); }
  return 'sent';
}

/** Dismiss the card's open question without answering it. */
export async function dismissOpenQuestion(task: HiveTask): Promise<boolean> {
  const open = openQuestion(task);
  if (!open) return false;
  const result = await saveDismissal(task, open);
  return !!result.ok;
}

/** What a single Dismiss asks main to change, or null when nothing is open. */
export function dismissalItem(task: HiveTask, now = new Date().toISOString()): { ref: AskRef; change: { dismissedAt: string } } | null {
  const open = openQuestion(task);
  return open ? { ref: askRef(task, open), change: { dismissedAt: now } } : null;
}

/** Dismiss every open question in the list AT ONCE (founder on rc.4: "it
 *  should be doing it all at once"): the single Dismiss's change for each card,
 *  sent in one call that main writes and commits once. askMeBulk counts. */
export function dismissAllOpenQuestions(tasks: readonly HiveTask[]): Promise<DismissAllResult> {
  const now = new Date().toISOString();
  return dismissAllAtOnce(tasks, (task) => dismissalItem(task, now),
    (items) => window.cth.hiveAnswerQuestions(items.map((i) => ({ taskId: i.id, ...i.patch }))));
}
