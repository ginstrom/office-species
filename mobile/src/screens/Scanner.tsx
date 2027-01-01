/** The camera, for one QR code. */
import { CameraView } from 'expo-camera';
import { useEffect, useRef, type ReactNode } from 'react';
import { AccessibilityInfo, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sizes, useColors } from '../parts/theme';
import { useWords, Words } from '../parts/words';
import { Button, useBack } from './Sheet';

/** With the largest text the words fill a small screen. The picture keeps enough room to aim, and the rest scrolls. */
const LEAST_PICTURE = 280;

/** `read` is called once, and has to take this away. `children`: another way to give the code. */
export function Scanner({ read, cancel, broken, children }: { read: (text: string) => void; cancel: () => void; broken: () => void; children?: ReactNode }) {
  const t = useWords();
  const c = useColors();
  const { top, bottom } = useSafeAreaInsets();
  // The camera can give more codes before this is gone.
  const done = useRef(false);
  useBack(cancel);
  const ask = t('phone.app.pairing.cameraAsk');
  useEffect(() => { AccessibilityInfo.announceForAccessibility(ask); }, [ask]);
  return (
    <ScrollView testID="scanner" style={{ flex: 1, backgroundColor: c.paper }} contentContainerStyle={{ flexGrow: 1, paddingTop: top, paddingBottom: bottom }}>
      <View style={{ padding: sizes.page }}><Words>{ask}</Words></View>
      <CameraView style={{ flex: 1, minHeight: LEAST_PICTURE }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onMountError={broken}
        onBarcodeScanned={({ data }) => {
          if (done.current) return;
          done.current = true;
          read(data);
        }} />
      <View style={{ padding: sizes.page, gap: sizes.page }}><Button text={t('phone.app.cancel')} press={cancel} />{children}</View>
    </ScrollView>
  );
}
