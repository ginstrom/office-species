/**
 * The open questions on the cards, as a phone sees them (view.ts).
 *
 * An answer finds its entry by the card's ID and the entry's own words (`ref`).
 * Where either holds a secret or can't be sent back (blank or too long), or the
 * question had to be cut, it is shown with a ref of `{ q: '', nth }`: there is
 * nothing to answer it by, and `readFromPhone` refuses it. `nth` is the entry's
 * place on the card, so a need still finds its question.
 */
import { askLabels, askRef } from '../../shared/askOptions';
import { askClosed, isDoneCard, type HumanAskLike, type HumanQARef } from '../../shared/humanAsk';
import { normalizeHumanQA } from '../../shared/humanQuestion';
import type { PhoneQuestion } from '../../shared/phone/protocol';
import { redactSecrets as clean } from '../../shared/redactSecrets';

type Entry = HumanAskLike & { q: string; options?: unknown; from?: unknown };

/** `taskId` and `ref.askedAt` as protocol.ts takes them from a phone. */
const ID_MAX = 200;
const ASKED_AT_MAX = 200;
/** What goes along of a card's text. All of it goes with every change, to every phone. */
const Q_MAX = 4000;
const TITLE_MAX = 200;
const EARLIER_KEPT = 5;
const EARLIER_MAX = 1000;

/** Cut after redacting, so no secret is cut out of its shape. */
function shown(text: string, max: number): string {
  const safe = clean(text);
  if (safe.length <= max) return safe;
  // Not between the two halves of a character.
  return `${safe.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

const isEntry = (e: unknown): e is Entry => !!e && typeof e === 'object' && typeof (e as Entry).q === 'string';

/** Can the phone have this ref as it is? */
function sendable(ref: HumanQARef): boolean {
  return ref.q.trim() !== '' && ref.q.length <= Q_MAX && clean(ref.q) === ref.q
    && (ref.askedAt === undefined || (ref.askedAt.length <= ASKED_AT_MAX && clean(ref.askedAt) === ref.askedAt))
    && (ref.labels ?? []).every((label) => clean(label) === label);
}

function cleanOption(o: unknown): unknown {
  if (typeof o === 'string') return clean(o);
  if (!o || typeof o !== 'object') return o;
  const { label, detail } = o as { label?: unknown; detail?: unknown };
  return { label: typeof label === 'string' ? clean(label) : label, detail: typeof detail === 'string' ? clean(detail) : detail };
}

const copy = ({ q, askedAt, nth, labels }: HumanQARef): HumanQARef => ({
  q, ...(askedAt !== undefined ? { askedAt } : {}), ...(nth !== undefined ? { nth } : {}), ...(labels ? { labels: [...labels] } : {})
});

const named = (ref: HumanQARef, taskId: string): string => JSON.stringify([taskId, ref.q, ref.askedAt, ref.nth]);

export function phoneQuestions(cards: readonly unknown[]): {
  questions: PhoneQuestion[];
  /** What to send for a need's question. */
  refFor(taskId: string, ref: HumanQARef): { taskId: string; ref: HumanQARef };
} {
  const questions: PhoneQuestion[] = [];
  const hidden = new Map<string, { taskId: string; ref: HumanQARef }>();
  for (const card of cards) {
    const { id, title, status, assignee, humanQA } = (card ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || isDoneCard({ status }) || !Array.isArray(humanQA)) continue;
    const taskId = shown(id, ID_MAX);
    const usable = taskId === id && id.trim() !== '' && id.length <= ID_MAX;
    const qa = humanQA.filter(isEntry);
    const earlier: PhoneQuestion['earlier'] = [];
    qa.forEach((e, at) => {
      if (typeof e.a === 'string' && e.a) {
        earlier.push({ q: shown(e.q, EARLIER_MAX), a: shown(e.a, EARLIER_MAX), ...(typeof e.answeredAt === 'string' ? { answeredAt: shown(e.answeredAt, ASKED_AT_MAX) } : {}) });
        if (earlier.length > EARLIER_KEPT) earlier.shift();
      }
      if (askClosed(e)) return;
      let ref: HumanQARef = askRef({ humanQA: qa }, e);
      // The labels before they're cut to length, so a secret can't be cut out of its shape.
      const options = Array.isArray(e.options) ? e.options.map(cleanOption) : e.options;
      if (!usable || !sendable(ref) || JSON.stringify(askLabels(options)) !== JSON.stringify(askLabels(e.options))) {
        const blank = { q: '', nth: at };
        hidden.set(named(ref, id), { taskId, ref: blank });
        ref = blank;
      }
      const asked = normalizeHumanQA({ ...e, options })!;
      const agent = typeof e.from === 'string' && e.from ? e.from : typeof assignee === 'string' ? assignee : '';
      questions.push({
        taskId, ref, card: shown(typeof title === 'string' ? title : '', TITLE_MAX), ...(agent ? { agent: shown(agent, ID_MAX) } : {}), q: shown(e.q, Q_MAX),
        ...(asked.options ? { options: asked.options } : {}),
        ...(asked.recommended !== undefined ? { recommended: asked.recommended } : {}),
        ...(asked.multi ? { multi: true } : {}),
        earlier: [...earlier]
      });
    });
  }
  return {
    questions,
    refFor: (taskId, ref) => hidden.get(named(ref, taskId))
      ?? { taskId: shown(taskId, ID_MAX), ref: clean(taskId) === taskId && sendable(ref) ? copy(ref) : { q: '' } }
  };
}
