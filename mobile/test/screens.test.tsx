import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react-native';
import { useContext } from 'react';
import { TextInput } from 'react-native';
import type { PhoneSnapshot } from '../../src/shared/phone/protocol';
import { startI18n } from '../src/i18n';
import * as officeModule from '../src/office';
import { Row } from '../src/parts/Page';
import * as goneModule from '../src/screens/Gone';
import { OfficePages } from '../src/screens/OfficePages';
import type { Pages, Target } from '../src/screens/routes';
import { fixtures, officeOf, viewOf, type FakeOffice } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const all = fixtures();
beforeAll(startI18n);

let go: ReturnType<typeof useNavigationContainerRef<Pages>>;
function App({ office }: { office: FakeOffice }) {
  go = useNavigationContainerRef<Pages>();
  return <NavigationContainer ref={go}><OfficePages source={office} forget={null} /></NavigationContainer>;
}

const openPage = () => screen.getAllByTestId('page').at(-1)!;
/** The open page's list. It draws more rows as it learns how high they are, so it is told until all of them are there. */
async function list() {
  const layout = (y: number, height: number) => ({ nativeEvent: { layout: { x: 0, y, width: 400, height } } });
  for (let drawn = 0; ;) {
    const parts = [within(openPage()).getByTestId('frame'), ...within(openPage()).queryAllByTestId('part')];
    if (parts.length === drawn) return openPage();
    drawn = parts.length;
    await act(async () => {
      await fireEvent(openPage(), 'layout', layout(0, 100_000));
      for (const [i, part] of parts.entries()) await fireEvent(part.parent!, 'layout', layout(i * 50, 50));
      await fireEvent(openPage(), 'contentSizeChange', 400, drawn * 50);
      await new Promise((r) => setTimeout(r, 60));
    });
  }
}

async function open(snapshot: PhoneSnapshot | null, target?: Target, more = {}) {
  const office = officeOf(viewOf(snapshot, more));
  await render(<App office={office} />);
  if (target) await act(async () => go.navigate(target.page, { id: target.id }));
  return office;
}

type Tree = { children?: (Tree | string)[] | null; props?: Record<string, unknown> } | string;
/** Each Text's words, in order, without the line about the connection. */
function textsOf(node: Tree, out: string[] = []): string[] {
  if (typeof node === 'string') return [...out, node];
  for (const child of node.children ?? []) {
    if (typeof child === 'string') out.push(child);
    else textsOf(child, out);
  }
  return out;
}
const texts = async (): Promise<string[]> => within(await list()).getAllByTestId('part').flatMap((part) => textsOf(part as never));
const clean = (list: string[]): string[] => [...new Set(list.map((s) => s.replace(/^[\s·]+|\s+$/g, '')))].sort();

describe.each(['en', 'ja'] as const)('in %s', (lang) => {
  const { snapshot, web } = all[lang];
  const atComputer = { en: 'Answer this at your computer', ja: 'パソコンで答えてください' }[lang];
  const here = { en: 'Answer this on your computer', ja: 'パソコンで答えてください' }[lang];
  /** The same facts: what differs is the sentence about the computer, and a web address, which isn't a link here. */
  const expectSame = (app: string[], old: string[], opens: string[] = []) =>
    expect(clean(app.filter((s) => s !== here))).toEqual(clean(old.filter((s) => s.trim() !== atComputer && !opens.includes(s.trim()))));

  test('home says what the web page does, after "show more" too', async () => {
    await open(snapshot);
    expectSame(await texts(), web.home);
    const more = { en: 'Show 3 more', ja: /3/ }[lang];
    await act(async () => { await fireEvent.press(screen.getAllByRole('button', { name: more }).at(-1)!); });
    const shown = await texts();
    for (const { title } of snapshot.jobs) expect(shown).toContain(title);
  });

  test('every job, agent and question page says what the web page does', async () => {
    const web1 = { en: ['open the result', 'Open the approval'], ja: [] as string[] }[lang];
    if (lang === 'ja') web1.push(...['jobs.card.openPage', 'phone.approval.open'].map((k) => k.split('.').reduce((o: any, p) => o[p], require('../../src/locales/ja/app.json'))));
    for (const [page, name] of [['Job', 'job'], ['Agent', 'agent'], ['Question', 'question']] as const) {
      for (const [id, old] of Object.entries(web[name])) {
        await open(snapshot, { page, id });
        const opensHere = (await texts()).filter((s) => web1.includes(s));
        expectSame(await texts(), old, web1.filter((s) => !opensHere.includes(s)));
        await cleanup();
      }
    }
  }, 60_000);

  test('a question and an approval say what they are about, and where to answer', async () => {
    const need = snapshot.needs.find((n) => n.question)!;
    await open(snapshot, { page: 'Question', id: need.id });
    expect(await texts()).toEqual(expect.arrayContaining([snapshot.questions[0].q, snapshot.questions[0].card, here]));
    await cleanup();
    await open(snapshot, { page: 'Approval', id: snapshot.approvals[0].id });
    expect(await texts()).toEqual(expect.arrayContaining([snapshot.agents.find((a) => a.id === 'pig')!.name, 'Claude Code', here]));
  });
});

