import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CloseRequest } from '@shared/closeChoice';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { Icon } from './Icon';

export interface QuitWarningModalProps {
  request: CloseRequest;
  onCancel: () => void;
  onKeepWorking: (always: boolean) => Promise<void>;
  /** Stop everyone and quit. */
  onQuit: () => Promise<void>;
}

/** Closing the last window, or quitting, with agents running. Closing offers to
 *  keep them working. Quitting is for stopping them, so it says what's lost. */
export function QuitWarningModal({ request, onCancel, onKeepWorking, onQuit }: QuitWarningModalProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<'keep' | 'quit' | null>(null);
  const [always, setAlways] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const closing = request.intent === 'close';
  const canKeep = closing && request.canHide;

  // Enter takes the button that stops nobody.
  useEffect(() => { box.current?.querySelector<HTMLButtonElement>('button[data-safe]')?.focus(); }, [canKeep]);

  const act = async (what: 'keep' | 'quit', go: () => Promise<void>): Promise<void> => {
    setBusy(what);
    try { await go(); } finally { setBusy(null); }
  };

  return (
    <div
      onClick={() => { if (!busy) onCancel(); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onCancel(); } }}
      style={{
        position: 'fixed', inset: 0,
        background: 'rgba(26, 19, 32, 0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        // Above EVERY modal, not just most of them. Modals in this app sit at
        // 500 (add agent, edit agent, the release drop) and overlays below that.
        // At 300 this dialog opened BEHIND the release drop, so clicking quit
        // with a drop on screen looked like quit did nothing — while a hidden
        // dialog held the app open. This is the last thing the user is asked
        // before the process dies; it outranks whatever it interrupts.
        zIndex: 1000
      }}
    >
      <div
        ref={box}
        data-close-dialog={request.intent}
        onClick={(e) => e.stopPropagation()}
        style={{ width: 520, maxWidth: '92vw' }}
      >
        <PixelPanel variant="dialog" title={t(closing ? 'quitWarning.closeTitle' : 'quitWarning.title')} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              <div style={{
                width: 32, height: 32,
                background: 'var(--cth-coral-light)',
                boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-500)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexShrink: 0
              }}>
                <Icon name="bell" />
              </div>
              <div style={{ flex: 1 }}>
                <div style={{
                  fontFamily: 'var(--cth-font-display)',
                  fontSize: 12, lineHeight: '20px',
                  color: 'var(--cth-ink-900)',
                  marginBottom: 4
                }}>
                  {request.ptyCount === 1 ? t('quitWarning.runningOne') : t('quitWarning.runningMany', { count: request.ptyCount })}
                </div>
                <div style={{ fontSize: 15, lineHeight: '22px', color: 'var(--cth-ink-700)' }}>
                  {canKeep
                    ? <>{t('quitWarning.closeBody')} {t(window.cth.platform === 'darwin' ? 'quitWarning.backMac' : 'quitWarning.backOther')}</>
                    : t('quitWarning.killBody')}
                </div>
              </div>
            </div>

            <div style={{
              padding: 8,
              background: 'var(--cth-cream-200)',
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
              fontSize: 12, lineHeight: '18px',
              color: 'var(--cth-ink-700)',
              display: 'flex', flexDirection: 'column', gap: 8
            }}>
              {canKeep && <div>{t('quitWarning.awake')}{request.screenOn && <> {t('quitWarning.screenOn')}</>}</div>}
              {closing && !canKeep && <div>{t('quitWarning.floor')}</div>}
              <div>{canKeep && <>{t('quitWarning.killBody')} </>}{t('quitWarning.killKeeps')}</div>
            </div>

            {canKeep && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)', cursor: 'pointer' }}>
                <input type="checkbox" checked={always} disabled={!!busy} onChange={(e) => setAlways(e.target.checked)} />
                {t('quitWarning.always')}
              </label>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <PixelButton variant="destructive" size="md" onClick={() => void act('quit', onQuit)} disabled={!!busy}>
                {busy === 'quit' ? t('quitWarning.killing') : t('quitWarning.killAll')}
              </PixelButton>
              <PixelButton variant="secondary" size="md" onClick={onCancel} disabled={!!busy} dataAttrs={canKeep ? undefined : { 'data-safe': '' }}>
                {t('quitWarning.cancel')}
              </PixelButton>
              {canKeep && (
                <PixelButton variant="primary" size="md" onClick={() => void act('keep', () => onKeepWorking(always))} disabled={!!busy} dataAttrs={{ 'data-safe': '' }}>
                  {t('quitWarning.keepWorking')}
                </PixelButton>
              )}
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
