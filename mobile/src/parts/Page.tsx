/** What every page is made of: a list that stays where it is when the office changes, and the rows in it. */
import { memo, useContext, useMemo, type ReactElement } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OfficeContext, useOffice, type StillOffice } from '../office';
import { plainly } from './marks';
import { DIM, sizes, useColors } from './theme';
import { Tag, useTime, useWords, Words, type WordsKind } from './words';

/** One part of a page. The key stays with its job, agent or event, so that a change doesn't move what is being read. */
export interface Item { key: string }
const FRAME: Item = { key: 'frame' };
const keyOf = (item: Item): string => item.key;
/** What is on the screen stays there when something comes in above it. */
const STAY = { minIndexForVisible: 0 };

/** `render` has to be the same function each time, and draw a memoized component. */
export function Page<T extends Item>({ items, render }: { items: T[]; render: (item: T) => ReactElement | null }) {
  const c = useColors();
  const { bottom, left, right } = useSafeAreaInsets();
  const still = useContext(OfficeContext) as Partial<StillOffice> | null;
  const old = useOffice((v) => v.link !== 'connected');
  const data = useMemo<Item[]>(() => [FRAME, ...items], [items]);
  return (
    <View style={{ flex: 1, backgroundColor: c.paper }} onTouchStart={() => still?.hold?.()}
      onTouchEnd={(e) => { if (!e.nativeEvent.touches?.length) still?.letGo?.(); }} onTouchCancel={() => still?.letGo?.()}>
      <FlatList
        testID="page" data={data} keyExtractor={keyOf} extraData={old} maintainVisibleContentPosition={STAY}
        contentContainerStyle={{ paddingTop: sizes.gap, paddingBottom: sizes.page + bottom, paddingLeft: sizes.page + left, paddingRight: sizes.page + right }}
        renderItem={({ item }) => (item === FRAME ? <Frame /> : (
          <View testID="part" style={{ marginVertical: sizes.gap / 2, opacity: old ? DIM : 1 }}>{render(item as T)}</View>
        ))}
      />
    </View>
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

/** A line of a row. `who` is somebody's name: their face goes beside it. */
export interface Line { text: string; kind?: WordsKind | 'tag' | 'who'; character?: string }

export function Lines({ lines, copy }: { lines: Line[]; copy?: boolean }) {
  return lines.map(({ text, kind = 'body' }, i) => (kind === 'tag' ? <Tag key={i}>{text}</Tag>
    : <Words key={i} copy={copy} kind={kind === 'who' ? 'body' : kind}>{text}</Words>));
}

/** With `open` it can be pressed, and is read out as one thing. */
export function Row({ lines, open }: { lines: Line[]; open?: () => void }) {
  const c = useColors();
  const box = { minHeight: sizes.touch, justifyContent: 'center', gap: 2, padding: sizes.gap * 1.5, borderWidth: 1, borderColor: c.line, borderRadius: sizes.corner, backgroundColor: c.card } as const;
  if (!open) return <View style={box}><Lines lines={lines} copy /></View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={lines.map((l) => plainly(l.text)).join(', ')} onPress={open}
      style={({ pressed }) => [box, pressed && { borderColor: c.ink }]}>
      <Lines lines={lines} />
    </Pressable>
  );
}
