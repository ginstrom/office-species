/** How text is cut and wrapped in the bubbles on the office floor. Pure. */

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;
/** 行頭禁則: marks that may not start a line. */
const NO_START = /[、。，．・：；？！ー々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ）］｝〕〉》」』】〙〗’”…‥,.!?:;)\]}%]/u;
/** 行末禁則: marks that may not end one. */
const NO_END = /[（［｛〔〈《「『【〘〖‘“([{]/u;
const LATIN = /[A-Za-z0-9_]/;

const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Text cut to a number of half-width columns, with an ellipsis if it was. */
export function cutBubble(text: string, columns: number): string {
  let used = 0;
  let kept = '';
  for (const { segment } of letters.segment(text)) {
    used += WIDE.test(segment) ? 2 : 1;
    if (used > columns) {
      while (kept && NO_END.test(kept.slice(-1))) kept = kept.slice(0, -1);
      return `${kept.trimEnd()}…`;
    }
    kept += segment;
  }
  return text;
}

/**
 * May a line end between these two letters of an unbroken run? Japanese has no
 * spaces, so a whole sentence is one run. A Latin word inside one stays whole;
 * a run that is only Latin, such as a long path, still breaks anywhere.
 */
export function mayBreakBetween(before: string, after: string, run: string): boolean {
  if (!WIDE.test(run)) return true;
  if (NO_START.test(after) || NO_END.test(before)) return false;
  return !(LATIN.test(before) && LATIN.test(after));
}
