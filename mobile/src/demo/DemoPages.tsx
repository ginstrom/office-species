/** The made-up office's pages, with a line on every one that says so, and the way out. */
import { NavigationContainer } from '@react-navigation/native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { sizes, useColors } from '../parts/theme';
import { Words } from '../parts/words';
import { OfficePages } from '../screens/OfficePages';
import { Button, useBack } from '../screens/Sheet';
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
  return (
    <View style={{ flex: 1, backgroundColor: c.paper }}>
      <Back leave={leave} />
      <View style={{ flex: 1 }}><NavigationContainer><OfficePages source={demo} forget={null} /></NavigationContainer></View>
      <View testID="demo" style={{ gap: sizes.gap, padding: sizes.gap, paddingBottom: sizes.gap + bottom, borderTopWidth: sizes.edge, borderColor: c.ink }}>
        <Words kind="strong">{t('phone.app.demo.about')}</Words>
        <Button text={t('phone.app.demo.leave')} press={leave} />
      </View>
    </View>
  );
}
