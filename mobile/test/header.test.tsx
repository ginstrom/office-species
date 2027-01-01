/** What the screenshots showed: the title in the bar, and the times of a job's history. */
import { NavigationContainer } from '@react-navigation/native';
import { act, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { speak, startI18n } from '../src/i18n';
import { titleSize } from '../src/parts/theme';
import { OfficePages } from '../src/screens/OfficePages';
import { madeUp, officeOf, viewOf } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
beforeAll(startI18n);

const at = '2026-01-02T03:04:05.000Z';
const show = async (lang: string) => {
  const snapshot = madeUp({ office: { name: 'Dog Tech', lang }, jobs: [{ id: 'j1', title: 'A job', state: 'open', stage: 'working', openedAt: at, pieces: [], events: [{ seq: 1, at, kind: 'opened', agent: 'bear' }, { seq: 2, at, kind: 'opened', agent: 'pig' }] as never }] });
  await render(<NavigationContainer initialState={{ routes: [{ name: 'Job', params: { id: 'j1' } }] }}><OfficePages source={officeOf(viewOf(snapshot))} forget={null} /></NavigationContainer>);
  await act(async () => {});
};

test('the title grows with the text size of the phone, as far as the bar has room', async () => {
  const size = jest.spyOn(require('react-native/Libraries/Utilities/useWindowDimensions'), 'default');
  for (const [fontScale, points] of [[1, 17], [1.2, 20.4], [3, 23.8]]) {
    size.mockReturnValue({ width: 400, height: 800, scale: 2, fontScale });
    await show('en');
    expect(Number(/"titleFontSize":([\d.]+)/.exec(JSON.stringify(screen.toJSON()))?.[1])).toBeCloseTo(points);
    await screen.unmount();
  }
  size.mockRestore();
  // Android multiplies the size itself.
  expect(titleSize('android', 1)).toBe(20);
  expect(titleSize('android', 1.3)).toBe(20);
  expect(titleSize('android', 2) * 2).toBeCloseTo(28);
});

test('a time in the history is nearer to its own event than to the one before', async () => {
  await show('en');
  const events = screen.getAllByTestId('event');
  expect(events).toHaveLength(2);
  for (const event of events) {
    const { gap, paddingBottom } = StyleSheet.flatten(event.props.style);
    expect(event.children).toHaveLength(2);
    expect(paddingBottom).toBeGreaterThan(gap);
  }
});

test('the Japanese job page is headed as the rest of the app says it', async () => {
  await show('ja');
  expect(JSON.stringify(screen.toJSON())).toContain('"title":"案件"');
  await act(async () => { await speak('en'); });
});
