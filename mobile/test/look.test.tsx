import fs from 'node:fs';
import path from 'node:path';
import { NavigationContainer } from '@react-navigation/native';
import { act, render, screen } from '@testing-library/react-native';
import { startI18n } from '../src/i18n';
import { OfficePages } from '../src/screens/OfficePages';
import { Face, faceOf } from '../src/parts/Face';
import { DIM, palettes } from '../src/parts/theme';
import { fixtures, officeOf, viewOf } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

type Rgb = number[];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const light = (c: Rgb): number => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: Rgb, b: Rgb): number => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
/** What a color is on a page that may be old. */
const dimmed = (c: string, paper: string): Rgb => rgb(c).map((v, i) => v * DIM + rgb(paper)[i] * (1 - DIM));

describe.each(['light', 'dark'] as const)('%s', (name) => {
  const c = palettes[name];
  test.each([
    ['ink', 'paper'], ['ink', 'card'], ['quiet', 'paper'], ['quiet', 'card'], ['good', 'paper'], ['onMark', 'mark'], ['paper', 'ink']
  ] as const)('%s on %s can be read, on a dimmed page too', (text, behind) => {
    expect(contrast(rgb(c[text]), rgb(c[behind]))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dimmed(c[text], c.paper), dimmed(c[behind], c.paper))).toBeGreaterThanOrEqual(4.5);
  });
  test('the edge of what can be pressed is seen', () => {
    expect(contrast(rgb(c.line), rgb(c.paper))).toBeGreaterThanOrEqual(3);
  });
});

test('everyone in the office has a face, and somebody unknown gets a neutral one', () => {
  const files = fs.readdirSync(path.join(__dirname, '../assets/faces')).filter((f) => !f.includes('@'));
  const unknown = faceOf('unknown');
  for (const file of files.filter((f) => f !== 'unknown.png')) expect(faceOf(file.replace('.png', '').replace('_', '-'))).not.toBe(unknown);
  // Offices from before the animals have this one on file.
  expect(faceOf('michael')).toBe(faceOf('bear'));
  for (const no of [undefined, '', 'walrus', 'constructor', '../bear']) expect(faceOf(no)).toBe(unknown);
});

const { snapshot } = fixtures().en;
beforeAll(startI18n);

test('a face says nothing to a screen reader', async () => {
  await render(<Face character="bear" />);
  expect(screen.queryByTestId('face')).toBeNull();
  expect(screen.getByTestId('face', { includeHiddenElements: true })).toBeTruthy();
});

test('faces are beside the names on every kind of page, and no text is cut or kept small', async () => {
  const faces = () => screen.queryAllByTestId('face', { includeHiddenElements: true }).length;
  const question = snapshot.needs.find((n) => n.question)!;
  for (const [page, id] of [[], ['Job', 'left'], ['Agent', snapshot.agents[0].id], ['Question', question.id], ['Approval', snapshot.approvals[0].id]] as [string?, string?][]) {
    const state = page ? { routes: [{ name: page, params: { id } }] } : undefined;
    await render(<NavigationContainer initialState={state}><OfficePages source={officeOf(viewOf(snapshot))} forget={null} /></NavigationContainer>);
    await act(async () => {});
    expect([page, faces()]).not.toEqual([page, 0]);
    const walk = (node: any, high: boolean): void => {
      if (!node || typeof node === 'string') return;
      const style = Object.assign({}, ...[node.props?.style].flat(9).filter(Boolean));
      if (node.type === 'Text') {
        expect(node.props.numberOfLines).toBeFalsy();
        expect(node.props.allowFontScaling).not.toBe(false);
        expect([high, style.height, style.maxHeight]).toEqual([false, undefined, undefined]);
      }
      for (const child of node.children ?? []) walk(child, high || style.height !== undefined);
    };
    for (const part of screen.getAllByTestId('part')) walk(part, false);
    await screen.unmount();
  }
});

test.each([['light', 'dark'], ['dark', 'light']] as const)('in %s the status bar is written in %s', async (scheme, style) => {
  const look = jest.spyOn(require('react-native/Libraries/Utilities/useColorScheme'), 'default').mockReturnValue(scheme);
  await render(<NavigationContainer><OfficePages source={officeOf(viewOf(null))} forget={null} /></NavigationContainer>);
  expect(JSON.stringify(screen.toJSON())).toContain(`"statusBarStyle":"${style}"`);
  look.mockRestore();
});
