/** Everything around the office's pages: the first screen, pairing, and why there is no office to show. */
import { NavigationContainer } from '@react-navigation/native';
import { Camera } from 'expo-camera';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { Linking, Platform, StatusBar, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { readInvitation, type RelayTag } from '../src/shared/phone/relayProtocol';
import { DemoPages } from './src/demo/DemoPages';
import { steady, type Live } from './src/follow';
import { speakAsPhone } from './src/i18n';
import { OfficeContext, useOffice } from './src/office';
import { Notice } from './src/parts/Page';
import { palettes, sizes, useColors } from './src/parts/theme';
import { useWords, Words } from './src/parts/words';
import { OfficePages } from './src/screens/OfficePages';
import { DemoContext, ScanContext } from './src/screens/PairAgain';
import { PairingPage } from './src/screens/Pairing';
import { Scanner } from './src/screens/Scanner';
import { Button, Sheet } from './src/screens/Sheet';

const DOWNLOAD = 'https://github.com/ginstrom/office-species/releases/latest';

export interface AppProps {
  office: Live;
  /** Which relay's codes this app takes. */
  tag: RelayTag;
  /** Only in a development build: a code's text without the camera. */
  Entry?: ComponentType<{ read: (text: string) => void }>;
}

export default function App(props: AppProps) {
  const source = useMemo(() => steady(props.office), [props.office]);
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <Clock />
      <OfficeContext.Provider value={source}><Around {...props} source={source} /></OfficeContext.Provider>
    </SafeAreaProvider>
  );
}

/** The system's bar, to be read on our paper. The office's pages set their own. iOS follows light and dark by itself. */
const Clock = () => {
  const dark = useColors() === palettes.dark;
  return Platform.OS === 'android' ? <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} /> : null;
};

type Unread = Extract<ReturnType<typeof readInvitation>, { ok: false }>['why'];
/** What covers the rest until the person closes it. */
type Over = { page: 'scanner' | 'camera-off' | 'camera-broken' } | { page: 'code'; why: Unread } | null;

