/** What this phone is connected to and may do, the app's licenses and version, and forgetting the computer. */
import { useNavigation } from '@react-navigation/native';
import * as Application from 'expo-application';
import { memo, useCallback, useContext, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { MadeUp, useOffice } from '../office';
import { Notice, Page, Row, ShowPart, type Item } from '../parts/Page';
import { BAR_GROWS, sizes } from '../parts/theme';
import { useWords, Words } from '../parts/words';
import { OpenDemo, PairAgain } from './PairAgain';
import type { Navigation } from './routes';

/** Null where there is nothing to forget, as in a made-up office. */
export type Forget = (() => Promise<void>) | null;

const ITEMS = [{ key: 'about' }, { key: 'forget' }];

export function SettingsPage({ forget }: { forget: Forget }) {
  return <Page fixed items={ITEMS} render={useCallback(({ key }: Item) => (key === 'about' ? <About /> : forget && <ForgetComputer forget={forget} />), [forget])} />;
}

/** In home's header, whose height the system sets: the text there grows only as far as fits. */
export function SettingsButton() {
  const t = useWords();
  const navigation = useNavigation<Navigation>();
  const title = t('phone.settings.title');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={() => navigation.navigate('Settings')}
      style={{ minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center', alignItems: 'center', paddingHorizontal: sizes.gap }}>
      <Words most={BAR_GROWS}>{title}</Words>
    </Pressable>
  );
}

const About = memo(function About() {
  // It has no computer to change the language on.
  const madeUp = useContext(MadeUp);
  const t = useWords();
  const navigation = useNavigation<Navigation>();
  const { office, phone, mode } = useOffice((v) => ({ office: v.snapshot?.office.name, phone: v.name, mode: v.mode }));
  const { nativeApplicationVersion: version, nativeBuildVersion: build } = Application;
  return (
    <>
      <Row lines={[{ text: t(madeUp ? 'phone.app.demo.office' : 'phone.app.settings.office'), kind: 'quiet' }, { text: office || t('phone.app.settings.officeUnknown') }]} />
      {!!phone && <Row lines={[{ text: t('phone.settings.name'), kind: 'quiet' }, { text: phone }]} />}
      <Row lines={[
        { text: t('phone.settings.can'), kind: 'quiet' }, ...(mode ? [{ text: t(`phone.app.mode.${mode}`) }] : []), { text: t('phone.app.mode.now') }
      ]} />
      {!madeUp && <Row lines={[{ text: t('phone.app.settings.language'), kind: 'quiet' }, { text: t('phone.app.settings.languageFollows') }]} />}
      <Row lines={[{ text: t('phone.app.settings.version'), kind: 'quiet' }, { text: `${version ?? '?'}${build ? ` (${build})` : ''}` }]} />
      <PairAgain />
      <OpenDemo />
      <Row lines={[{ text: t('phone.app.settings.licenses') }]} open={() => navigation.navigate('Licenses')} />
    </>
  );
});

const ForgetComputer = memo(function ForgetComputer({ forget }: { forget: NonNullable<Forget> }) {
  const t = useWords();
  const { office, phone, kept } = useOffice((v) => ({ office: v.snapshot?.office.name, phone: v.name, kept: v.storage === 'kept' }));
  const show = useContext(ShowPart);
  const [step, setStep] = useState<'start' | 'asks' | 'busy' | 'failed'>('start');
  // A second press can come before the page is drawn again.
  const busy = useRef(false);
  const go = async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setStep('busy');
    try {
      await forget();
      // The connection doesn't reject. It says `kept`.
      setStep('start');
    } catch {
      setStep('failed');
    }
    busy.current = false;
  };
  if (step === 'busy') return <Notice><Words kind="strong">{t('phone.app.settings.forgetting')}</Words></Notice>;
  if (step === 'asks') {
    return (
      // It is longer than the button it replaces, at the bottom of the page.
      <View testID="forget question" onLayout={() => show('forget')}><Notice>
        <Words kind="strong">{office ? t('phone.app.settings.forgetAsk', { office }) : t('phone.app.settings.forgetAskUnknown')}</Words>
        <Words>{t('phone.app.settings.forgetGoes')}</Words>
        <Words>{t('phone.app.settings.forgetStays', { phone })}</Words>
        <Row lines={[{ text: t('phone.settings.forgetYes'), kind: 'strong' }]} open={() => void go()} />
        <Row lines={[{ text: t('phone.app.cancel') }]} open={() => setStep('start')} />
      </Notice></View>
    );
  }
  return (
    <>
      {(kept || step === 'failed') && <Notice><Words>{t('phone.app.settings.forgetFailed')}</Words></Notice>}
      <Row lines={[{ text: t('phone.app.settings.forget') }]} open={() => setStep('asks')} />
    </>
  );
});
