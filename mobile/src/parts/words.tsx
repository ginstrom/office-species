/** Text on the pages. All of it goes through `Words`, which never makes a link and marks what is hidden. */
import { useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Platform, Text, View, type TextStyle } from 'react-native';
import { timeText } from '../../../src/shared/phoneClient/text';
import { useOffice } from '../office';
import { inPieces, plainly } from './marks';
import { sizes, useColors, type Palette } from './theme';

/** The office's language, with the bear's name from the office: many sentences name whoever runs it. */
export function useWords(): (key: string, more?: Record<string, unknown>) => string {
  const { t } = useTranslation();
  const bear = useOffice((v) => v.snapshot?.agents.find((a) => a.bear)?.name);
  return useCallback((key, more) => t(key, { ...(bear ? { godName: bear } : {}), ...more }), [t, bear]);
}

const today = (): string => new Date().toDateString();
/** At midnight, and when the app comes back: nothing ran while it was behind. */
function onNewDay(cb: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const wait = (): void => {
    const now = new Date();
    timer = setTimeout(() => { cb(); wait(); }, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 1000);
  };
  wait();
  const back = AppState.addEventListener('change', cb);
  return () => { clearTimeout(timer); back.remove(); };
}

/** A time says its date once it isn't today's, so whoever shows one is drawn again on a new day. */
export function useTime(): (at: number | string) => string {
  const { i18n } = useTranslation();
  useSyncExternalStore(onNewDay, today);
  return (at) => timeText(at, i18n.language);
}

export type WordsKind = 'title' | 'heading' | 'strong' | 'body' | 'quiet' | 'good' | 'path';

const text = (size: number, color: string, more: TextStyle = {}): TextStyle => ({ fontSize: size, lineHeight: Math.round(size * 1.5), color, ...more });
const styleOf = (kind: WordsKind, c: Palette): TextStyle => ({
  title: text(sizes.title, c.ink, { fontWeight: '700' }),
  heading: text(sizes.heading, c.ink, { fontWeight: '700' }),
  strong: text(sizes.body, c.ink, { fontWeight: '600' }),
  body: text(sizes.body, c.ink),
  quiet: text(sizes.small, c.quiet),
  good: text(sizes.small, c.good),
  path: text(sizes.small, c.ink, { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) })
}[kind]);

/** The text with its marks, each in a box of its own. */
const marked = (said: string, box: string, ink: string) => inPieces(said).map((p, i) => ('code' in p
  ? <Text key={i} style={{ backgroundColor: box, color: ink }}>{p.code}</Text>
  : p.text));

export function Words({ children, kind = 'body', copy = false, most, label }: {
  children: string; kind?: WordsKind; /** Can be selected, to copy. */ copy?: boolean;
  /** How far it grows with the phone's text size. Only for where the system sets the height. */ most?: number;
  /** What a screen reader says instead. */ label?: string;
}) {
  const c = useColors();
  const heading = kind === 'title' || kind === 'heading';
  return (
    <Text style={styleOf(kind, c)} selectable={copy} accessibilityRole={heading ? 'header' : undefined} dataDetectorType="none" maxFontSizeMultiplier={most} accessibilityLabel={label}>
      {marked(children, c.ink, c.paper)}
    </Text>
  );
}

/** What an agent wrote, with an edge beside it, and named as that to a screen reader: it could read like the app's own words. */
export function Said({ children, kind, copy }: { children: string; kind?: WordsKind; copy?: boolean }) {
  const c = useColors();
  const t = useWords();
  return (
    <View style={{ borderLeftWidth: sizes.gap / 2, borderColor: c.line, paddingLeft: sizes.gap }}>
      <Words kind={kind} copy={copy} label={t('phone.app.said', { text: plainly(children) })}>{children}</Words>
    </View>
  );
}

export function Tag({ children }: { children: string }) {
  const c = useColors();
  return (
    <View style={{ alignSelf: 'flex-start', maxWidth: '100%', backgroundColor: c.mark, borderRadius: 3, paddingHorizontal: 6 }}>
      <Text style={text(sizes.small, c.onMark)}>{marked(children, c.onMark, c.mark)}</Text>
    </View>
  );
}
