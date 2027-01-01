/** Each step of a pairing. Only the computer can say yes to the digits. */
import { View, Text } from 'react-native';
import type { Pairing } from '../../../src/shared/phoneClient/connection';
import { useOffice } from '../office';
import { sizes, useColors } from '../parts/theme';
import { useWords, Words } from '../parts/words';
import { Button, Sheet } from './Sheet';

export function PairingPage({ pairing, confirm, cancel, scan }: { pairing: Pairing; confirm: () => void; cancel: () => void; scan: () => void }) {
  const t = useWords();
  const { paired, office, update } = useOffice((v) => ({ paired: v.device !== null, office: v.snapshot?.office.name, update: v.update }));
  const no = <Button text={t('phone.app.cancel')} press={cancel} />;
  switch (pairing.step) {
    case 'confirm-connect':
      return (
        <Sheet title={t('phone.pair.title')} back={cancel}>
          <Words>{t('phone.app.pairing.connectBody')}</Words>
          <Button main text={t('phone.pair.connect')} press={confirm} />
          {no}
        </Sheet>
      );
    case 'confirm-replace':
      // Not by `currentName`: that is this phone's name on the computer. The phone is never told the computer's.
      return (
        <Sheet title={t('phone.pair.replaceTitle')} back={cancel}>
          <Words>{office ? t('phone.app.pairing.replaceBody', { office }) : t('phone.app.pairing.replaceBodyUnknown')}</Words>
          <Button main text={t('phone.pair.replaceConfirm')} press={confirm} />
          {no}
        </Sheet>
      );
    case 'connecting':
      return <Sheet title={t('phone.pair.connecting')} back={cancel}>{no}</Sheet>;
    case 'check':
      return (
        <Sheet title={t('phone.app.pairing.checkTitle')} back={cancel}>
          <Digits check={pairing.check} />
          <Words>{t('phone.app.pairing.check')}</Words>
          {no}
        </Sheet>
      );
    case 'failed':
      return (
        <Sheet title={t('phone.app.pairing.failedTitle')} back={cancel}>
          {/* A new code would fail in the same way, so nothing is said about codes. */}
          <Words>{t(update ? (update === 'app' ? 'phone.app.oldApp' : 'phone.link.outdated') : `phone.app.pairing.failed.${pairing.why}`)}</Words>
          {paired && <Words>{t('phone.app.pairing.failedOld')}</Words>}
          <Button main text={t('phone.app.pairing.scan')} press={scan} />
          <Button text={t('phone.app.pairing.close')} press={cancel} />
        </Sheet>
      );
  }
}

/** Two groups, one under the other when the text is large. Read out digit by digit, not as a number. */
function Digits({ check }: { check: string }) {
  const t = useWords();
  const c = useColors();
  return (
    <View accessible accessibilityLabel={t('phone.app.pairing.digits', { digits: [...check].join(', ') })}
      style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: sizes.page * 1.5 }}>
      {[check.slice(0, 3), check.slice(3)].map((group, i) => (
        <Text key={i} style={{ fontSize: 44, fontWeight: '700', letterSpacing: 4, fontVariant: ['tabular-nums'], color: c.ink }}>{group}</Text>
      ))}
    </View>
  );
}
