/** The phone in the title bar: it opens the setup, or the list of phones once there is one. */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { PhoneGlance, PhoneState } from '@shared/phoneDesk';
import { PHONE_LIMITS } from '@shared/phone/limits';
import type { HarnessConfig } from '@/store/config';
import { PixelButton } from '../PixelButton';
import { PixelPanel } from '../PixelPanel';
import { ToneDot, useEscapeToClose } from '../settings/classicBits';
import { body, column, openPhoneSetup, Problem, row, small, usePhone } from './parts';
import { readGuide } from './guideSteps';

const glanceOf = (s: PhoneState): PhoneGlance => ({
  floor: s.floor, on: s.on, problem: s.error !== undefined, phones: s.phones.length, connected: s.phones.filter((p) => p.connected).length
});

export function PhoneButton({ config, style }: { config: HarnessConfig; style: CSSProperties }) {
  const { t } = useTranslation();
  const [glance, setGlance] = useState<PhoneGlance | null>(null);
  const [list, setList] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Looking starts nothing: with phone access off, main answers without asking the keychain.
    let told = false;
    const stop = window.cth.onPhoneChanged((s) => { told = true; setGlance(glanceOf(s)); });
    void window.cth.phoneGlance().then((g) => { if (!told) setGlance(g); });
    return stop;
  }, []);
  const close = useCallback((): void => {
    setList(null);
    button.current?.focus();
  }, []);

  if (!glance || glance.floor) return null;
  const partway = readGuide(config.phoneGuide) !== null;
  const { problem, phones, connected } = glance;
  const label = problem ? t('phoneSetup.button.problem')
    : partway ? t('phoneSetup.button.continue')
      : connected > 0 ? t('phoneSetup.button.connected', { count: connected })
        : phones > 0 ? t('phoneSetup.button.phones') : t('phoneSetup.connect');
  const press = async (): Promise<void> => {
    if (list) return close();
    const s = await window.cth.phoneState();
    setGlance(glanceOf(s));
    if (s.phones.length > 0 || s.error) setList(button.current?.getBoundingClientRect() ?? null);
    else openPhoneSetup();
  };
  return (
    <>
      <button ref={button} className="cth-titlebar-nodrag cth-tip" onClick={() => { void press(); }} data-tip={label} aria-label={label}
        aria-expanded={list !== null} data-phone-button={problem ? 'problem' : connected > 0 ? 'connected' : partway ? 'partway' : phones > 0 ? 'paired' : 'none'}
        style={{ ...style, position: 'relative' }}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill={connected > 0 && !problem ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.4} aria-hidden="true" focusable="false">
          <path d="M4.5 1.5h7v13h-7z" />
          <path d="M7 12.4h2" stroke={connected > 0 && !problem ? 'var(--cth-paper-100)' : 'currentColor'} />
        </svg>
        {(problem || partway) && <span aria-hidden style={{ position: 'absolute', top: 1, right: 2, fontSize: 11, lineHeight: '11px', fontWeight: 700, color: problem ? 'var(--cth-danger-700, #a4262c)' : 'inherit' }}>{problem ? '!' : '•'}</span>}
      </button>
      {list && createPortal(<PhoneList from={list} partway={partway} onClose={close} />, document.body)}
    </>
  );
}

function PhoneList({ from, partway, onClose }: { from: DOMRect; partway: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { state, act, problem } = usePhone();
  const box = useRef<HTMLDivElement>(null);
  useEscapeToClose(onClose, box);
  const shown = state !== null;
  useEffect(() => { if (shown) box.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus(); }, [shown]);
  if (!state) return null;
  const full = state.phones.length >= PHONE_LIMITS.phones;
  const then = (run: () => void) => (): void => { onClose(); run(); };
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 450 }}>
      <div ref={box} role="dialog" aria-label={t('phoneSetup.button.phones')} data-phone-list onClick={(e) => e.stopPropagation()}
        style={{ position: 'absolute', top: from.bottom + 6, right: Math.max(8, window.innerWidth - from.right), width: 320, maxWidth: '92vw' }}>
        <PixelPanel variant="dialog" noPadding>
          <div style={{ ...column, alignItems: 'stretch', gap: 12, padding: 14 }}>
            <Problem problem={problem} />
            {!state.on && state.address && state.phones.length > 0 && (
              <div style={column}>
                <p style={body}>{t('phoneSetup.list.off')}</p>
                <PixelButton size="sm" onClick={() => { void act(window.cth.phoneTurnOn({ address: state.address as string })); }}>{t('phoneSetup.list.turnOn')}</PixelButton>
              </div>
            )}
            {state.phones.map((p) => (
              <div key={p.id} data-phone-listed={p.connected ? 'connected' : 'away'} style={{ ...row, flexWrap: 'nowrap', alignItems: 'baseline' }}>
                <ToneDot tone={p.connected ? 'success' : 'idle'} />
                <span style={{ ...column, gap: 0 }}>
                  <strong style={{ ...body, overflowWrap: 'anywhere' }}>{p.name}</strong>
                  <span style={small}>{p.connected ? t('settings.phone.row.connected')
                    : p.lastSeen ? t('settings.phone.row.lastSeen', { time: new Date(p.lastSeen).toLocaleString(i18n.language) }) : t('settings.phone.row.never')}</span>
                </span>
              </div>
            ))}
            {full && !partway && <p style={small}>{t('phoneSetup.list.full', { count: PHONE_LIMITS.phones })}</p>}
            <div style={row}>
              <span data-phone-add><PixelButton size="sm" disabled={full && !partway} onClick={then(openPhoneSetup)}>{t(partway ? 'phoneSetup.button.continue' : 'phoneSetup.add')}</PixelButton></span>
              <PixelButton variant="secondary" size="sm" onClick={then(() => { window.dispatchEvent(new CustomEvent('cth:open-settings', { detail: { section: 'Phone' } })); })}>{t('phoneSetup.list.settings')}</PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
