/** The made-up office's pages, with a line on every one that says so, and the way out. */
import { NavigationContainer } from '@react-navigation/native';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { MadeUp } from '../office';
import { BAR_GROWS, sizes, useColors } from '../parts/theme';
import { Words } from '../parts/words';
import { OfficePages } from '../screens/OfficePages';
import { useBack } from '../screens/Sheet';
import { openDemo } from './office';

/** Android's back button leaves the demo from its first page. Before the pages in the tree, so that they are asked first. */
function Back({ leave }: { leave: () => void }) {
  useBack(leave);
  return null;
}

export function DemoPages({ leave }: { leave: () => void }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const [demo] = useState(() => openDemo(i18n.language));
  useEffect(() => () => demo.close(), [demo]);
  const about = t('phone.app.demo.about');
  // The line comes after the page for a screen reader, so it is said first.
  useEffect(() => { AccessibilityInfo.announceForAccessibility(about); }, [about]);
  return (
    <View style={{ flex: 1, backgroundColor: c.paper }}>
      <Back leave={leave} />
      <View style={{ flex: 1 }}><MadeUp.Provider value><NavigationContainer><OfficePages source={demo} forget={null} /></NavigationContainer></MadeUp.Provider></View>
      {/* It is always there, so like the system's bar it grows only so far: the office needs the room. */}
      <View testID="demo" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: sizes.gap, paddingHorizontal: sizes.page, paddingTop: sizes.gap / 2, paddingBottom: sizes.gap / 2 + bottom, borderTopWidth: sizes.edge, borderColor: c.ink }}>
        <View style={{ flexShrink: 1 }}><Words kind="strong" most={BAR_GROWS}>{about}</Words></View>
        <Pressable accessibilityRole="button" accessibilityLabel={t('phone.app.demo.leave')} onPress={leave}
          style={{ minHeight: sizes.touch, justifyContent: 'center', paddingHorizontal: sizes.gap * 1.5, borderWidth: 1, borderColor: c.line, borderRadius: sizes.corner, backgroundColor: c.card }}>
          <Words most={BAR_GROWS}>{t('phone.app.demo.leave')}</Words>
        </Pressable>
      </View>
    </View>
  );
}
