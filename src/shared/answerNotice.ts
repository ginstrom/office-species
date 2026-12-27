/** What the agent that asked is told when its question is answered. */
import { chosenLine, type HumanQA } from './humanQuestion';

/** The message that carries the answer to the agent that asked (or the god)
 *  so it picks the answer up and unblocks the card. `chosen`: the options
 *  picked, as the card showed them (humanQuestion.ts). */
export function answerNotice(task: { id: string; title?: string }, open: HumanQA, text: string, chosen?: number[], to = 'god'): { to: string; act: 'inform'; subject: string; body: string } {
  const chose = chosenLine(open, chosen);
  // Cards are written by hand: one with no title is named as the window names it.
  const title = typeof task.title === 'string' ? task.title : '(untitled)';
  return {
    to,
    act: 'inform',
    subject: `HUMAN ANSWER on task "${title}"`,
    body: [
      `The human answered the open question on task ${task.id} ("${title}"):`,
      `Q: ${open.q}`,
      ...(chose ? [chose] : []),
      `A: ${text}`,
      'The answer is also recorded in the card\'s humanQA. Act on it, unblock the card, and continue the work.'
    ].join('\n')
  };
}
