/** The camera, for one QR code. */
import { CameraView } from 'expo-camera';
import { useRef } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sizes, useColors } from '../parts/theme';
import { useWords, Words } from '../parts/words';
import { Button, useBack } from './Sheet';

/** `read` is called once, and has to take this away. */
export function Scanner({ read, cancel, broken }: { read: (text: string) => void; cancel: () => void; broken: () => void }) {
  const t = useWords();
  const c = useColors();
  const { top, bottom } = useSafeAreaInsets();
  // The camera can give more codes before this is gone.
  const done = useRef(false);
  useBack(cancel);
  return (
    <View style={{ flex: 1, backgroundColor: c.paper, paddingTop: top, paddingBottom: bottom }}>
      <View style={{ padding: sizes.page }}><Words>{t('phone.app.pairing.cameraAsk')}</Words></View>
      <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onMountError={broken}
        onBarcodeScanned={({ data }) => {
          if (done.current) return;
          done.current = true;
          read(data);
        }} />
      <View style={{ padding: sizes.page }}><Button text={t('common.cancel')} press={cancel} /></View>
    </View>
  );
}
