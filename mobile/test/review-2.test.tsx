/** What the second review of these pages found. */
import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n from 'i18next';
import { AppState } from 'react-native';
import type { PhoneJob, PhoneSnapshot } from '../../src/shared/phone/protocol';
import { nameOf } from '../../src/shared/phoneClient/model';
import { startI18n } from '../src/i18n';
import { OfficePages } from '../src/screens/OfficePages';
import type { Pages, Target } from '../src/screens/routes';
import { madeUp, officeOf, viewOf } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const { phone } = require('../../src/locales/en/app.json');
const NOON = new Date(2027, 5, 1, 12).getTime();
let go: ReturnType<typeof useNavigationContainerRef<Pages>>;
beforeAll(startI18n);
beforeEach(() => { jest.useFakeTimers({ now: NOON, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }); });
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

function App({ office }: { office: ReturnType<typeof officeOf> }) {
  go = useNavigationContainerRef<Pages>();
  return <NavigationContainer ref={go}><OfficePages source={office} forget={null} /></NavigationContainer>;
}
async function open(snapshot: PhoneSnapshot, target?: Target, more = {}) {
  const office = officeOf(viewOf(snapshot, more));
  await render(<App office={office} />);
  await act(async () => { jest.advanceTimersByTime(100); });
  if (target) await act(async () => { go.navigate(target.page, { id: target.id }); jest.advanceTimersByTime(100); });
  return office;
}
const job = (more: Partial<PhoneJob> = {}): PhoneJob => ({ id: 'j1', title: 'Made-up job', state: 'delivered', stage: 'delivered', openedAt: NOON - 7_200_000, closedAt: NOON - 3_600_000, pieces: [], events: [], ...more } as PhoneJob);

test.each(['at midnight', 'when the app comes back'])('a time of yesterday gets its date %s, with nothing else changed', async (when) => {
  const listen = jest.spyOn(AppState, 'addEventListener');
  await open(madeUp({ jobs: [job()] }));
  expect(screen.getByText('11:00 AM')).toBeOnTheScreen();
  await act(async () => {
    if (when === 'at midnight') jest.advanceTimersByTime(12 * 3_600_000 + 2_000);
    else {
      jest.setSystemTime(NOON + 86_400_000);
      for (const [event, cb] of listen.mock.calls) if (event === 'change') cb('active');
    }
  });
  expect(screen.getByText('6/1, 11:00 AM')).toBeOnTheScreen();
});

test('a request whose time has run out says so, by the clock of the computer', async () => {
  const asked = madeUp({ approvals: [{ id: 'a1', agent: 'pig', engine: 'codex', tool: '', at: NOON, until: NOON + 60_000, same: 3 }] });
  await open(asked, { page: 'Approval', id: 'a1' }, { offset: 30_000 });
  expect(screen.getByText(phone.app.answer)).toBeOnTheScreen();
  expect(screen.getByText('Identical requests waiting: 3')).toBeOnTheScreen();
  await act(async () => { jest.advanceTimersByTime(31_000); });
  expect(screen.getByText(phone.approval.why['timed-out'])).toBeOnTheScreen();
  expect(screen.queryByText(phone.app.answer)).toBeNull();
});

test('a question without words has no empty box', async () => {
  await open(madeUp({
    needs: [{ id: 'n1', kind: 'question', agent: 'pig', since: 1, question: { taskId: 't', ref: { q: ' ' } } }],
    questions: [{ taskId: 't', ref: { q: ' ' }, agent: 'pig', card: '', q: ' ', earlier: [], askedAt: '' } as never]
  }), { page: 'Question', id: 'n1' });
  expect(screen.getByText(phone.app.answer)).toBeOnTheScreen();
  expect(screen.queryByLabelText(/Written by an agent/)).toBeNull();
});

test('two quick presses open a page once', async () => {
  await open(madeUp({ jobs: [job()] }));
  const row = screen.getByText('Made-up job');
  await act(async () => { void fireEvent.press(row); void fireEvent.press(row); jest.advanceTimersByTime(100); });
  expect(go.getRootState()!.routes.map((r) => r.name)).toEqual(['Home', 'Job']);
});

test('the name of a forgotten office\'s bear is not said afterwards', async () => {
  await open(madeUp());
  const bear = () => i18n.options.interpolation?.defaultVariables?.godName;
  expect(bear()).toBe('Made-up Bear');
  await screen.unmount();
  expect(bear()).not.toBe('Made-up Bear');
});

test('an unknown agent is never named after a part of JavaScript', () => {
  expect(nameOf([], 'constructor', job({ names: { pig: 'Pig' } }))).toBe('constructor');
});

test('questions the office had no room for are counted, and one of them isn\'t said to be over', async () => {
  const office = madeUp();
  office.office.leftQuestions = 12;
  await open(office, undefined);
  expect(screen.getByText(/^More questions waiting that are not shown here: 12/)).toBeOnTheScreen();
  await act(async () => { go.navigate('Question', { id: 'not-sent' }); jest.advanceTimersByTime(100); });
  expect(screen.getByText(phone.app.left.question)).toBeOnTheScreen();
});