const { snapshot } = all.en;
const empty: PhoneSnapshot = { ...snapshot, office: { name: 'Dog Tech', lang: 'en' }, people: 0, needs: [], questions: [], approvals: [], jobs: [], controls: [] };
const everyPage: (Target | undefined)[] = [undefined,
  ...snapshot.jobs.map(({ id }) => ({ page: 'Job', id }) as const), ...snapshot.agents.map(({ id }) => ({ page: 'Agent', id }) as const),
  ...snapshot.needs.map(({ id }) => ({ page: 'Question', id }) as const), ...snapshot.approvals.map(({ id }) => ({ page: 'Approval', id }) as const)];

/** Presses all there is to press on the open page, and says how much that was. `depth`: how many pages are open. */
async function pressAll(depth: number): Promise<number> {
  const count = within(await list()).queryAllByRole('button').length;
  let pressed = 0;
  for (let i = 0; i < count; i++) {
    const button = within(openPage()).queryAllByRole('button')[i];
    if (!button) break;
    expect(button.props.accessibilityLabel).toBeTruthy();
    await act(async () => { await fireEvent.press(button); });
    pressed++;
    if (go.canGoBack() && go.getState().routes.length > depth) await act(async () => go.goBack());
  }
  return pressed;
}

describe('with an office that could be sent to from any page', () => {
  // The pages get a copy that can only be read. Here they get the way to send too, so that a page that used it would be seen.
  beforeEach(() => {
    const { heldStill } = jest.requireActual('../src/office');
    jest.spyOn(officeModule, 'heldStill').mockImplementation((source) => ({ ...heldStill(source), send: (source as FakeOffice).send, commands: (source as FakeOffice).commands }));
  });
  afterEach(() => jest.restoreAllMocks());

  test('pressing everything on every page sends nothing, and everything has a label', async () => {
    let pressed = 0;
    for (const target of everyPage) {
      const office = await open(snapshot, target, { can: ['command', 'approve'] });
      pressed += await pressAll(target ? 2 : 1);
      expect([target, office.sent]).toEqual([target, []]);
      expect(screen.queryAllByRole('link')).toHaveLength(0);
      expect(screen.queryAllByRole('switch')).toHaveLength(0);
      // An empty one too.
      expect(JSON.stringify(screen.toJSON())).not.toMatch(/"type":"[^"]*TextInput/);
      await cleanup();
    }
    expect(pressed).toBeGreaterThan(20);
  }, 120_000);

  test('a page that did send would be seen', async () => {
    function Sends() {
      const source = useContext(officeModule.OfficeContext) as unknown as FakeOffice;
      return <><Row lines={[{ text: 'One' }]} open={() => source.send('one')} /><Row lines={[{ text: 'Two' }]} open={() => source.commands.send('two')} /><TextInput /></>;
    }
    const real = goneModule.Gone;
    (goneModule as { Gone: unknown }).Gone = Sends;
    const office = await open(empty, { page: 'Agent', id: 'gone' });
    expect(await pressAll(2)).toBe(2);
    (goneModule as { Gone: unknown }).Gone = real;
    expect(office.sent).toEqual([['one'], ['two']]);
    expect(JSON.stringify(screen.toJSON())).toMatch(/"type":"[^"]*TextInput/);
  });
});

test('an empty office says that nobody is needed', async () => {
  await open(empty);
  expect(await texts()).toEqual(expect.arrayContaining(['yeah, nobody needs you right now. so… what are you doing Saturday?', '0 open jobs']));
});

test('a page whose job, agent, question or approval is gone says so, also when it goes while open', async () => {
  for (const page of ['Job', 'Agent', 'Question', 'Approval'] as const) {
    await open(empty, { page, id: 'gone' });
    expect(await texts()).toEqual(['This isn\'t here any more. It finished or was removed.']);
    await cleanup();
  }
  const office = await open(snapshot, { page: 'Job', id: 'left' });
  await act(async () => office.change({ snapshot: empty }));
  expect(await texts()).toEqual(['This isn\'t here any more. It finished or was removed.']);
  await act(async () => office.change({ snapshot: { ...empty, office: { ...empty.office, left: 2 } } }));
  expect((await texts())[0]).toMatch(/too large to show everything/);
});

test('without a connection it says when the last one was, and the page is dim', async () => {
  const office = await open(snapshot, undefined, { link: 'desktop-unavailable', lastContact: new Date(2026, 0, 2, 3, 4).getTime() });
  expect(screen.getByText(/may be out of date.*Last contact.*1\/2.*03:04/)).toBeOnTheScreen();
  expect(screen.getAllByTestId('part')[0]).toHaveStyle({ opacity: 0.8 });
  await act(async () => office.change({ link: 'connected' }));
  expect(screen.queryByText(/out of date/)).toBeNull();
  expect(screen.getAllByTestId('part')[0]).toHaveStyle({ opacity: 1 });
});

