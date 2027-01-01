/** What every page is made of: a list that stays where it is when the office changes, and the rows in it. */
import { createContext, memo, useCallback, useContext, useMemo, useRef, type ReactElement } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MadeUp, OfficeContext, useOffice, type StillOffice } from '../office';
import { Face } from './Face';
import { plainly } from './marks';
import { DIM, sizes, useColors } from './theme';
import { Said, Tag, useTime, useWords, Words, type WordsKind } from './words';

/** One part of a page. The key stays with its job, agent or event, so that a change doesn't move what is being read. */
export interface Item { key: string }
const FRAME: Item = { key: 'frame' };
const keyOf = (item: Item): string => item.key;
/** What is on the screen stays there when something comes in above it. */
const STAY = { minIndexForVisible: 0 };

/** Scrolls the part with this key into view: to the top, or as far as the page goes. Call it once the part is laid out. */
export const ShowPart = createContext<(key: string) => void>(() => {});

/** `render` has to be the same function each time, and draw a memoized component. */
export function Page<T extends Item>({ items, render, fixed = false }: {
  items: T[]; render: (item: T) => ReactElement | null;
  /** It is about the app and not the office: it is never old, and doesn't say how the connection is. */
  fixed?: boolean;
}) {
  const c = useColors();
  const { bottom, left, right } = useSafeAreaInsets();
  const still = useContext(OfficeContext) as Partial<StillOffice> | null;
  const old = useOffice((v) => !fixed && v.link !== 'connected');
  const bare = useContext(MadeUp) || fixed;
  const data = useMemo<Item[]>(() => (bare ? items : [FRAME, ...items]), [items, bare]);
  const list = useRef<FlatList<Item>>(null);
  const show = useCallback((key: string) => {
    const index = data.findIndex((item) => item.key === key);
    if (index >= 0) list.current?.scrollToIndex({ index, viewPosition: 0, animated: true });
  }, [data]);
  return (
    <ShowPart.Provider value={show}><View style={{ flex: 1, backgroundColor: c.paper }} onTouchStart={() => still?.hold?.()}
      onTouchEnd={(e) => { if (!e.nativeEvent.touches?.length) still?.letGo?.(); }} onTouchCancel={() => still?.letGo?.()}>
      <FlatList
        ref={list} testID="page" data={data} keyExtractor={keyOf} extraData={old} maintainVisibleContentPosition={STAY}
        contentContainerStyle={{ paddingTop: sizes.gap, paddingBottom: sizes.page + bottom, paddingLeft: sizes.page + left, paddingRight: sizes.page + right }}
        renderItem={({ item }) => (item === FRAME ? <Frame /> : (
          <View testID="part" style={{ marginVertical: sizes.gap / 2, gap: sizes.gap, opacity: old ? DIM : 1 }}>{render(item as T)}</View>
        ))}
      />
    </View></ShowPart.Provider>
  );
}

/** How the connection is, and whether what is shown may be old. At the top of each page. */
const Frame = memo(function Frame() {
  const t = useWords();
  const time = useTime();
  const { link, closed, update, lastContact, storage, shown } = useOffice((v) => ({
    link: v.link, closed: v.closed, update: v.update, storage: v.storage, shown: !!v.snapshot,
    // While connected it changes with every beat, and nothing shows it.
    lastContact: v.link === 'connected' ? null : v.lastContact
  }));
  const last = lastContact === null ? '' : time(lastContact);
  const status = link === 'closed' && closed ? t(`phone.link.${closed.why}`, { time: time(closed.at) })
    // The notice says what to do. That the computer may be asleep would only confuse.
    : link === 'desktop-unavailable' && update ? t('phone.link.offline')
      : link === 'offline' && last ? t('phone.link.lastContact', { time: last })
        : t(`phone.link.${link}`);
  return (
    <View testID="frame" accessibilityLiveRegion="polite" style={{ gap: sizes.gap / 2 }}>
      <Words kind={link === 'connected' ? 'good' : 'quiet'}>{link === 'connected' ? `● ${status}` : status}</Words>
      {storage === 'refused' && <Notice><Words>{t('phone.app.notSaved')}</Words></Notice>}
      {update && <Notice><Words>{t(update === 'app' ? 'phone.app.oldApp' : 'phone.link.outdated')}</Words></Notice>}
      {shown && link !== 'connected' && (
        <Words kind="quiet">{t('phone.old') + (last && link !== 'offline' ? ` (${t('phone.link.lastContact', { time: last })})` : '')}</Words>
      )}
    </View>
  );
});

export function Notice({ children }: { children: React.ReactNode }) {
  const c = useColors();
  return <View style={{ borderWidth: sizes.edge, borderColor: c.ink, borderRadius: sizes.corner, backgroundColor: c.card, padding: sizes.gap * 1.5, gap: sizes.gap / 2 }}>{children}</View>;
}

/** A line of a row. `who` is somebody's name: their face goes beside it. `said`: an agent wrote it. */
export interface Line { text: string; kind?: WordsKind | 'tag' | 'who'; character?: string; said?: boolean }

export function Lines({ lines, copy }: { lines: Line[]; copy?: boolean }) {
  return lines.map(({ text, kind = 'body', character, said }, i) => (kind === 'tag' ? <Tag key={i}>{text}</Tag>
    : kind === 'who' ? <Who key={i} character={character} copy={copy}>{text}</Who>
      : said ? <Said key={i} copy={copy} kind={kind}>{text}</Said> : <Words key={i} copy={copy} kind={kind}>{text}</Words>));
}

/** Somebody's words or name, with their face. */
export function Who({ children, character, kind, copy }: { children: string; character: string | undefined; kind?: WordsKind; copy?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: sizes.gap }}>
      <Face character={character} />
      <View style={{ flexShrink: 1 }}><Words kind={kind} copy={copy}>{children}</Words></View>
    </View>
  );
}

/** With `open` it can be pressed, and is read out as one thing. */
export function Row({ lines, open }: { lines: Line[]; open?: () => void }) {
  const c = useColors();
  const t = useWords();
  const box = { minHeight: sizes.touch, justifyContent: 'center', gap: 2, padding: sizes.gap * 1.5, borderWidth: 1, borderColor: c.line, borderRadius: sizes.corner, backgroundColor: c.card } as const;
  if (!open) return <View style={box}><Lines lines={lines} copy /></View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={lines.map(({ text, said }) => (said ? t('phone.app.said', { text: plainly(text) }) : plainly(text))).join(', ')} onPress={open}
      style={({ pressed }) => [box, pressed && { borderColor: c.ink }]}>
      <Lines lines={lines} />
    </Pressable>
  );
}
