// The made-up office: in and out again, with and without a computer, and nothing of the phone's is touched.
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, BackHandler } from 'react-native';
import App from '../App';
import { openDemo } from '../src/demo/office';
import { speak, startI18n } from '../src/i18n';
import { liveOf } from './fakes/live';
import { phone } from './fakes/phone';
import { madeUp, viewOf } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-camera', () => ({ Camera: { requestCameraPermissionsAsync: () => { throw new Error('the camera'); } }, CameraView: () => null }));
jest.mock('expo-secure-store', () => jest.requireActual('./fakes/phone').secureStore);
jest.mock('expo-file-system', () => jest.requireActual('./fakes/phone').fileSystem);
jest.mock('../src/hardwareKeys', () => new Proxy({ __esModule: true }, { get: (o, k) => { if (k in o || typeof k === 'symbol') return Reflect.get(o, k); throw new Error('the keys'); } }));

const texts = (code: string) => require(`../../src/locales/${code}/app.json`).phone;
const unpaired = () => liveOf(viewOf(null, { device: null, link: 'idle', name: '' }));
const press = async (name: string | RegExp) => { await fireEvent.press(screen.getAllByRole('button', { name }).at(-1)!); await act(async () => { jest.advanceTimersByTime(50); }); };
const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
let touched: string[];

beforeEach(() => {
  jest.useFakeTimers({ now: Date.parse('2027-06-01T12:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  startI18n();
  touched = [];
  const never = (name: string) => function never(): never { touched.push(name); throw new Error(name); };
  Object.assign(globalThis, { fetch: never('fetch'), WebSocket: never('WebSocket') });
  phone.entries.set('os-pairings', 'the saved pairing');
  phone.files.set('pairings', new Uint8Array([1, 2, 3]));
  phone.did.length = 0;
});
afterEach(() => { jest.useRealTimers(); Object.assign(globalThis, real); });

/** With the titles in the system's bar. */
const shown = () => JSON.stringify(screen.toJSON());
const saved = () => JSON.stringify([[...phone.entries], [...phone.files].map(([k, v]) => [k, [...v]]), phone.did]);

type Nav = { navigate(page: string, params?: object): void };
jest.mock('@react-navigation/native', () => {
  const real = jest.requireActual('@react-navigation/native');
  const { createElement, useRef } = jest.requireActual('react');
  return { ...real, NavigationContainer: (props: object) => { const at = useRef(null); mockAt = at; return createElement(real.NavigationContainer, { ...props, ref: at }); } };
});
let mockAt: { current: Nav | null } = { current: null };
const go = () => mockAt.current!;

describe.each(['en', 'ja'])('in %s', (code) => {
  const { app, need } = texts(code);
  const { demo } = app;

  test.each(['without a computer', 'with one'])('into the demo and out again, %s', async (how) => {
    await speak(code);
    const office = how === 'with one' ? liveOf(viewOf(madeUp({ office: { name: 'The real office', lang: code } }))) : unpaired();
    const before = saved();
    await render(<App office={office} tag="p" />);
    if (how === 'with one') await press(texts(code).settings.title);
    await press(demo.open);

    // Every page says what it is.
    const says = () => expect(within(screen.getByTestId('demo')).getByText(demo.about)).toBeOnTheScreen();
    expect(shown()).not.toContain('The real office');
    says();
    await press(new RegExp(`^${need.question}`));
    expect(screen.getByText(app.answer)).toBeOnTheScreen();
    says();
    for (const [page, id] of [['Approval', 'approval-1'], ['Agent', 'pig'], ['Job', 'job-5'], ['Settings'], ['Licenses']] as const) {
      await act(async () => { go().navigate(page, { id }); jest.advanceTimersByTime(25_000); });
      says();
      expect(shown()).not.toContain(texts(code).link.connected);
    }
    await press(demo.leave);
    expect(screen.queryByTestId('demo')).toBeNull();
    expect(shown()).toContain(how === 'with one' ? 'The real office' : app.pairing.about);
    expect(office.calls).toEqual([]);
    expect(touched).toEqual([]);
    expect(saved()).toBe(before);
  });
});

test('in its settings nothing can be forgotten, scanned or opened again', async () => {
  await render(<App office={unpaired()} tag="p" />);
  const t = texts('en').app;
  const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
  await press(t.demo.open);
  expect(said).toHaveBeenCalledWith(t.demo.about);
  said.mockRestore();
  await press(texts('en').settings.title);
  expect(screen.queryByText(t.settings.office)).toBeNull();
  expect(screen.getByText(t.settings.licenses)).toBeOnTheScreen();
  for (const name of [t.settings.forget, t.pairing.another, t.demo.open]) expect(screen.queryByRole('button', { name })).toBeNull();
  expect(screen.queryByText(t.settings.languageFollows)).toBeNull();
});

test('back on Android goes back a page first, and then leaves the demo', async () => {
  const handlers: Parameters<typeof BackHandler.addEventListener>[1][] = [];
  const spy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, cb) => {
    handlers.push(cb);
    return { remove: () => { handlers.splice(handlers.indexOf(cb), 1); } };
  });
  const back = () => act(async () => { [...handlers].reverse().some((cb) => cb({} as never)); jest.advanceTimersByTime(50); });
  await render(<App office={unpaired()} tag="p" />);
  await press(texts('en').app.demo.open);
  // The newest is asked first: the pages before the way out of the demo.
  await press(/^Question/);
  await back();
  expect(screen.getByTestId('demo')).toBeOnTheScreen();
  await back();
  expect(screen.queryByTestId('demo')).toBeNull();
  spy.mockRestore();
});

test('things happen in it, at times of today, until it is closed', () => {
  const demo = openDemo('en');
  const states = () => demo.view().snapshot!.jobs.filter((j) => j.state === 'delivered').length;
  const first = states();
  expect(demo.view().snapshot!.jobs.at(-1)!.openedAt.slice(0, 10)).toBe('2027-06-01');
  let told = 0;
  const stop = demo.subscribe(() => { told += 1; });
  jest.advanceTimersByTime(60_000);
  expect([told, states()]).toEqual([2, first + 2]);
  const closedAt = Math.max(...demo.view().snapshot!.jobs.flatMap((j) => (j.closedAt ? [Date.parse(j.closedAt)] : [])));
  expect(closedAt).toBe(Date.parse('2027-06-01T12:00:50Z'));
  demo.close();
  jest.advanceTimersByTime(600_000);
  expect(told).toBe(2);
  stop();
  // It begins again the next time.
  const again = openDemo('ja');
  expect(again.view().snapshot!.office.lang).toBe('ja');
  again.close();
});