function Around({ office, tag, Entry, source }: AppProps & { source: ReturnType<typeof steady> }) {
  const t = useWords();
  const { ready, storage, device, link, pairing, mode } = useOffice((v) => ({
    ready: v.ready, storage: v.storage, device: v.device, link: v.link, pairing: v.pairing, mode: v.mode
  }));
  const [over, setOver] = useState<Over>(null);
  const close = useCallback(() => setOver(null), []);
  const [demo, setDemo] = useState(false);
  const openDemo = useCallback(() => setDemo(true), []);
  const leaveDemo = useCallback(() => setDemo(false), []);

  const asking = useRef(false);
  const scan = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    const granted = await Camera.requestCameraPermissionsAsync().then((p) => p.granted, () => false);
    asking.current = false;
    setOver({ page: granted ? 'scanner' : 'camera-off' });
  }, []);
  const read = useCallback((text: string) => {
    const found = readInvitation(text, tag);
    setOver(found.ok ? null : { page: 'code', why: found.why });
    if (found.ok) office.stageInvitation(found.value);
  }, [office, tag]);
  const cancel = useCallback(() => { underWay.current = false; office.cancelPairing(); }, [office]);

  // A pairing that ended well is one that was under way, and is gone without a failure or a cancel.
  const underWay = useRef(false);
  const [told, setTold] = useState(true);
  const step = pairing?.step;
  useEffect(() => {
    if (step === 'connecting' || step === 'check') underWay.current = true;
    else {
      if (!step && underWay.current && device) setTold(mode !== 'limited');
      underWay.current = false;
    }
  }, [step, device, mode]);

  // The office's language goes with the office.
  const had = useRef(false);
  useEffect(() => {
    if (!device && had.current) { setTold(true); void speakAsPhone(); }
    had.current = !!device;
  }, [device]);

  // Wherever a scan can start or has failed, so that a simulator can do all that a phone can.
  const entry = Entry && <Entry read={read} />;

  if (storage === 'unreadable') return <Sheet title={t('phone.app.pairing.lockedTitle')}><Words>{t('phone.app.pairing.locked')}</Words></Sheet>;
  if (!ready) return <Sheet title="Office Species"><Words>{t('phone.app.pairing.opening')}</Words></Sheet>;
  if (demo) return <DemoPages leave={leaveDemo} />;
  if (over?.page === 'scanner') return <Scanner read={read} cancel={close} broken={() => setOver({ page: 'camera-broken' })}>{entry}</Scanner>;
  if (over) {
    const code = over.page === 'code';
    return (
      <Sheet title={t(code ? 'phone.app.pairing.code.title' : 'phone.app.pairing.cameraOffTitle')} back={close}>
        <Words>{t(code ? `phone.app.pairing.code.${over.why}` : over.page === 'camera-off' ? 'phone.app.pairing.cameraOff' : 'phone.app.pairing.cameraBroken')}</Words>
        {over.page === 'camera-off' && <Button main text={t('phone.app.pairing.openSettings')} press={() => void Linking.openSettings()} />}
        <Button main={over.page !== 'camera-off'} text={t(code ? 'phone.app.pairing.scan' : 'phone.app.pairing.again')} press={() => void scan()} />
        {entry}
        <Button text={t('phone.app.pairing.close')} press={close} />
      </Sheet>
    );
  }
  if (pairing) return <PairingPage pairing={pairing} confirm={() => office.confirmConnect()} cancel={cancel} scan={() => { cancel(); void scan(); }} />;
  if (device) {
    if (!told) {
      return (
        <Sheet title={t('phone.app.pairing.connectedTitle')} back={() => setTold(true)}>
          <Words>{t('phone.app.mode.limited')}</Words>
          <Button main text={t('phone.app.pairing.goOn')} press={() => setTold(true)} />
        </Sheet>
      );
    }
    return (
      <DemoContext.Provider value={openDemo}><ScanContext.Provider value={() => void scan()}>
        <View style={{ flex: 1 }}>
          <View style={{ flex: 1 }}>
            <NavigationContainer><OfficePages source={source} forget={() => office.forget()} /></NavigationContainer>
          </View>
          {link === 'refused' && <Bar text={t('phone.app.pairing.scan')} press={() => void scan()} />}
          {link === 'replaced' && <Bar text={t('phone.link.openHere')} press={() => office.front(true)} />}
        </View>
      </ScanContext.Provider></DemoContext.Provider>
    );
  }
  const removed = link === 'removed';
  return (
    <Sheet title={removed ? t('phone.app.pairing.removedTitle') : 'Office Species'}>
      <Words>{t(removed ? 'phone.app.pairing.removed' : 'phone.app.pairing.about')}</Words>
      {storage === 'kept' && (
        <Notice>
          <Words>{t('phone.app.pairing.leftovers')}</Words>
          <Button text={t('phone.app.pairing.deleteAgain')} press={() => void office.forget()} />
        </Notice>
      )}
      {storage === 'refused' && <Notice><Words>{t('phone.app.notSaved')}</Words></Notice>}
      <Words>{t('phone.app.pairing.how')}</Words>
      <Button main text={t('phone.app.pairing.scan')} press={() => void scan()} />
      {entry}
      <Button text={t('phone.app.demo.open')} press={openDemo} />
      {!removed && <Words kind="quiet" copy>{t('phone.app.pairing.getApp', { address: DOWNLOAD })}</Words>}
    </Sheet>
  );
}

/** Under the office's pages, for what only the app around them can do. */
function Bar({ text, press }: { text: string; press: () => void }) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  return <View style={{ backgroundColor: c.paper, padding: sizes.gap, paddingBottom: sizes.gap + bottom }}><Button main text={text} press={press} /></View>;
}
