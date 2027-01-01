import fs from 'node:fs';
import path from 'node:path';
import { NavigationContainer } from '@react-navigation/native';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { PhoneSnapshot } from '../../src/shared/phone/protocol';
import type { PhoneView } from '../../src/shared/phoneClient/connection';
import { speak, startI18n } from '../src/i18n';
import { OfficePages } from '../src/screens/OfficePages';
import { FlatList } from 'react-native';
import { officeOf, viewOf, type FakeOffice } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-application', () => ({ __esModule: true, nativeApplicationVersion: '1.2.3', nativeBuildVersion: '45' }));

const licenses = require('../src/generated/licenses.json') as { notices: string[]; own: { name: string }[]; packages: { name: string; version: string; notices: number[] }[] };
const texts = (lang: string) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../src/locales', lang, 'app.json'), 'utf8')).phone;
const snapshotIn = (lang: string): PhoneSnapshot => ({
  office: { name: 'Dog Tech', lang }, people: 0, needs: [], questions: [], approvals: [], jobs: [], controls: [], features: {},
  agents: [{ id: 'bear', name: 'Made-up Bear', character: 'bear', title: '', engine: 'claude', state: 'idle', bear: true, start: null }]
} as unknown as PhoneSnapshot);

beforeAll(startI18n);
beforeEach(() => speak('en'));

const shown = (pattern: string | RegExp) => within(screen.getAllByTestId('page').at(-1)!).getByText(pattern);
const press = (name: string | RegExp) => act(async () => { await fireEvent.press(screen.getByRole('button', { name })); });

async function settings({ forget = async () => {}, lang = 'en', ...more }: { forget?: (() => Promise<void>) | null; lang?: string } & Partial<PhoneView> = {}): Promise<FakeOffice> {
  const office = officeOf(viewOf(snapshotIn(lang), { mode: 'limited', name: 'My phone', ...more }));
  await render(<NavigationContainer><OfficePages source={office} forget={forget} /></NavigationContainer>);
  await act(async () => {});
  await press(texts(lang).settings.title);
  return office;
}

test.each(['en', 'ja'])('in %s, a button on home opens the settings, with the names, the language and the version', async (lang) => {
  const t = texts(lang).app.settings;
  await settings({ lang });
  for (const text of ['Dog Tech', 'My phone', t.languageFollows, '1.2.3 (45)', t.licenses, t.forget]) expect(shown(text)).toBeOnTheScreen();
});

test.each(['full', 'limited', 'view-only'] as const)('what a phone in mode %s can do, and that the app only shows the office', async (mode) => {
  for (const lang of ['en', 'ja']) {
    await settings({ lang, mode });
    const t = texts(lang).app.mode;
    for (const one of ['full', 'limited', 'view-only']) expect(screen.queryAllByText(t[one])).toHaveLength(one === mode ? 1 : 0);
    expect(shown(t.now)).toBeOnTheScreen();
    await cleanup();
  }
});

test.each([['en', /fingerprint.* or .*hardware/], ['ja', /指紋.*か、.*部品/]] as const)('in %s, why a phone can\'t answer approvals names both reasons: nothing set up, or a key only in software', (lang, both) => {
  expect(texts(lang).app.mode.limited).toMatch(both);
});

test('the settings are not old without a connection, and stay when no office is known', async () => {
  await settings({ snapshot: null, link: 'offline' });
  expect(shown('Not known yet')).toBeOnTheScreen();
  for (const part of within(screen.getAllByTestId('page').at(-1)!).getAllByTestId('part')) expect(part).toHaveStyle({ opacity: 1 });
  await press('Forget this computer');
  expect(shown('Forget this computer?')).toBeOnTheScreen();
});

