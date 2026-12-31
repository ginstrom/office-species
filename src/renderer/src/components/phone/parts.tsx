/** What the phone setup, the list of phones and Settings → スマホ share. */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isComposingKey } from '@shared/imeGuard';
import type { PhoneAddress, PhoneAnswer, PhoneError, PhoneState, TurnOnChoice } from '@shared/phoneDesk';
import { PixelButton } from '../PixelButton';
import { classicInput } from '../settings/classicBits';
import { Disclosure } from '../settings/primitives';
import { addressChoice, problemOf, staleProblem } from '../settings/phoneSteps';

/** Opens the setup, from anywhere. */
export const openPhoneSetup = (): void => { window.dispatchEvent(new CustomEvent('cth:open-phone-setup')); };

/** The guide's part about NetBird (phone-15 writes it). */
export const GUIDE = 'https://github.com/ginstrom/office-species/blob/main/docs/phone.md#netbird';

export const body: CSSProperties = { fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)', margin: 0 };
export const small: CSSProperties = { fontSize: 12, lineHeight: '17px', color: 'var(--cth-ink-500)', margin: 0 };
export const column: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' };
export const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 };
export const mono: CSSProperties = { fontFamily: 'var(--cth-font-mono, monospace)', fontSize: 12, overflowWrap: 'anywhere' };
export const box: CSSProperties = { ...column, alignSelf: 'stretch', padding: 12, boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)' };
export const link: CSSProperties = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline', ...small };

export function Qr({ svg, label, size = 200 }: { svg: string; label: string; size?: number }) {
  return <img data-phone-qr src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt={label} width={size} height={size} style={{ background: '#fff' }} />;
}

/** A question in place, before something that can't be taken back or that lets a phone do more. */
export function Confirm({ children, yes, onYes, onNo }: { children: ReactNode; yes: string; onYes: () => void; onNo: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alertdialog" data-phone-confirm style={box}>
      <p style={body}>{children}</p>
      <div style={row}>
        <PixelButton size="sm" onClick={onYes}>{yes}</PixelButton>
        <PixelButton variant="secondary" size="sm" onClick={onNo}>{t('common.cancel')}</PixelButton>
      </div>
    </div>
  );
}

export type Act = (asked: Promise<PhoneAnswer>) => Promise<boolean>;

/** How things are, and a way to change them. Main says when they change. */
export function usePhone(): { state: PhoneState | null; act: Act; problem: PhoneError | null; clear: () => void } {
  const [state, setState] = useState<PhoneState | null>(null);
  const [error, setError] = useState<PhoneError | null>(null);
  /** The problem the latest state carried, to tell when an answered one is over. */
  const had = useRef<PhoneError | undefined>(undefined);
  const take = useCallback((next: PhoneState): void => {
    const before = had.current;
    had.current = next.error;
    setState(next);
    setError((answered) => staleProblem(answered, before, next.error));
  }, []);
  useEffect(() => {
    const stop = window.cth.onPhoneChanged(take);
    void window.cth.phoneState().then(take);
    return stop;
  }, [take]);
  const act = useCallback(async (asked: Promise<PhoneAnswer>): Promise<boolean> => {
    const answer = await asked;
    take(answer.state);
    setError(answer.error ?? null);
    return !answer.error;
  }, [take]);
  const clear = useCallback(() => setError(null), []);
  return { state, act, problem: state && problemOf(error, state), clear };
}

export function Problem({ problem }: { problem: PhoneError | null }) {
  const { t } = useTranslation();
  if (!problem) return null;
  return <p role="alert" data-phone-error={problem} style={{ ...body, color: 'var(--cth-danger-700, #a4262c)' }}>{t(`settings.phone.error.${problem}`)}</p>;
}

export function Fingerprint({ print }: { print?: string }) {
  const { t } = useTranslation();
  if (!print) return null;
  return <p style={small}>{t('settings.phone.fingerprint')}<br /><span style={mono}>{print}</span></p>;
}

