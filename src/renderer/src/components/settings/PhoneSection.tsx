/**
 * Settings → スマホ (design 4.1): one switch, four steps (address, trust, pair,
 * confirm), and the phones. Main does everything and says how things are
 * (`phone:state`, `phone:changed`); this only asks. The code and the QR pictures
 * reach the one window that has setup open.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isComposingKey } from '@shared/imeGuard';
import type { PhoneAddress, PhoneAnswer, PhoneError, PhoneRow, PhoneState, RecordRow, TurnOnChoice } from '@shared/phoneDesk';
import { PHONE_LIMITS } from '@shared/phone/limits';
import { inOneLine } from '@shared/showAction';
import type { Permission } from '@shared/phone/protocol';
import { PixelButton } from '../PixelButton';
import { settingsKit } from './classicChrome';
import { classicInput } from './classicBits';
import { Disclosure } from './primitives';
import { addressChoice, canTest, problemOf, showsCode, shownStep, staleProblem, STEP_AFTER_DECLINE, STEPS, type Step } from './phoneSteps';

/** The guide's part about NetBird (phone-15 writes it). */
const GUIDE = 'https://github.com/ginstrom/office-species/blob/main/docs/phone.md#netbird';

const body: CSSProperties = { fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)', margin: 0 };
const small: CSSProperties = { fontSize: 12, lineHeight: '17px', color: 'var(--cth-ink-500)', margin: 0 };
const column: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' };
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 };
const mono: CSSProperties = { fontFamily: 'var(--cth-font-mono, monospace)', fontSize: 12, overflowWrap: 'anywhere' };
const box: CSSProperties = { ...column, alignSelf: 'stretch', padding: 12, boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)' };
const link: CSSProperties = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline', ...small };

function Qr({ svg, label }: { svg: string; label: string }) {
  return <img data-phone-qr src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt={label} width={200} height={200} style={{ background: '#fff' }} />;
}

