/** The phone in the title bar: the list of paired phones, or with none, the phone settings. */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { PhoneGlance, PhoneState } from '@shared/phoneDesk';
import { hasProblem } from '@shared/phoneDesk';
import { PHONE_LIMITS } from '@shared/phone/limits';
import { PixelButton } from '../PixelButton';
import { PixelPanel } from '../PixelPanel';
import { ToneDot, useEscapeToClose } from '../settings/classicBits';
import { buttonOf, glanceOf, needsInviteCode, opensList, problemOf } from '../settings/phoneSteps';

const body: CSSProperties = { fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)', margin: 0 };
const small: CSSProperties = { fontSize: 12, lineHeight: '17px', color: 'var(--cth-ink-500)', margin: 0 };
const column: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8 };
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 };

const openSettings = (): void => { window.dispatchEvent(new CustomEvent('cth:open-settings', { detail: { section: 'Phone' } })); };

export function PhoneButton({ style }: { style: CSSProperties }) {
  const { t } = useTranslation();
  const [glance, setGlance] = useState<PhoneGlance | null>(null);
  const [list, setList] = useState<{ from: DOMRect; state: PhoneState } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Looking starts nothing: with phone access off, main answers without asking the keychain.
    let told = false;
    const stop = window.cth.onPhoneChanged((s) => {
      told = true;
      setGlance(glanceOf(s));
      setList((open) => open && { ...open, state: s });
    });
    void window.cth.phoneGlance().then((g) => { if (!told) setGlance(g); });
    return stop;
  }, []);
  const close = useCallback((): void => {
    setList(null);
    button.current?.focus();
  }, []);

  if (!glance || glance.floor) return null;
  const { mark, label: key, count } = buttonOf(glance);
  const label = t(key, { count });
  const filled = mark === 'connected';
  const press = async (): Promise<void> => {
    if (list) return close();
    const state = await window.cth.phoneState();
    setGlance(glanceOf(state));
    if (opensList(state) && button.current) setList({ from: button.current.getBoundingClientRect(), state });
    else openSettings();
  };
  return (
    <>
      <button ref={button} className="cth-titlebar-nodrag cth-tip" onClick={() => { void press(); }} data-tip={label} aria-label={label}
        aria-expanded={list !== null} data-phone-button={mark} style={{ ...style, position: 'relative' }}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.4} aria-hidden="true" focusable="false">
          <path d="M4.5 1.5h7v13h-7z" />
          <path d="M7 12.4h2" stroke={filled ? 'var(--cth-paper-100)' : 'currentColor'} />
        </svg>
        {mark === 'problem' && <span aria-hidden style={{ position: 'absolute', top: 1, right: 2, fontSize: 11, lineHeight: '11px', fontWeight: 700, color: 'var(--cth-danger-700, #a4262c)' }}>!</span>}
      </button>
      {list && createPortal(<PhoneList from={list.from} state={list.state} onState={(state) => setList((open) => open && { ...open, state })} onClose={close} />, document.body)}
    </>
  );
}

function PhoneList({ from, state, onState, onClose }: { from: DOMRect; state: PhoneState; onState: (state: PhoneState) => void; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  useEscapeToClose(onClose, box);
  useEffect(() => { box.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus(); }, []);
  const [failed, setFailed] = useState<PhoneState['error']>(undefined);
  const problem = problemOf(failed ?? null, state);
  const turnOn = async (): Promise<void> => {
    // Turning on for the first time asks for an invite code, and the settings have the field for it.
    if (needsInviteCode(state)) return toSettings();
    const answer = await window.cth.phoneEnable();
    setFailed(answer.error);
    onState(answer.state);
  };
  const full = state.phones.length >= PHONE_LIMITS.phones;
  const toSettings = (): void => { onClose(); openSettings(); };
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 450 }}>
      <div ref={box} role="dialog" aria-label={t('phoneButton.phones')} data-phone-list onClick={(e) => e.stopPropagation()}
        style={{ position: 'absolute', top: from.bottom + 6, right: Math.max(8, window.innerWidth - from.right), width: 320, maxWidth: '92vw' }}>
        <PixelPanel variant="dialog" noPadding>
          <div style={{ ...column, gap: 12, padding: 14 }}>
            {problem && <p role="alert" data-phone-error={problem} style={{ ...body, color: 'var(--cth-danger-700, #a4262c)' }}>{t(`settings.phone.error.${problem}`)}</p>}
            {!problem && hasProblem(state) && <p role="status" style={body}>{t(`settings.phone.relayStatus.${state.relayStatus}`)}</p>}
            {!state.on && state.phones.length > 0 && (
              <div style={{ ...column, alignItems: 'flex-start' }}>
                <p style={body}>{t('phoneButton.off')}</p>
                <PixelButton size="sm" onClick={() => { return turnOn(); }}>{t('phoneButton.turnOn')}</PixelButton>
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
            {full && <p style={small}>{t('phoneButton.full', { count: PHONE_LIMITS.phones })}</p>}
            <div style={row}>
              <span data-phone-add><PixelButton size="sm" disabled={full} onClick={toSettings}>{t('phoneButton.add')}</PixelButton></span>
              <PixelButton variant="secondary" size="sm" onClick={toSettings}>{t('phoneButton.settings')}</PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
