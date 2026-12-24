import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { castName, ownLine, souvenirName } from '@shared/language';
import { nextSouvenir, onShelf, PAGE, SHELF_KEEPER, SOUVENIRS } from '@shared/souvenirs';
import { speak } from '@/sound/speak';
import { openSouvenir, useSouvenirs } from '@/store/souvenirs';
import { PixelButton } from './PixelButton';
import { SpritePortrait } from './SpritePortrait';

/** How far it is to the next one, in words. */
function useProgress(stamps: number): string {
  const { t } = useTranslation();
  const next = nextSouvenir(stamps);
  return next ? t('souvenirs.next', { count: next.at - stamps }) : t('souvenirs.full', { count: stamps });
}

/** The bear's ledger, stamped once for each job delivered. */
export function StampLedger() {
  const { t } = useTranslation();
  const { stamps, hidden } = useSouvenirs();
  const progress = useProgress(stamps ?? 0);
  if (hidden || !stamps) return null;
  const arrived = SOUVENIRS.find((s) => s.at === stamps);
  return (
    <div className="cth-ledger" data-stamps={stamps}>
      <div className="cth-ledger-row" role="img" aria-label={t('souvenirs.ledger', { count: stamps })}>
        {Array.from({ length: PAGE }, (_, i) => i + 1).map((n) => (
          <span key={n} data-gift={SOUVENIRS.some((s) => s.at === n) || undefined} data-new={n === stamps || undefined}>{n <= stamps && <i>{t('souvenirs.stamp')}</i>}</span>
        ))}
      </div>
      {arrived
        ? <p><b>{t('souvenirs.arrived', { what: souvenirName(arrived.id) })}</b> <button type="button" onClick={() => openSouvenir(arrived.id)}>{t('souvenirs.look')}</button></p>
        : null}
      <p>{progress}</p>
    </div>
  );
}

/** Somebody explains what you clicked on. */
export function SouvenirNote() {
  const { t } = useTranslation();
  const { stamps, hidden, open } = useSouvenirs();
  const progress = useProgress(stamps ?? 0);
  const what = open === 'shelf' || !open ? undefined : onShelf(stamps ?? 0).find((s) => s.id === open);
  const who = what?.who ?? SHELF_KEEPER;
  const [line, setLine] = useState<string>();
  useEffect(() => {
    if (!open) return;
    const said = ownLine(who, what ? 'souvenir' : 'shelf');
    setLine(said);
    if (said) speak(who, said, 'work');
  }, [open, who, !what]);
  if (hidden || !open) return null;
  return (
    <section className="cth-souvenir" data-souvenir={open} aria-live="polite">
      <SpritePortrait character={who} scale={2} />
      <div>
        <strong>{what ? souvenirName(what.id) : t('souvenirs.shelf')}</strong>
        <p><small>{castName(who)}</small>{line}</p>
        <p className="cth-souvenir-next">{progress}</p>
        <PixelButton variant="secondary" size="sm" onClick={() => { void window.cth.updateConfig({ hideSouvenirs: true }); }}>{t('souvenirs.hide')}</PixelButton>
      </div>
      <button type="button" className="cth-souvenir-close" aria-label={t('jobs.card.close')} title={t('jobs.card.close')} onClick={() => openSouvenir(null)}>×</button>
    </section>
  );
}
