/** A page of the app around the office: a title, words and buttons, all of which scroll. */
import { useEffect, type ReactNode } from 'react';
import { AccessibilityInfo, BackHandler, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Row } from '../parts/Page';
import { sizes, useColors } from '../parts/theme';
import { Words } from '../parts/words';

/** `back`: what Android's back button does here. Without it, it leaves the app. */
export function Sheet({ title, back, children }: { title: string; back?: () => void; children: ReactNode }) {
  const c = useColors();
  const { top, bottom, left, right } = useSafeAreaInsets();
  // One page takes the other's place without a word from the system.
  useEffect(() => { AccessibilityInfo.announceForAccessibility(title); }, [title]);
  useBack(back);
  return (
    // A new page starts at its top.
    <ScrollView key={title} testID="sheet" style={{ flex: 1, backgroundColor: c.paper }} contentContainerStyle={{
      flexGrow: 1, gap: sizes.page, paddingTop: sizes.page * 2 + top, paddingBottom: sizes.page + bottom, paddingLeft: sizes.page + left, paddingRight: sizes.page + right
    }}>
      <Words kind="title">{title}</Words>
      {children}
    </ScrollView>
  );
}

export function useBack(back: (() => void) | undefined): void {
  useEffect(() => {
    if (!back) return;
    const listening = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => listening.remove();
  }, [back]);
}

export const Button = ({ text, press, main = false }: { text: string; press: () => void; main?: boolean }) =>
  <Row lines={[{ text, kind: main ? 'strong' : 'body' }]} open={press} />;
