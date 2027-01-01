import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import type { PhoneConnection } from '../../src/shared/phoneClient/connection';
import { heldStill, OfficeContext, useOffice, type LiveOffice } from '../src/office';
import { inPieces, plainly } from '../src/parts/marks';
import { DIM, palettes } from '../src/parts/theme';
import { officeOf, viewOf } from './fakes/source';

// Checked by tsc: the connection is what the screens read.
export const live = (c: PhoneConnection): LiveOffice => c;

test('a page draws again only when what it reads has changed', async () => {
  const office = officeOf(viewOf(null, { name: 'One', can: ['command'] }));
  let drawn = 0;
  function Reader() {
    drawn++;
    const { name, can } = useOffice((v) => ({ name: v.name, can: v.can }));
    return <Text>{name + can.length}</Text>;
  }
  await render(<OfficeContext.Provider value={office}><Reader /></OfficeContext.Provider>);
  expect(drawn).toBe(1);
  await act(() => office.change({ lastContact: 5, can: ['command'] }));
  expect(drawn).toBe(1);
  await act(() => office.change({ name: 'Two' }));
  expect(screen.getByText('Two1')).toBeOnTheScreen();
});

describe('a page under a finger', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const snapshot = { office: { name: 'A', lang: 'en' } } as never;

  test('stays as it was until the finger leaves', () => {
    const office = officeOf(viewOf(snapshot, { name: 'One' }));
    const still = heldStill(office);
    const told = jest.fn();
    still.subscribe(told);
    still.hold();
    office.change({ name: 'Two' });
    expect(still.view().name).toBe('One');
    told.mockClear();
    still.letGo();
    jest.runAllTimers();
    expect(still.view().name).toBe('Two');
    expect(told).toHaveBeenCalled();
  });

  test('shows the change in the end when nobody says that the finger left', () => {
    const office = officeOf(viewOf(snapshot, { name: 'One' }));
    const still = heldStill(office);
    still.hold();
    office.change({ name: 'Two' });
    jest.runAllTimers();
    expect(still.view().name).toBe('Two');
  });

  test('waits ten seconds in all, however often the page is touched', () => {
    const office = officeOf(viewOf(snapshot, { name: 'One' }));
    const still = heldStill(office);
    still.hold();
    office.change({ name: 'Two' });
    for (let s = 0; s < 9; s++) { jest.advanceTimersByTime(1000); still.letGo(); still.hold(); }
    expect(still.view().name).toBe('One');
    jest.advanceTimersByTime(1000);
    expect(still.view().name).toBe('Two');
    // The next touch has its own ten.
    still.hold();
    office.change({ name: 'Three' });
    jest.advanceTimersByTime(9000);
    expect(still.view().name).toBe('Two');
  });

  test('never keeps an office that was forgotten or removed', () => {
    const office = officeOf(viewOf(snapshot));
    const still = heldStill(office);
    still.hold();
    office.change({ device: null, snapshot: null });
    expect(still.view().snapshot).toBeNull();
  });
});

test('characters that hide or turn the text around are written as codes', () => {
  expect(plainly('safe\u202Etxt.exe')).toBe('safeU+202Etxt.exe');
  expect(plainly('a\u200Bb\u2066c\u2069\uFEFF\u{E0041}\u0007')).toBe('aU+200BbU+2066cU+2069 U+FEFF U+E0041 U+0007');
  expect(inPieces('a\u202Eb')).toEqual([{ text: 'a' }, { code: 'U+202E' }, { text: 'b' }]);
  // Ordinary writing isn't marked: a full-width space, a tab, lines, a family, a heart, and a name's own form of a character.
  for (const plain of ['東京　本社', 'a\tb\nc', '👨‍👩‍👧', '❤️‍🔥', '葛\u{E0100}城', 'עברית']) expect(plainly(plain)).toBe(plain);
  expect(plainly('a\r\nb')).toBe('a\nb');
  // Outside a picture, a joiner hides.
  expect(plainly('pay\u200Dpal')).toBe('payU+200Dpal');
});

/** WCAG 2's contrast, with `over` showing through by what `opacity` leaves. */
function contrast(ink: string, paper: string, opacity = 1, over = paper): number {
  const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const seen = (c: string) => rgb(c).map((v, i) => v * opacity + rgb(over)[i] * (1 - opacity));
  const light = (c: string) => seen(c).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [a, b] = [light(ink), light(paper)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

test.each(Object.entries(palettes))('%s: everything can be read, on a dimmed page too', (_, c) => {
  for (const paper of [c.paper, c.card]) {
    for (const ink of [c.ink, c.quiet, c.good]) {
      expect(contrast(ink, paper)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, paper, DIM, c.paper)).toBeGreaterThanOrEqual(4.5);
    }
  }
  expect(contrast(c.onMark, c.mark)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.onMark, c.mark, DIM, c.paper)).toBeGreaterThanOrEqual(4.5);
});
