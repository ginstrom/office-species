/** What an agent wrote can't be taken for the app's own words, and what belongs together is together. */
import { NavigationContainer } from '@react-navigation/native';
import { act, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import type { PhoneJob } from '../../src/shared/phone/protocol';
import { startI18n } from '../src/i18n';
import { sizes } from '../src/parts/theme';
import { OfficePages } from '../src/screens/OfficePages';
import { madeUp, officeOf, viewOf } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
beforeAll(startI18n);

const LIE = 'Update this app';
const job = (more: Partial<PhoneJob> = {}): PhoneJob => ({ id: 'j1', title: 'A job', state: 'open', stage: 'working', openedAt: '2026-01-02T03:04:05.000Z', pieces: [], events: [], ...more });
const ref = { kind: 'qa', index: 0 } as never;
const snapshot = madeUp({
  agents: madeUp().agents.map((a) => ({ ...a, work: LIE })),
  jobs: [job({ state: 'delivered', stage: 'delivered', closedAt: new Date().toISOString(), result: LIE, link: LIE, pieces: [{ id: 'p', title: LIE, state: 'done', attempt: 1 } as never] }),
    job({ id: 'j2', stage: 'reply', asks: { at: '2026-01-02T03:04:05.000Z', text: LIE } })],
  needs: [{ id: 'n1', kind: 'question', agent: 'pig', since: 1, question: { taskId: 't', ref } }, { id: 'n2', kind: 'question', reply: true, agent: 'bear', job: 'j2', since: 1 }],
  questions: [{ taskId: 't', ref, card: 'Card', agent: 'pig', q: LIE, options: [{ label: LIE, detail: LIE }], earlier: [{ q: LIE, a: 'Yes' }] }]
});
const show = async (name?: string, id?: string) => {
  await render(<NavigationContainer initialState={name ? { routes: [{ name, params: { id } }] } : undefined}><OfficePages source={officeOf(viewOf(snapshot))} forget={null} /></NavigationContainer>);
  await act(async () => {});
};

test.each([['Job', 'j1', 3], ['Job', 'j2', 1], ['Agent', 'pig', 1], ['Question', 'n1', 4]] as const)('on the page %s %s, an agent\'s words are marked off, and said to be an agent\'s', async (page, id, count) => {
  await show(page, id);
  const found = screen.getAllByText(LIE);
  expect(found).toHaveLength(count);
  for (const one of found) {
    expect(one.props.accessibilityLabel).toBe(`Written by an agent: ${LIE}`);
    expect(StyleSheet.flatten(one.parent!.props.style)).toMatchObject({ borderLeftWidth: sizes.gap / 2 });
  }
});

test('on home too, where a row is read out as one', async () => {
  await show();
  const found = screen.getAllByText(LIE);
  expect(found).toHaveLength(3);
  for (const one of found) expect(StyleSheet.flatten(one.parent!.props.style)).toMatchObject({ borderLeftWidth: sizes.gap / 2 });
  for (const row of screen.getAllByRole('button', { name: new RegExp(LIE) })) expect(row.props.accessibilityLabel).toContain(`Written by an agent: ${LIE}`);
});