test('forgetting asks in the page, names the computer, says what goes, and can be left', async () => {
  const forget = jest.fn(async () => {});
  await settings({ forget });
  await press('Forget this computer');
  expect(forget).not.toHaveBeenCalled();
  expect(shown('Forget the computer with the office “Dog Tech”?')).toBeOnTheScreen();
  expect(shown(/deletes the connection, the keys, and everything/)).toBeOnTheScreen();
  expect(shown(/still lists this phone, as “My phone”/)).toBeOnTheScreen();
  await press('cancel');
  expect(screen.queryByText(/“Dog Tech”/)).toBeNull();
  expect(forget).not.toHaveBeenCalled();
  await press('Forget this computer');
  await press('Forget');
  expect(forget).toHaveBeenCalledTimes(1);
});

test('a double press forgets once', async () => {
  let done = () => {};
  const forget = jest.fn(() => new Promise<void>((resolve) => { done = resolve; }));
  await settings({ forget });
  await press('Forget this computer');
  const button = screen.getByRole('button', { name: 'Forget' });
  const { onClick } = button.props;
  await act(async () => { await Promise.all([fireEvent.press(button), fireEvent.press(button)]); onClick?.({}); });
  expect(forget).toHaveBeenCalledTimes(1);
  expect(shown('Deleting…')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Forget' })).toBeNull();
  await act(async () => done());
});

const failed = /It's still paired with it/;
test('it says when something is still on the phone, and can be tried again', async () => {
  let office!: FakeOffice;
  // As PhoneConnection does: it doesn't reject.
  const forget = jest.fn(async () => office.change({ storage: 'kept' }));
  office = await settings({ forget });
  expect(screen.queryByText(failed)).toBeNull();
  for (const times of [1, 2]) {
    await press('Forget this computer');
    await press('Forget');
    expect(forget).toHaveBeenCalledTimes(times);
    expect(shown(failed)).toBeOnTheScreen();
  }
});

test.each(['en', 'ja'])('in %s, a failed forget says that the phone is still paired, and promises nothing about the next start', (lang) => {
  const said = texts(lang).app.settings.forgetFailed;
  expect(said).toMatch(lang === 'en' ? /still paired.*[Tt]ry again/ : /ペアリングされたまま.*もう一度/);
  expect(said).not.toMatch(/next time|starts|次に/);
});

test('a rejected forget says the same', async () => {
  await settings({ forget: async () => { throw new Error('no'); } });
  await press('Forget this computer');
  await press('Forget');
  expect(shown(failed)).toBeOnTheScreen();
});

test('without anything to forget, as in a made-up office, there is no such button', async () => {
  await settings({ forget: null });
  expect(screen.queryByText('Forget this computer')).toBeNull();
});

test('the licenses open at full length with a screenful drawn, and each shows its whole notice', async () => {
  await settings();
  const from = performance.now();
  await press('Licenses');
  expect(performance.now() - from).toBeLessThan(2000);
  const page = screen.getAllByTestId('page').at(-1)!;
  expect(page.props.data).toHaveLength(licenses.own.length + licenses.packages.length);
  expect(within(page).getAllByTestId('part').length).toBeLessThan(30);
  expect(shown('Office Species')).toBeOnTheScreen();
  expect(shown(licenses.own[1].name)).toBeOnTheScreen();

  const { name, version, notices } = licenses.packages[1];
  await press(new RegExp(`^${name}`));
  expect(shown(new RegExp(`^${name} ${version}`))).toBeOnTheScreen();
  const open = screen.getAllByTestId('page').at(-1)!;
  const said = (open.props.data as { text?: string }[]).flatMap((d) => d.text ?? []).join('\n\n');
  const words = (s: string) => s.split(/\s+/).filter(Boolean);
  expect(words(said)).toEqual(words(notices.map((n) => licenses.notices[n]).join('\n\n')));
});

test('the question before forgetting is brought into view when it opens, its first words at the top if it is too long', async () => {
  const scrolled = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
  await settings();
  await press('Forget this computer');
  const question = screen.getByTestId('forget question');
  expect(scrolled).not.toHaveBeenCalled();
  // Only now is its height known.
  await act(async () => { await fireEvent(question, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 500 } } }); });
  expect(scrolled.mock.calls).toEqual([[{ index: 1, viewPosition: 0, animated: true }]]);
  scrolled.mockRestore();
});