/** A question in place, before something that can't be taken back or that lets a phone do more. */
function Confirm({ children, yes, onYes, onNo }: { children: ReactNode; yes: string; onYes: () => void; onNo: () => void }) {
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

export function PhoneSection({ onShowKeepAwake }: { onShowKeepAwake: () => void }) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<PhoneState | null>(null);
  const [addresses, setAddresses] = useState<PhoneAddress[]>([]);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<PhoneError | null>(null);
  const [asking, setAsking] = useState<'removeAll' | null>(null);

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
    void window.cth.phoneAddresses().then(setAddresses);
    // Leaving the settings ends the code and closes the setup page.
    return () => {
      stop();
      void window.cth.phoneSetup(false);
    };
  }, [take]);

  const act = useCallback(async (asked: Promise<PhoneAnswer>): Promise<boolean> => {
    const answer = await asked;
    take(answer.state);
    setError(answer.error ?? null);
    return !answer.error;
  }, [take]);

  const on = state?.on === true;
  const waiting = state?.waiting ?? null;
  const shown = shownStep(step, waiting);
  const codeShows = showsCode(shown);

  useEffect(() => {
    if (on && !codeShows) void window.cth.phoneCode(false).then((answer) => take(answer.state));
  }, [on, codeShows, take]);

  useEffect(() => {
    if (!on) return;
    if (step === 'trust') void act(window.cth.phoneSetup(true));
    if (step === 'pair') void act(window.cth.phoneCode(true));
  }, [step, on, act]);

  if (!state) return null;

  const go = (next: Step | null): void => {
    setError(null);
    if (next === 'address') {
      void window.cth.phoneAddresses().then(setAddresses);
      void act(window.cth.phoneSetup(false));
    }
    setStep(next);
  };

  const flip = (): void => {
    if (on) {
      setStep(null);
      void act(window.cth.phoneTurnOff());
    } else go(step ? null : 'address');
  };

  const problem = problemOf(error, state);
  const approves = state.phones.some((phone) => phone.can.includes('approve'));
  const unsealed = state.sealing === 'no-sealing';
  const switched = on || step !== null;

  return (
    <div data-phone-section data-phone-status={state.status} style={{ ...column, gap: 14 }}>
      <div style={{ ...row, justifyContent: 'space-between', alignSelf: 'stretch' }}>
        <div style={{ ...column, gap: 2 }}>
          <div style={settingsKit.sectionHeadFlush}>{t('settings.phone.title')}</div>
          <p style={small}>{t('settings.phone.intro')}</p>
        </div>
        {!state.floor && (
          <span data-phone-switch>
            <PixelButton variant={switched ? 'primary' : 'secondary'} size="sm" onClick={flip}>
              {switched ? t('common.on') : t('common.off')}
            </PixelButton>
          </span>
        )}
      </div>
      {state.floor && <p style={body}>{t('settings.phone.error.floor')}</p>}
      {!state.floor && (
        <p style={small}>
          {t('settings.phone.asleep')}{' '}
          <button type="button" style={link} onClick={onShowKeepAwake}>{t('settings.phone.keepAwake')}</button>
        </p>
      )}
      {problem && <p role="alert" data-phone-error={problem} {...(problem === 'no-sealing' ? { 'data-phone-unsealed': true } : {})} style={{ ...body, color: 'var(--cth-danger-700, #a4262c)' }}>{t(`settings.phone.error.${problem}`)}</p>}
      {on && state.status === 'on' && state.url && <p style={small}>{t('settings.phone.listening')} <span style={mono} data-phone-url>{state.url}</span></p>}
      {on && state.status === 'waiting-for-address' && <p style={body}>{t('settings.phone.waitingForAddress', { address: state.address })}</p>}

      {switched && unsealed && problem !== 'no-sealing' && <p data-phone-unsealed style={body}>{t('settings.phone.error.no-sealing')}</p>}

      {switched && !unsealed && !state.floor && (
        <>
          <nav aria-label={t('settings.phone.stepsLabel')} style={row}>
            {STEPS.map((id, i) => (
              <button key={id} type="button" data-phone-step={id} aria-current={shown === id ? 'step' : undefined}
                disabled={id !== 'address' && !on} onClick={() => go(id)} style={settingsKit.chip(shown === id)}>
                {i + 1}. {t(`settings.phone.step.${id}`)}
              </button>
            ))}
          </nav>
          {shown === 'address' && <AddressStep state={state} addresses={addresses} onPick={async (choice) => {
            if (await act(window.cth.phoneTurnOn(choice))) setStep('trust');
          }} />}
          {shown === 'trust' && on && <TrustStep state={state} act={act} next={() => go('pair')} />}
          {shown === 'pair' && on && <PairStep state={state} act={act} />}
          {shown === 'confirm' && on && <ConfirmStep state={state}
            onPair={async (request, name) => { if (await act(window.cth.phoneConfirm(request, name))) setStep(null); }}
            onDecline={async (request) => {
              setStep(STEP_AFTER_DECLINE);
              await act(window.cth.phoneDecline(request));
            }} />}
        </>
      )}

      {state.phones.length > 0 && (
        <div style={{ ...column, alignSelf: 'stretch' }}>
          <div style={settingsKit.sectionHeadTight}>{t('settings.phone.phones')}</div>
          {state.phones.map((phone) => <Phone key={phone.id} phone={phone} on={on} test={state.test} act={act} lang={i18n.language} />)}
        </div>
      )}

      {on && approves && (
        <div style={{ ...column, gap: 2 }}>
          <label style={{ ...row, ...body }}>
            <input type="checkbox" data-phone-always checked={state.always} onChange={(e) => { void act(window.cth.phoneAlways(e.target.checked)); }} />
            {t('settings.phone.always')}
          </label>
          <p style={small}>{t('settings.phone.alwaysNote', { button: t('phone.approval.card.terminal') })}</p>
        </div>
      )}
      {on && state.approvalsAtDesk && <p style={small} data-phone-at-desk>{t('settings.phone.approvalsAtDesk')}{approves && ` ${t('settings.phone.approvalsAtDeskStill')}`}</p>}
      {!state.floor && <Record lang={i18n.language} />}

      {!state.floor && (on || state.address || state.phones.length > 0) && (asking === 'removeAll' ? (
        <Confirm yes={t('settings.phone.removeAll')} onNo={() => setAsking(null)} onYes={() => { setAsking(null); setStep(null); void act(window.cth.phoneRemoveAll()); }}>
          {t('settings.phone.removeAllAsk')}
        </Confirm>
      ) : (
        <PixelButton variant="secondary" size="sm" onClick={() => setAsking('removeAll')}>{t('settings.phone.removeAll')}</PixelButton>
      ))}
    </div>
  );
}

