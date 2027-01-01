/** What text costs to draw, and what of it is marked. Agents write it, at any length. */
import { render, screen } from '@testing-library/react-native';
import { Words } from '../src/parts/words';
import { inPieces, plainly } from '../src/parts/marks';
import { OfficeContext } from '../src/office';
import { officeOf, viewOf } from './fakes/source';

async function elements(text: string): Promise<number> {
  await render(<OfficeContext.Provider value={officeOf(viewOf(null))}><Words>{text}</Words></OfficeContext.Provider>);
  const count = (node: any): number => (typeof node === 'string' ? 0 : 1 + (node.children ?? []).reduce((n: number, c: any) => n + count(c), 0));
  const n = count(screen.toJSON());
  await screen.unmount();
  return n;
}

test('neighboring hidden characters are one mark, which says how many', async () => {
  expect(inPieces(`a${'\u200B'.repeat(2000)}b`)).toEqual([{ text: 'a' }, { code: 'U+200B ×2000' }, { text: 'b' }]);
  expect(plainly('a\u202E\u200B\u200B\u2066b')).toBe('aU+202E U+200B ×2 U+2066b');
  // Past a few kinds, the number of the rest.
  expect(plainly(`a${'\u200B\u200C'.repeat(1000)}b`)).toBe('aU+200B U+200C U+200B U+200C +1996b');
  expect(await elements(`a${'\u200B'.repeat(2000)}b`)).toBe(await elements('a\u200Bb'));
  expect(await elements(`a${'\u200B\u200C'.repeat(1000)}b`)).toBe(await elements('a\u200Bb'));
});

test('hidden characters between letters cost a limited number of elements, and each is still written out', async () => {
  const text = 'x\u200B'.repeat(8000);
  expect(await elements(text)).toBeLessThanOrEqual(50);
  const said = plainly(text);
  expect(said.match(/U\+200B/g)).toHaveLength(8000);
  expect(said.match(/x/g)).toHaveLength(8000);
  expect(said).not.toContain('\u200B');
});

test('half a character and a pile of accents are marked, whatever they stand on', () => {
  expect(plainly('a\uD83Db\uDE00')).toBe('aU+D83DbU+DE00');
  expect(plainly(`e${'\u0301'.repeat(30)}!`)).toBe('e\u0301\u0301\u0301U+0301 ×27!');
  // A selector that changes nothing can carry a message.
  expect(plainly(`a${'\uFE01'.repeat(9)}`)).toBe('a\uFE01\uFE01\uFE01U+FE01 ×6');
  // A hidden one among the first three is marked too.
  expect(plainly('e\u0301\u034F\u0301')).toBe('e\u0301U+034F\u0301');
  for (const plain of ['Tiếng Việt', 'e\u0302\u0301', 'か\u3099', 'שָּׁלוֹם', 'ก็ที่', '1️⃣']) expect(plainly(plain)).toBe(plain);
});

test('flags and families stay whole, and a flag that is none is marked', () => {
  for (const plain of ['🏴󠁧󠁢󠁥󠁮󠁧󠁿', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '🏴󠁧󠁢󠁷󠁬󠁳󠁿', '🇯🇵', '🏴‍☠️', '👨‍👩‍👧‍👦', '👩🏽‍❤️‍💋‍👨🏻', '👁️‍🗨️']) expect(plainly(plain)).toBe(plain);
  expect(plainly('🏴\u{E0068}\u{E0069}\u{E007F}')).toBe('🏴U+E0068 U+E0069 U+E007F');
});
