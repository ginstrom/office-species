import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { File, Paths } from 'expo-file-system';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { codegenNativeCommands, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';
import type { PhoneSnapshot } from '../../../src/shared/phone/protocol';
import type { PhoneView } from '../../../src/shared/phoneClient/connection';
import type { OfficeSource } from '../../src/office';
import { OfficePages } from '../../src/screens/OfficePages';
import type { Pages } from '../../src/screens/routes';

/**
 * The office's pages with made-up offices, for native-14's simulator and emulator runs. The app never imports it, and
 * office.json beside it isn't in git. How to run it is in docs/implementation-plans/native-phone/14-office-screens.md.
 *
 * It does what the file `n14-do` in the cache folder says, one command a line, and deletes the file. The answers go to
 * the console and to `n14-log` beside it, since a release build on iOS has no console.
 */
const offices = require('./office.json') as Record<'en' | 'ja', PhoneSnapshot>;
type Lang = keyof typeof offices;
type Kind = 'fixture' | 'big' | 'empty';

function officeOf(kind: Kind, lang: Lang): PhoneSnapshot {
  const fixture = offices[lang];
  if (kind === 'fixture') return fixture;
  const empty = { ...fixture, people: 0, needs: [], questions: [], jobs: [], approvals: [], office: { ...fixture.office, left: undefined } };
  if (kind === 'empty') return empty;
  const filler = { en: 'Compare the two offers and write down which one costs less over three years. ', ja: '二つの見積もりを比べて、三年間でどちらが安いかをまとめる。' }[lang];
  return { ...empty, jobs: Array.from({ length: 780 }, (_, i) => ({
    ...fixture.jobs[0], id: `many-${i}`, title: `${i} ${filler.repeat(9).slice(0, lang === 'en' ? 280 : 120)}`, state: 'open' as const, stopped: undefined, openedAt: new Date(1e12 - i).toISOString()
  })) };
}

const viewOf = (snapshot: PhoneSnapshot | null, more: Partial<PhoneView> = {}): PhoneView => ({
  ready: true, device: 'd1', name: 'Phone', mode: 'view-only', storage: 'ok', link: 'connected', update: null, closed: null, lastContact: Date.now(),
  snapshot, can: [], lang: snapshot?.office.lang ?? null, offset: 0, pairing: null, alerts: null, opened: null, ...more
});

interface Made extends OfficeSource { change(more: Partial<PhoneView>): void }
function make(): Made {
  let view = viewOf(null);
  const listeners = new Set<() => void>();
  return {
    view: () => view,
    subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    change(more) { view = { ...view, ...more }; for (const cb of [...listeners]) cb(); }
  };
}

const log = new File(Paths.cache, 'n14-log');
let said = '';
function say(what: string, v: unknown): void {
  const line = `N14 ${what} ${JSON.stringify(v)}`;
  console.log(line);
  said += `${line}\n`;
  // All of it each time: reading it back and adding lost lines.
  try { log.write(said); } catch { /* A full disk: it is in the console. */ }
}

const ms = (n: number): number => Math.round(n * 10) / 10;
const frames = (then: () => void): void => { requestAnimationFrame(() => requestAnimationFrame(then)); };
/** From the text of a snapshot to the frame after the pages have drawn it. */
let arrived: { at: number; parsed: number; bytes: number; kind: Kind } | null = null;

/** Reads the same source as the pages, so it is drawn in the same commit. */
function FirstPaint({ source }: { source: OfficeSource }) {
  const snapshot = useSyncExternalStore(source.subscribe, () => source.view().snapshot);
  useLayoutEffect(() => {
    const was = arrived;
    if (!snapshot || !was) return;
    arrived = null;
    const drawn = performance.now();
    frames(() => say('paint', { kind: was.kind, chars: was.bytes, parse: ms(was.parsed - was.at), draw: ms(drawn - was.parsed), total: ms(performance.now() - was.at) }));
  }, [snapshot]);
  return null;
}

interface Scrolls { scrollTo(ref: unknown, x: number, y: number, animated: boolean): void }
const { scrollTo } = codegenNativeCommands<Scrolls & object>({ supportedCommands: ['scrollTo'] }) as Scrolls;
interface Node { children: ArrayLike<Node>; textContent: string; scrollTop: number; scrollHeight: number; clientHeight: number; getBoundingClientRect(): { y: number; height: number } }
type Props = Record<string, unknown>;
/** What React gave this native view. Only for these runs: it is React Native's own. */
const propsOf = (node: Node): Props => (node as unknown as { __internalInstanceHandle?: { memoizedProps?: Props } }).__internalInstanceHandle?.memoizedProps ?? {};
function find(node: Node, is: (props: Props) => boolean, out: Node[] = []): Node[] {
  if (is(propsOf(node))) out.push(node);
  for (const child of Array.from(node.children)) find(child, is, out);
  return out;
}

export default function App() {
  const [{ source, round }, setOffice] = useState(() => ({ source: make(), round: 0 }));
  const go = useNavigationContainerRef<Pages>();
  const root = useRef<ComponentRef<typeof View>>(null);
  const now = useRef({ source, lang: 'en' as Lang, kind: 'fixture' as Kind });
  now.current.source = source;

  useEffect(() => {
    const told = new File(Paths.cache, 'n14-do');
    let updates: ReturnType<typeof setInterval> | undefined;
    let count = 0;
    let worst = 0;
    let watching = false;
    const lists = () => find(root.current as unknown as Node, (p) => p.testID === 'page');
    const change = (): void => {
      const at = now.current.source;
      const { snapshot } = at.view();
      if (!snapshot) return;
      count += 1;
      // A change to a job far up, and every other time a new one above all the others.
      const jobs = snapshot.jobs.map((j, i) => (i === 3 ? { ...j, title: `Update ${count}` } : j));
      if (count % 2) jobs.unshift({ ...jobs[0], id: `new-${count}`, title: `New ${count}`, openedAt: new Date(2e12 + count).toISOString() });
      at.change({ snapshot: { ...snapshot, jobs }, lastContact: Date.now() });
    };
    const commands: Record<string, (...a: string[]) => void> = {
      // office <fixture|big|empty> <en|ja>: new pages, connected and without a snapshot, and then the snapshot.
      office(kind, lang) {
        clearInterval(updates);
        const text = JSON.stringify(officeOf(kind as Kind, lang as Lang));
        now.current = { ...now.current, lang: lang as Lang, kind: kind as Kind };
        setOffice((was) => ({ source: make(), round: was.round + 1 }));
        setTimeout(() => {
          const at = performance.now();
          const snapshot = JSON.parse(text) as PhoneSnapshot;
          arrived = { at, parsed: performance.now(), bytes: text.length, kind: kind as Kind };
          now.current.source.change(viewOf(snapshot));
        }, 1500);
      },
      // page <name> [id]. Without an ID it is the first of its kind.
      page(name, id) {
        const s = now.current.source.view().snapshot!;
        const first = { Job: s.jobs.find((j) => j.state === 'open' && j.pieces?.length)?.id ?? s.jobs[0]?.id, Agent: s.agents[0]?.id, Question: s.needs.find((n) => n.question)?.id, Approval: s.approvals[0]?.id }[name];
        go.reset({ index: name === 'Home' ? 0 : 1, routes: [{ name: 'Home' }, ...(name === 'Home' ? [] : [{ name, params: { id: id ?? first } }])] } as never);
      },
      link(link) { now.current.source.change({ link: link as PhoneView['link'], lastContact: Date.now() - 3_600_000 }); },
      // press <words>: the last control whose label starts with them, as a screen reader presses it.
      press(...words) {
        const on = find(root.current as unknown as Node, (p) => p.accessibilityRole === 'button' || p.role === 'button' || typeof p.onClick === 'function')
          .filter((n) => String(propsOf(n).accessibilityLabel ?? '').startsWith(words.join(' '))).at(-1);
        (propsOf(on!).onClick as (e: object) => void)({ preventDefault() {}, stopPropagation() {} });
      },
      scroll(y, animated) { scrollTo(lists().at(-1), 0, Number(y), animated === 'slowly'); },
      where() {
        const list = lists().at(-1)!;
        const top = list.getBoundingClientRect().y;
        const part = find(list, (p) => p.testID === 'part').find((n) => n.getBoundingClientRect().y >= top);
        say('where', { scrolled: ms(list.scrollTop), of: ms(list.scrollHeight), high: ms(list.clientHeight), first: part?.textContent.slice(0, 24), at: part && ms(part.getBoundingClientRect().y - top) });
      },
      updates(every) { clearInterval(updates); if (every !== 'off') updates = setInterval(change, Number(every)); say('updates', count); },
      // frames on, and frames off for the longest time JavaScript was busy since.
      frames(on) {
        if (on === 'off') { watching = false; return; }
        watching = true;
        worst = 0;
        let last = performance.now();
        const next = (): void => {
          const at = performance.now();
          worst = Math.max(worst, at - last);
          last = at;
          if (watching) requestAnimationFrame(next); else say('longest', ms(worst));
        };
        requestAnimationFrame(next);
      }
    };
    say('start', initialWindowMetrics?.insets ?? null);
    commands.office('fixture', 'en');
    const timer = setInterval(() => {
      if (!told.exists) return;
      const lines = told.textSync().split('\n').filter(Boolean);
      told.delete();
      for (const line of lines) {
        const [name, ...rest] = line.split(' ');
        try { commands[name](...rest); say('did', line); } catch (e) { say('failed', `${line}: ${(e as Error).message}`); }
      }
    }, 200);
    return () => { clearInterval(timer); clearInterval(updates); };
  }, [go]);

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <View ref={root} style={{ flex: 1 }} collapsable={false}>
        <NavigationContainer key={round} ref={go}>
          <OfficePages source={source} forget={async () => source.change({ device: null, snapshot: null })} />
        </NavigationContainer>
        <FirstPaint key={`paint ${round}`} source={source} />
      </View>
    </SafeAreaProvider>
  );
}