test('a change waits for the finger, and then the rows keep their keys', async () => {
  const office = await open(snapshot);
  const page = await list();
  expect(page.props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
  await act(async () => { await fireEvent(page, 'touchStart', { nativeEvent: { touches: [{}] } }); });
  const job = { ...snapshot.jobs[0], id: 'new', title: 'Came in just now', state: 'open' as const, openedAt: '2030-01-01T00:00:00.000Z' };
  await act(async () => office.change({ snapshot: { ...snapshot, jobs: [job, ...snapshot.jobs] } }));
  expect(screen.queryByText('Came in just now')).toBeNull();
  await act(async () => { await fireEvent(page, 'touchEnd', { nativeEvent: { touches: [] } }); });
  await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
  expect(await texts()).toContain('Came in just now');
});

test('text that turns itself around is marked, and no address in it is a link', async () => {
  const jobs = snapshot.jobs.map((j) => (j.id === 'linked' ? { ...j, title: 'photo\u202Egpj.exe', result: 'See https://example.com/a' } : j));
  await open({ ...snapshot, jobs }, { page: 'Job', id: 'linked' });
  const shown = await texts();
  expect(shown).toEqual(expect.arrayContaining(['U+202E', 'See https://example.com/a', 'https://example.com/made-up']));
  expect(JSON.stringify(screen.toJSON())).not.toContain('\u202E');
  expect(screen.queryAllByRole('link')).toHaveLength(0);
});

/** What has to be as it is for the office to hold together. All other text may come from an agent or a file. */
const FIXED = ['kind', 'state', 'stage', 'why', 'lang', 'at', 'openedAt', 'closedAt', 'answeredAt', 'features'];
const TURNS = '\u202E';
const turned = (value: unknown): any => (typeof value === 'string' ? `${value}${TURNS}` : Array.isArray(value) ? value.map(turned)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, FIXED.includes(k) ? v : k === 'names' ? Object.fromEntries(Object.entries(v as object).map(([id, name]) => [turned(id), turned(name)])) : turned(v)])) : value);

test('with a character that turns text around in every field, no page lets one through', async () => {
  const filled = turned({
    ...snapshot,
    agents: snapshot.agents.map((a) => ({ ...a, title: 'Title', work: 'Work' })),
    controls: snapshot.agents.map(({ id }) => ({ agent: id, paused: true, stopping: true, steers: 2 })),
    approvals: snapshot.approvals.map((a, i) => ({ ...a, tool: 'Tool', same: 2, ...(i ? {} : { helper: 'Helper' }) })),
    questions: snapshot.questions.map((q) => ({ ...q, options: [{ label: 'Label', detail: 'Detail' }], recommended: 0, earlier: [{ q: 'Before', a: 'Answer' }] })),
    jobs: snapshot.jobs.map((j) => ({ ...j, joined: 'Other', result: j.result ?? 'Result', link: j.link ?? 'Link' }))
  }) as PhoneSnapshot;
  const check = (where: unknown): void => {
    // A list's `data` holds the keys of its rows, which nobody sees or hears.
    const all = JSON.stringify(screen.toJSON(), (key, value) => (key === 'data' ? undefined : value));
    const at = all.indexOf(TURNS);
    expect([where, at < 0 ? '' : all.slice(Math.max(0, at - 80), at)]).toEqual([where, '']);
    expect(all).toContain('U+202E');
  };
  for (const target of everyPage) {
    await open(filled, target && { ...target, id: turned(target.id) }, { name: turned('Phone') });
    await list();
    check(target);
    if (!target) {
      await act(async () => { await fireEvent.press(screen.getByRole('button', { name: 'Show 3 more' })); });
      await list();
      check('home with more');
      await act(async () => go.navigate('Settings'));
      check('settings');
    }
    await cleanup();
  }
}, 120_000);

test('700 KB of jobs: a screenful is drawn, and a change to one job draws the rest no further', async () => {
  const [first] = snapshot.jobs;
  const jobs = Array.from({ length: 1400 }, (_, i) => ({ ...first, id: `many-${i}`, title: `Job ${i} ${'x'.repeat(280)}`, state: 'open' as const, openedAt: new Date(1e12 - i).toISOString() }));
  const big = { ...empty, jobs };
  expect(JSON.stringify(big).length).toBeGreaterThan(700_000);
  const office = await open(big);
  expect(screen.getAllByTestId('part').length).toBeLessThan(30);
  await act(async () => office.change({ snapshot: { ...big, jobs: jobs.map((j, i) => (i === 1 ? { ...j, title: 'Changed' } : j)) } }));
  expect(screen.getByText('Changed')).toBeOnTheScreen();
  expect(screen.getAllByTestId('part').length).toBeLessThan(30);
});
