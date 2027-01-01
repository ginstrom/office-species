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
