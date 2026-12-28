// Ported from Prozzta/guppyos 02d0d50b (MIT).
/**
 * The pure logic behind an ASK ME card with options (no React here, so every
 * surface that shows an ask can share it).
 *
 * A humanQA entry is written by hand by the god, so everything is validated:
 *   { q, a?, askedAt?, answeredAt?, dismissedAt?, from?,
 *     options?: [{ label, detail? }], recommended?: <option index>, multi?: boolean,
 *     chosen?: <option indexes the human picked> }
 * Indexes count from 0. Every new field is optional: an entry without them comes
 * out exactly as today, and `a` always carries the answer as text.
 */
import type { HumanQA } from './TasksKanban';
import { normalizeOptionsIndexed } from '../../../shared/askOptions';
import { rawChosen } from '../../../shared/humanQuestion';

// The option rule lives in shared/askOptions.ts so main checks an answer the
// same way; it is re-exported here for every surface that used it.
export { MAX_OPTIONS, MAX_RAW_OPTIONS, normalizeOptionsIndexed } from '../../../shared/askOptions';
export {
  chosenLine, composeAnswer, normalizeHumanQA, normalizeOptions, rawChosen, splitHeadline, togglePick, type HumanQAOption
} from '../../../shared/humanQuestion';

/** The answer as the card hands it to its host: `chosen` indexes the valid list the card showed. */
export interface ComposedAnswer {
  text: string;
  chosen?: number[];
}

/**
 * The card's humanQA with the open entry answered: `a` and `answeredAt`, plus `chosen`
 * (raw positions, from 0) when options were picked. `open` is matched by identity only,
 * as askMeActions.withAnswer does; with no picks the result is exactly withAnswer's. It
 * only shows the answer at once; main writes it (hive:answerQuestion).
 *
 * Pass the STORED entry (from task.humanQA, as main hands it over) as `open`, here and to
 * chosenLine; give only the card the normalized entry (normalizeHumanQA). A normalized
 * `open` would make the raw position map the identity and store the shown indexes.
 */
export function recordAnswer<T extends HumanQA>(qa: T[] | undefined, open: T, answer: ComposedAnswer, nowIso = new Date().toISOString()): T[] {
  const chosen = rawChosen(open, answer.chosen);
  return (qa ?? []).map((e) =>
    e === open
      ? { ...e, a: answer.text, answeredAt: nowIso, ...(chosen.length ? { chosen } : {}) }
      : e);
}

/** The key unsent picks are kept under: the question plus a hash of its option labels, so
 *  a rewrite that reorders or changes the options does not move picks onto other labels. */
export function picksKey(open: HumanQA): string {
  const labels = JSON.stringify((normalizeOptionsIndexed(open.options)?.options ?? []).map((o) => o.label));
  let h = 0x811c9dc5; // FNV-1a, 32 bit
  for (let i = 0; i < labels.length; i++) { h ^= labels.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${open.q}\u0000${h.toString(16)}`;
}
