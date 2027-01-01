/**
 * Office text as it is, with each character that hides or turns text around written as its code: an agent or a web
 * page wrote it. An approval's action goes through src/shared/showAction.ts instead, which marks far more. That
 * needs Intl.Segmenter, which Hermes doesn't have.
 */
export type Piece = { text: string } | { code: string };

/** Ordinary spaces, tabs, line breaks and variation selectors aren't in it: Japanese names and emoji need the last. */
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF0-\uFFFB\u{13430}-\u{1343F}\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E00FF}]/gu;
const JOINER = '\u200D';
const PICTURE_BEFORE = /[\u2190-\u2BFF\uFE0F\u{1F000}-\u{1FAFF}]$/u;
const PICTURE_AFTER = /^[\u2190-\u2BFF\u{1F000}-\u{1FAFF}]/u;

/** A text has no more marks of their own than this: each is an element, and thousands take seconds to draw. */
const MOST_MARKS = 20;
/** And a mark names no more runs of the same character than this. */
const MOST_RUNS = 4;

const codeOf = (char: string): string => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** Neighbors as one mark: each code, how often it comes in a row, and how many more there are. */
function markOf(chars: string[]): string {
  const runs: { char: string; count: number }[] = [];
  let named = 0;
  for (const char of chars) {
    const last = runs.at(-1);
    if (last?.char === char) last.count++;
    else if (runs.length < MOST_RUNS) runs.push({ char, count: 1 });
    else break;
    named++;
  }
  return runs.map(({ char, count }) => codeOf(char) + (count > 1 ? ` ×${count}` : '')).join(' ') + (chars.length > named ? ` +${chars.length - named}` : '');
}

/** Past the most marks the codes go on in the text itself, in brackets, so that nothing is hidden unsaid. */
export function inPieces(said: string): Piece[] {
  const text = said.replace(/\r\n/g, '\n');
  const pieces: Piece[] = [];
  const rest: string[] = [];
  let [from, marks]: [number, number] = [0, 0];
  let run: string[] = [];
  const plain = (to: number): void => {
    if (to <= from) return;
    if (marks < MOST_MARKS) pieces.push({ text: text.slice(from, to) });
    else rest.push(text.slice(from, to));
  };
  const endRun = (): void => {
    if (!run.length) return;
    if (marks < MOST_MARKS) { pieces.push({ code: markOf(run) }); marks++; } else rest.push(`[${markOf(run)}]`);
    run = [];
  };
  for (const { 0: char, index } of text.matchAll(HIDDEN)) {
    // One inside a picture, such as a family, is part of it.
    if (char === JOINER && PICTURE_BEFORE.test(text.slice(Math.max(0, index - 2), index)) && PICTURE_AFTER.test(text.slice(index + 1, index + 3))) continue;
    if (index > from) { endRun(); plain(index); }
    run.push(char);
    from = index + char.length;
  }
  endRun();
  plain(text.length);
  if (rest.length) pieces.push({ text: rest.join('') });
  return pieces;
}

/** The same as one string, for a screen reader or a title. */
export const plainly = (said: string): string => inPieces(said).map((p) => ('code' in p ? p.code : p.text)).join('');
