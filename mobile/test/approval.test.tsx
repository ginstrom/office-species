/** A request that goes while its page is open: the page says what became of it, as the web page does. */
import { NavigationContainer } from '@react-navigation/native';
import { act, render, screen } from '@testing-library/react-native';
import type { Need } from '../../src/shared/attention';
import { startI18n } from '../src/i18n';
import { OfficePages } from '../src/screens/OfficePages';
import { madeUp, officeOf, viewOf } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const { phone } = require('../../src/locales/en/app.json');
const asked = madeUp({ approvals: [{ id: 'a1', agent: 'pig', engine: 'codex', tool: '', at: 1, until: 2 }] });
const terminal = (why: Need['why'], agent = 'pig'): Need[] => [{ id: 'n1', kind: 'terminal', agent, since: 1, why }];
beforeAll(startI18n);

const open = async (snapshot = asked) => {
  const office = officeOf(viewOf(snapshot));
  await render(<NavigationContainer initialState={{ routes: [{ name: 'Approval', params: { id: 'a1' } }] }}><OfficePages source={office} forget={null} /></NavigationContainer>);
  await act(async () => {});
  return office;
};

test.each([
  ['timed-out', phone.approval.why['timed-out']], ['dropped', phone.approval.why.dropped], ['at-desk', phone.approval.back]
] as const)('a request that ended with %s says so', async (why, words) => {
  const office = await open();
  await act(async () => office.change({ snapshot: madeUp({ needs: terminal(why) }) }));
  expect(screen.getByText(words)).toBeOnTheScreen();
  expect(screen.queryByText(phone.gone)).toBeNull();
});

test('the reason is still known after a moment without an office', async () => {
  const office = await open();
  await act(async () => office.change({ snapshot: null }));
  await act(async () => office.change({ snapshot: madeUp({ needs: terminal('timed-out') }) }));
  expect(screen.getByText(phone.approval.why['timed-out'])).toBeOnTheScreen();
});

test('one that is over, or that this page never showed, is gone', async () => {
  const office = await open();
  await act(async () => office.change({ snapshot: madeUp({ needs: terminal('timed-out', 'bear') }) }));
  expect(screen.getByText(phone.gone)).toBeOnTheScreen();
  await screen.unmount();
  await open(madeUp({ needs: terminal('timed-out') }));
  expect(screen.getByText(phone.gone)).toBeOnTheScreen();
});