export function AddressForm({ state, addresses, onPick }: {
  state: PhoneState; addresses: PhoneAddress[]; onPick: (choice: TurnOnChoice) => void;
}) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<string | null>(null);
  const [name, setName] = useState(state.own?.name ?? '');
  const [chainFile, setChain] = useState('');
  const [keyFile, setKey] = useState('');
  const [drop, setDrop] = useState(false);
  const [asking, setAsking] = useState(false);
  const address = chosen ?? addresses.find((a) => a.current)?.address ?? addresses[0]?.address;
  const { own, half, changes, removes } = addressChoice(state, { address, name, chainFile, keyFile, drop });

  const use = (removePhones: boolean): void => {
    setAsking(false);
    if (address) onPick({ address, ...(own !== undefined ? { own } : {}), ...(removePhones ? { removePhones } : {}) });
  };

  const pick = async (set: (path: string) => void): Promise<void> => {
    const path = await window.cth.phonePickFile();
    if (path) set(path);
  };

  return (
    <div style={box}>
      {addresses.length === 0 && <p style={body}>{t('settings.phone.noAddress')}</p>}
      <div role="radiogroup" aria-label={t('settings.phone.step.address')} style={column}>
        {addresses.map((a) => (
          <label key={a.address} style={{ ...row, ...body }}>
            <input type="radio" name="phone-address" data-phone-address={a.address} checked={a.address === address} onChange={() => setChosen(a.address)} />
            <span style={mono}>{a.address}</span>
            <span style={small}>{a.name} · {a.vpn ? t('settings.phone.vpn') : t('settings.phone.lan')}</span>
          </label>
        ))}
      </div>
      {!addresses.some((a) => a.vpn) && (
        <p style={small}>
          {t('settings.phone.noVpn')}{' '}
          <button type="button" style={link} onClick={() => { void window.cth.openExternal(GUIDE); }}>{t('settings.phone.guide')}</button>
        </p>
      )}
      {state.own && (
        <>
          <p style={body}>{t('settings.phone.own.using', { name: state.own.name })}</p>
          <label style={{ ...row, ...body }}>
            <input type="checkbox" data-phone-drop checked={drop} onChange={(e) => setDrop(e.target.checked)} />
            {t('settings.phone.own.drop')}
          </label>
        </>
      )}
      {!drop && <Disclosure title={t('settings.phone.own.title')}>
        <p style={small}>{t('settings.phone.own.note')}</p>
        <label style={{ ...column, ...small }}>
          {t('settings.phone.own.name')}
          <input style={classicInput} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div style={row}>
          <PixelButton variant="secondary" size="sm" onClick={() => { void pick(setChain); }}>{t('settings.phone.own.chain')}</PixelButton>
          <span style={mono}>{chainFile}</span>
        </div>
        <div style={row}>
          <PixelButton variant="secondary" size="sm" onClick={() => { void pick(setKey); }}>{t('settings.phone.own.key')}</PixelButton>
          <span style={mono}>{keyFile}</span>
        </div>
      </Disclosure>}
      {half && <p data-phone-half style={body}>{t('settings.phone.own.half')}</p>}
      {changes && !asking && <p data-phone-change style={body}>{t('settings.phone.changeWarning')}</p>}
      {asking ? (
        <Confirm yes={t('settings.phone.useAddress')} onNo={() => setAsking(false)} onYes={() => use(true)}>{t('settings.phone.changeWarning')}</Confirm>
      ) : (
        <span data-phone-use>
          <PixelButton size="sm" disabled={!address || half} onClick={() => (removes ? setAsking(true) : use(false))}>{t('settings.phone.useAddress')}</PixelButton>
        </span>
      )}
    </div>
  );
}

export function ConfirmStep({ state, onPair, onDecline }: {
  state: PhoneState; onPair: (request: string, name: string) => void; onDecline: (request: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const { waiting } = state;
  const input = useRef<HTMLInputElement>(null);
  const request = waiting?.request;
  useEffect(() => { setName(''); input.current?.focus(); }, [request]);

  if (!waiting) return <div style={box}><p style={body}>{t('settings.phone.confirm.waiting')}</p></div>;
  const pair = (): void => { if (name.trim()) onPair(waiting.request, name); };
  return (
    <div style={box} data-phone-waiting>
      <p style={body}>{t('settings.phone.confirm.asks', { kind: t(`settings.phone.kind.${waiting.kind}`) })}</p>
      <span data-phone-check style={{ ...mono, fontSize: 28, letterSpacing: 4 }}>{waiting.check}</span>
      <p style={small}>{t('settings.phone.confirm.match')}</p>
      <label style={{ ...column, ...small }}>
        {t('settings.phone.confirm.name')}
        <input ref={input} data-phone-name style={classicInput} maxLength={40} value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingKey(e)) pair(); }} />
      </label>
      <div style={row}>
        <span data-phone-pair><PixelButton size="sm" disabled={!name.trim()} onClick={pair}>{t('settings.phone.confirm.pair')}</PixelButton></span>
        <PixelButton variant="secondary" size="sm" onClick={() => onDecline(waiting.request)}>{t('settings.phone.confirm.decline')}</PixelButton>
      </div>
    </div>
  );
}