/** What phones have asked for (design 4.6), read when it is opened. */
function Record({ lang }: { lang: string }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<RecordRow[] | null>(null);
  const load = (): void => { void window.cth.phoneRecord().then(setRows); };
  return (
    <div style={{ ...column, alignSelf: 'stretch' }} data-phone-record>
      <PixelButton variant="secondary" size="sm" onClick={() => (rows ? setRows(null) : load())}>
        {t('settings.phone.record.title')}
      </PixelButton>
      {rows?.length === 0 && <p style={small}>{t('settings.phone.record.none')}</p>}
      {!!rows?.length && (
        <ul style={{ ...column, gap: 4, margin: 0, padding: 0, listStyle: 'none', alignSelf: 'stretch', maxHeight: 240, overflow: 'auto' }}>
          {rows.map((r, i) => (
            <li key={`${r.at} ${i}`} data-phone-command={r.a} data-phone-stage={r.stage} style={small}>
              {new Date(r.at).toLocaleString(lang)} · {r.name} · {t(`settings.phone.record.what.${r.a}`)}
              {r.on ? ` · ${r.on}` : ''}
              {/* An approval: the tool, what was said, and the digest of what was shown. Never the action. */}
              {r.tool ? ` · ${inOneLine(r.tool)}` : ''}
              {r.decision ? ` · ${t(`phone.approval.${r.decision}`)}` : ''}
              {' · '}{t(`settings.phone.record.stage.${r.stage}`)}
              {r.reason ? ` (${t(`settings.phone.record.reason.${r.reason}`)})` : ''}
              {r.digest ? <code style={{ display: 'block', overflowWrap: 'anywhere' }}>{r.digest}</code> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AddressStep({ state, addresses, onPick }: {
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

type Act = (asked: Promise<PhoneAnswer>) => Promise<boolean>;

function Fingerprint({ print }: { print?: string }) {
  const { t } = useTranslation();
  if (!print) return null;
  return <p style={small}>{t('settings.phone.fingerprint')}<br /><span style={mono}>{print}</span></p>;
}

function TrustStep({ state, act, next }: { state: PhoneState; act: Act; next: () => void }) {
  const { t } = useTranslation();
  return (
    <div style={box}>
      {state.own ? (
        <p style={body}>{t('settings.phone.trust.own', { name: state.own.name })}</p>
      ) : state.vpn ? (
        <>
          <p style={body}>{t('settings.phone.trust.scan')}</p>
          {state.setup ? (
            <>
              <Qr svg={state.setup.qr} label={t('settings.phone.trust.qr')} />
              <span style={mono}>{state.setup.url}</span>
              {state.setup.movedTo && <p style={small}>{t('settings.phone.trust.moved', { usual: PHONE_LIMITS.setupPort, port: state.setup.movedTo })}</p>}
            </>
          ) : (
            <PixelButton variant="secondary" size="sm" onClick={() => { void act(window.cth.phoneSetup(true)); }}>{t('settings.phone.trust.show')}</PixelButton>
          )}
        </>
      ) : (
        <>
          <p style={body}>{t('settings.phone.trust.file')}</p>
          <div style={row}>
            <PixelButton variant="secondary" size="sm" onClick={() => { void act(window.cth.phoneSaveRoot('ios')); }}>{t('settings.phone.trust.saveIos')}</PixelButton>
            <PixelButton variant="secondary" size="sm" onClick={() => { void act(window.cth.phoneSaveRoot('android')); }}>{t('settings.phone.trust.saveAndroid')}</PixelButton>
          </div>
        </>
      )}
      <Fingerprint print={state.fingerprint} />
      <PixelButton size="sm" onClick={next}>{t('common.next')}</PixelButton>
    </div>
  );
}

function PairStep({ state, act }: { state: PhoneState; act: Act }) {
  const { t } = useTranslation();
  return (
    <div style={box}>
      <p style={body}>{t('settings.phone.pair.scan')}</p>
      {state.code && (
        <>
          <Qr svg={state.code.qr} label={t('settings.phone.pair.qr')} />
          <p style={small}>{t('settings.phone.pair.digits')}</p>
          <span data-phone-code style={{ ...mono, fontSize: 24, letterSpacing: 2 }}>{state.code.code.slice(0, 4)} {state.code.code.slice(4)}</span>
          <p style={small}>{t('settings.phone.pair.renews')}</p>
        </>
      )}
      <PixelButton variant="secondary" size="sm" onClick={() => { void act(window.cth.phoneCode(true)); }}>{t('settings.phone.pair.newCode')}</PixelButton>
      <Fingerprint print={state.fingerprint} />
    </div>
  );
}

function ConfirmStep({ state, onPair, onDecline }: {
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

function Phone({ phone, on, test, act, lang }: { phone: PhoneRow; on: boolean; test: PhoneState['test']; act: Act; lang: string }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState<Permission | 'remove' | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const has = (p: Permission): boolean => phone.can.includes(p);
  // What was being asked about no longer holds once the permissions change.
  const can = phone.can.join();
  useEffect(() => { setAsking((was) => (was === 'remove' ? was : null)); }, [can]);
  const last = phone.connected ? t('settings.phone.row.connected')
    : phone.lastSeen ? t('settings.phone.row.lastSeen', { time: new Date(phone.lastSeen).toLocaleString(lang) }) : t('settings.phone.row.never');
  const alerts = phone.alerts.stopped ? 'alertsStopped' : phone.alerts.kinds.length ? 'alertsOn' : 'alertsOff';

  const permit = (p: Permission, give: boolean): void => {
    // Taking away holds at once. Giving asks first.
    if (give) return setAsking(p);
    void act(window.cth.phonePermit(phone.id, p === 'command' ? [] : ['command']));
  };
  const rename = (): void => {
    if (renaming?.trim()) void act(window.cth.phoneRename(phone.id, renaming));
    setRenaming(null);
  };

  return (
    <div style={box} data-phone-row>
      <div style={{ ...row, justifyContent: 'space-between', alignSelf: 'stretch' }}>
        {renaming === null ? (
          <strong style={body}>{phone.name}</strong>
        ) : (
          <input autoFocus aria-label={t('settings.phone.confirm.name')} style={{ ...classicInput, maxWidth: 240 }} maxLength={40} value={renaming}
            onChange={(e) => setRenaming(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingKey(e)) rename(); }} />
        )}
        <div style={row}>
          <PixelButton variant="secondary" size="sm" onClick={() => (renaming === null ? setRenaming(phone.name) : rename())}>
            {renaming === null ? t('settings.phone.row.rename') : t('common.save')}
          </PixelButton>
          <span data-phone-remove><PixelButton variant="secondary" size="sm" onClick={() => setAsking('remove')}>{t('settings.phone.row.remove')}</PixelButton></span>
        </div>
      </div>
      <p style={small}>{t(`settings.phone.kind.${phone.kind}`)} · {last} · {t(`settings.phone.row.${alerts}`)}</p>
      <label style={{ ...row, ...body }}>
        <input type="checkbox" checked={has('command')} onChange={(e) => permit('command', e.target.checked)} />
        {t('settings.phone.permission.command')}
      </label>
      <label style={{ ...row, ...body }}>
        <input type="checkbox" checked={has('approve')} disabled={!has('command')} onChange={(e) => permit('approve', e.target.checked)} />
        {t('settings.phone.permission.approve')}
      </label>
      {canTest(phone, on) && <TestAlert id={phone.id} test={test} act={act} />}
      {asking === 'remove' && (
        <Confirm yes={t('settings.phone.row.remove')} onNo={() => setAsking(null)} onYes={() => { setAsking(null); void act(window.cth.phoneRemove(phone.id)); }}>
          {t('settings.phone.row.removeAsk', { name: phone.name })}
        </Confirm>
      )}
      {asking !== null && asking !== 'remove' && (
        <Confirm yes={t('settings.phone.permission.allow')} onNo={() => setAsking(null)} onYes={() => {
          setAsking(null);
          void act(window.cth.phonePermit(phone.id, asking === 'approve' ? ['command', 'approve'] : ['command']));
        }}>
          {t(asking === 'approve' ? 'settings.phone.permission.approveAsk' : 'settings.phone.permission.commandAsk', { name: phone.name })}
        </Confirm>
      )}
    </div>
  );
}

/** An alert on request, to see that they arrive. One at a time, for all the phones. */
function TestAlert({ id, test, act }: { id: string; test: PhoneState['test']; act: Act }) {
  const { t } = useTranslation();
  const mine = test?.phone === id ? test.state : null;
  return (
    <div style={{ ...column, gap: 4 }}>
      <span data-phone-test>
        <PixelButton variant="secondary" size="sm" disabled={test?.state === 'waiting'} onClick={() => { void act(window.cth.phoneTestAlert(id)); }}>
          {t('settings.phone.test.send')}
        </PixelButton>
      </span>
      <p role="status" data-phone-test-state={mine ?? 'none'} style={small}>{t(`settings.phone.test.${mine ?? 'hint'}`)}</p>
    </div>
  );
}
