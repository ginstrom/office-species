/**
 * The guided phone setup (docs/designs/phone-setup.md): one step on each screen,
 * from nothing to a phone that has been seen to work. It moves on by itself when
 * main sees the phone do something, and there is always a button as well.
 * Which screen comes next is decided in guideSteps.ts.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { GuideStep, PhoneGuide as Place, PhoneNetwork, PhoneRow, PhoneState, TurnOnChoice } from '@shared/phoneDesk';
import { PHONE_LIMITS } from '@shared/phone/limits';
import { PICTURES } from '@shared/phone/pictures';
import type { Permission } from '@shared/phone/protocol';
import type { StepId } from '@shared/phone/trust';
import type { HarnessConfig } from '@/store/config';
import { PixelButton } from '../PixelButton';
import { settingsKit } from '../settings/classicChrome';
import { ClassicSheet, CloseButton, ToneDot } from '../settings/classicBits';
import { Disclosure } from '../settings/primitives';
import { AddressForm, body, box, column, Confirm, ConfirmStep, Fingerprint, link, mono, Problem, Qr, row, small, usePhone, type Act } from './parts';
import { after, before, partsFor, placeOf, portsOf, readGuide, shownPart, stepOf, stepsFor, troubleAt, type Part } from './guideSteps';

const LOOK_MS = 2000;
const LINKS = {
  mac: 'https://docs.netbird.io/get-started/install/macos',
  linux: 'https://docs.netbird.io/get-started/install/linux',
  ios: 'https://apps.apple.com/app/netbird-p2p-vpn/id6469329339',
  android: 'https://play.google.com/store/apps/details?id=io.netbird.client',
  dashboard: 'https://app.netbird.io/',
  rules: 'https://docs.netbird.io/manage/access-control/manage-network-access'
};
/** To type into a terminal. The same in every language. */
const COMMANDS = {
  connect: 'netbird up',
  firewall: ['sudo', 'ufw', 'allow', `${PHONE_LIMITS.setupPort - 1}:${PHONE_LIMITS.setupPort}/tcp`].join(' ')
};
const linux = window.cth.platform === 'linux';
const open = (url: string): void => { void window.cth.openExternal(url); };

/** Milliseconds since `key` last changed, counted while shown. */
function useWaited(key: string): number {
  const [now, setNow] = useState(() => Date.now());
  const from = useRef({ key, at: now });
  if (from.current.key !== key) from.current = { key, at: Date.now() };
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, now - from.current.at);
}

export function PhoneGuide({ config, onClose, onShowKeepAwake }: { config: HarnessConfig; onClose: () => void; onShowKeepAwake: () => void }) {
  const { t } = useTranslation();
  const { state, act, problem, clear } = usePhone();
  const [network, setNetwork] = useState<PhoneNetwork | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const saved = useRef(config.phoneGuide);
  /** NetBird's address, once it was tried: a refusal is shown and not tried again. */
  const tried = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const look = useCallback(async (): Promise<PhoneNetwork> => {
    const found = await window.cth.phoneNetwork();
    setNetwork(found);
    return found;
  }, []);
  // Leaving ends the code and closes the setup page. The place is kept.
  useEffect(() => {
    void look();
    return () => { void window.cth.phoneSetup(false); };
  }, [look]);
  useEffect(() => {
    if (state && !place) setPlace(placeOf(readGuide(saved.current), state));
  }, [state, place]);

  const step = place?.step;
  useEffect(() => { heading.current?.focus(); }, [step]);

  const go = useCallback((next: Place): void => {
    setPlace(next);
    setChanging(false);
    clear();
    void window.cth.updateConfig({ phoneGuide: next });
  }, [clear]);

  /** Turns phone access on at an address, and goes on if that worked. */
  const use = useCallback(async (choice: TurnOnChoice, kind: Place['kind']): Promise<void> => {
    setBusy(true);
    try {
      const asked = window.cth.phoneTurnOn(choice);
      if (await act(asked)) go({ kind, step: (await asked).state.own ? 'pair' : 'certificate' });
    } finally {
      setBusy(false);
    }
  }, [act, go]);

  const on = state?.on === true;
  const kind = place?.kind;
  // While its screen is open, NetBird is looked for, and its address is taken without asking.
  useEffect(() => {
    if (step !== 'network' || on) return;
    let over = false;
    const check = async (): Promise<void> => {
      const { netbird } = await look();
      if (over || netbird.state !== 'connected' || tried.current === netbird.address) return;
      tried.current = netbird.address;
      await use({ address: netbird.address }, kind);
    };
    void check();
    const timer = setInterval(() => void check(), LOOK_MS);
    return () => {
      over = true;
      clearInterval(timer);
    };
  }, [step, on, kind, look, use]);

  // A saved place can stop being true: access turned off, or the phone removed, from somewhere else.
  useEffect(() => {
    if (!state || !place || busy) return;
    const real = placeOf(place, state);
    if (real.step !== place.step) go(real);
  }, [state, place, busy, go]);

  if (!state || !place) return null;

  const netbird = network?.netbird ?? null;
  const steps = stepsFor(state, netbird);
  // The network's screen is gone from the list once access is on, so it is counted only while it shows.
  const count = Math.max(steps.length, steps.indexOf(place.step) + 1);
  const next = (more: Partial<Place> = {}): void => go({ ...place, ...more, step: after({ ...place, ...more }, state, netbird) });
  const previous = before(place, state, netbird);
  const phone = state.phones.find((p) => p.id === place.phone);
  const waiting = state.waiting !== null && (step === 'certificate' || step === 'pair');
  const finish = (): void => {
    void window.cth.updateConfig({ phoneGuide: null });
    onClose();
  };

  const confirm = async (request: string, name: string): Promise<void> => {
    const asked = window.cth.phoneConfirm(request, name);
    if (!await act(asked)) return;
    const newest = [...(await asked).state.phones].sort((a, b) => b.pairedAt - a.pairedAt)[0];
    if (newest) go({ ...place, step: 'permissions', phone: newest.id });
  };

  const title = t(`phoneSetup.step.${waiting ? 'pair' : place.step}`);
  return (
    <ClassicSheet onClose={onClose} width={620} title={t('phoneSetup.title')}>
      <div data-phone-guide={waiting ? 'confirm' : place.step} style={{ ...column, gap: 0, alignItems: 'stretch', minHeight: 0 }}>
        <div style={{ ...row, flexWrap: 'nowrap', justifyContent: 'space-between', padding: '14px 20px 0' }}>
          <span style={small}>{t('phoneSetup.progress', { step: steps.indexOf(place.step) + 1, count })}</span>
          <CloseButton onClick={onClose} title={t('phoneSetup.close')} />
        </div>
        <div style={{ ...column, gap: 14, alignItems: 'stretch', padding: '4px 20px 20px', overflowY: 'auto', minHeight: 0 }}>
          <h2 ref={heading} tabIndex={-1} style={{ ...body, fontSize: 18, lineHeight: '26px', fontWeight: 700, outline: 'none' }}>{title}</h2>
          <Problem problem={problem} />
          {state.sealing === 'no-sealing' && problem !== 'no-sealing' && <Problem problem="no-sealing" />}
          {on && state.status === 'waiting-for-address' && <p role="status" style={body}>{t('settings.phone.waitingForAddress', { address: state.address })}</p>}

          {state.sealing === 'no-sealing' ? null : waiting ? (
            <ConfirmStep state={state} onPair={(request, name) => { void confirm(request, name); }}
              onDecline={(request) => { void act(window.cth.phoneDecline(request)); }} />
          ) : changing ? (
            <AddressForm state={state} addresses={network?.addresses ?? []} onPick={(choice) => { void use(choice, kind); }} />
          ) : step === 'phone' ? (
            <PhoneStep on={on} onPick={(picked) => next({ kind: picked })} />
          ) : step === 'network' && kind ? (
            <NetworkStep state={state} network={network} kind={kind} busy={busy} onPick={(choice) => { void use(choice, kind); }} />
          ) : (step === 'certificate' || step === 'pair') && kind ? (
            <>
              {on && state.address && (
                <p style={small} data-phone-using>
                  {t(netbird?.state === 'connected' && netbird.address === state.address ? 'phoneSetup.usingNetBird' : 'phoneSetup.using')}{' '}
                  <span style={mono}>{state.address}</span>{' '}
                  <button type="button" style={link} onClick={() => { void look().then(() => setChanging(true)); }}>{t('phoneSetup.change')}</button>
                </p>
              )}
              <ConnectStep state={state} act={act} kind={kind} pairing={step === 'pair'} toPair={() => next()} />
            </>
          ) : step === 'permissions' && phone ? (
            <PermissionsStep phone={phone} onChoose={async (can) => { if (await act(window.cth.phonePermit(phone.id, can))) next(); }} />
          ) : step === 'alerts' && phone ? (
            <AlertsStep state={state} phone={phone} act={act} next={() => next()} />
          ) : step === 'limit' && phone ? (
            <LimitStep state={state} phone={phone} next={() => next()} />
          ) : step === 'done' && phone ? (
            <DoneStep phone={phone} onShowKeepAwake={onShowKeepAwake} />
          ) : null}
        </div>
        <div style={{ ...row, justifyContent: 'space-between', padding: '12px 20px', borderTop: '1px solid var(--cth-ink-300)' }}>
          {changing || (previous && !waiting) ? (
            <span data-phone-guide-back>
              <PixelButton variant="secondary" size="sm" onClick={() => (changing ? setChanging(false) : go({ ...place, step: previous as GuideStep }))}>{t('common.back')}</PixelButton>
            </span>
          ) : <span />}
          {step === 'done' ? <span data-phone-guide-finish><PixelButton size="sm" onClick={finish}>{t('common.finish')}</PixelButton></span>
            : <PixelButton variant="secondary" size="sm" onClick={onClose}>{t('phoneSetup.later')}</PixelButton>}
        </div>
      </div>
    </ClassicSheet>
  );
}

const half: CSSProperties = { ...box, flex: '1 1 240px', gap: 10 };

/** What to do on one of the two. */
function Half({ on, children }: { on: 'computer' | 'phone'; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <section style={half} aria-label={t(`phoneSetup.on.${on}`)}>
      <div style={settingsKit.sectionHeadTight}>{t(`phoneSetup.on.${on}`)}</div>
      {children}
    </section>
  );
}

function Halves({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'stretch' }}>{children}</div>;
}

function PhoneStep({ on, onPick }: { on: boolean; onPick: (kind: 'ios' | 'android') => void }) {
  const { t } = useTranslation();
  return (
    <>
      <p style={body}>{t('phoneSetup.phone.intro')}</p>
      <div style={row}>
        {(['ios', 'android'] as const).map((kind) => (
          <span key={kind} data-phone-kind={kind}><PixelButton size="lg" onClick={() => onPick(kind)}>{t(`settings.phone.kind.${kind}`)}</PixelButton></span>
        ))}
      </div>
      {!on && <p style={small}>{t('phoneSetup.phone.turnsOn')}</p>}
      <p style={small}>{t('phoneSetup.phone.keeps')}</p>
    </>
  );
}

function Command({ line }: { line: string }) {
  const { t } = useTranslation();
  return (
    <div style={row}>
      <code style={mono}>{line}</code>
      <PixelButton variant="secondary" size="sm" onClick={() => { void navigator.clipboard.writeText(line); }}>{t('common.copy')}</PixelButton>
    </div>
  );
}

/** A QR code for a page that is not the office's. Drawn here, so nothing is asked of main or the internet. */
function LinkQr({ url, label }: { url: string; label: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let over = false;
    void import('qrcode').then(({ default: qr }) => qr.toString(url, { type: 'svg', margin: 2 })).then((drawn) => { if (!over) setSvg(drawn); });
    return () => { over = true; };
  }, [url]);
  return svg ? <Qr svg={svg} label={label} size={140} /> : null;
}

function NetworkStep({ state, network, kind, busy, onPick }: {
  state: PhoneState; network: PhoneNetwork | null; kind: 'ios' | 'android'; busy: boolean; onPick: (choice: TurnOnChoice) => void;
}) {
  const { t } = useTranslation();
  if (!network || busy) return <p role="status" style={body}>{t('phoneSetup.network.looking')}</p>;
  const there = network.netbird.state !== 'missing';
  return (
    <>
      <p style={body}>{t('phoneSetup.network.intro')}</p>
      <Halves>
        <Half on="computer">
          <p style={body} data-phone-netbird={network.netbird.state}><ToneDot tone={there ? 'success' : 'waiting'} /> {t(there ? 'phoneSetup.network.installed' : 'phoneSetup.network.install')}</p>
          {!there && <PixelButton size="sm" onClick={() => open(linux ? LINKS.linux : LINKS.mac)}>{t('phoneSetup.network.get')}</PixelButton>}
          <p style={body}>{t(linux ? 'phoneSetup.network.connectLinux' : 'phoneSetup.network.connect')}</p>
          {linux && <Command line={COMMANDS.connect} />}
        </Half>
        <Half on="phone">
          <p style={body}>{t('phoneSetup.network.phone')}</p>
          <LinkQr url={LINKS[kind]} label={t('phoneSetup.network.store')} />
          <p style={body}>{t('phoneSetup.network.phoneConnect')}</p>
        </Half>
      </Halves>
      <p role="status" style={small}>{t('phoneSetup.network.waiting')}</p>
      <Disclosure title={t('phoneSetup.network.other')} dataAttr="phone-other">
        <p style={small}>{t('phoneSetup.network.otherNote')}</p>
        <AddressForm state={state} addresses={network.addresses} onPick={onPick} />
      </Disclosure>
    </>
  );
}

/** The phone's own screen, drawn, with the row to look for. */
function Picture({ id }: { id: StepId | null }) {
  const { t } = useTranslation();
  const picture = id && PICTURES[id];
  if (!picture) return null;
  const line: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, minHeight: 28, padding: '4px 8px', fontSize: 11, lineHeight: '14px' };
  return (
    <div aria-hidden data-phone-picture={id} style={{ width: 190, padding: 8, borderRadius: 14, background: '#f2f2f7', color: '#1c1c1e', border: '3px solid #1c1c1e' }}>
      {picture.title && <div style={{ fontSize: 11, fontWeight: 700, textAlign: 'center', padding: '2px 0 6px' }}>{t(`native.phone.labels.${picture.title}`)}</div>}
      <div style={{ background: '#fff', borderRadius: 8, overflow: 'hidden' }}>
        {picture.rows.map((r, i) => (
          <div key={i} style={{ ...line, ...(i ? { borderTop: '1px solid #e3e3e8' } : {}), ...(r ? { background: '#fff3c4', fontWeight: 700 } : {}) }}>
            {r ? t(`native.phone.labels.${r.label}`) : <span style={{ width: `${50 + (i * 17) % 35}%`, height: 7, borderRadius: 4, background: '#d9d9de' }} />}
            {r?.mark === 'on' && <span style={{ width: 26, height: 16, borderRadius: 8, background: '#34c759', display: 'flex', justifyContent: 'flex-end', padding: 2, boxSizing: 'border-box', flexShrink: 0 }}><span style={{ width: 12, height: 12, borderRadius: 6, background: '#fff' }} /></span>}
            {r?.mark === 'tap' && <span>›</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function SetupQr({ state, act }: { state: PhoneState; act: Act }) {
  const { t } = useTranslation();
  if (!state.setup) return <PixelButton variant="secondary" size="sm" onClick={() => { void act(window.cth.phoneSetup(true)); }}>{t('settings.phone.trust.show')}</PixelButton>;
  return (
    <>
      <Qr svg={state.setup.qr} label={t('settings.phone.trust.qr')} />
      <span style={mono} data-phone-setup-url>{state.setup.url}</span>
      {state.setup.movedTo && <p style={small}>{t('settings.phone.trust.moved', { usual: PHONE_LIMITS.setupPort, port: state.setup.movedTo })}</p>}
    </>
  );
}

function CodeQr({ state, act }: { state: PhoneState; act: Act }) {
  const { t } = useTranslation();
  return (
    <>
      {state.code && (
        <>
          <Qr svg={state.code.qr} label={t('settings.phone.pair.qr')} />
          <p style={small}>{t('settings.phone.pair.digits')}</p>
          <span data-phone-code style={{ ...mono, fontSize: 24, letterSpacing: 2 }}>{state.code.code.slice(0, 4)} {state.code.code.slice(4)}</span>
        </>
      )}
      <PixelButton variant="secondary" size="sm" onClick={() => { void act(window.cth.phoneCode(true)); }}>{t('settings.phone.pair.newCode')}</PixelButton>
    </>
  );
}

/** The phone doesn't get here: the network, most often. */
function NotOpened() {
  const { t } = useTranslation();
  return (
    <div role="status" data-phone-trouble="not-opened" style={box}>
      <p style={body}>{t('phoneSetup.trouble.notOpened')}</p>
      {linux && <><p style={small}>{t('phoneSetup.trouble.firewall')}</p><Command line={COMMANDS.firewall} /></>}
    </div>
  );
}

/**
 * The certificate and the code. One component for both, because the QR code that
 * shows whether the phone trusts the certificate is the one it pairs with: it
 * must not be replaced in between.
 */
function ConnectStep({ state, act, kind, pairing, toPair }: { state: PhoneState; act: Act; kind: 'ios' | 'android'; pairing: boolean; toPair: () => void }) {
  const { t } = useTranslation();
  const { signals, vpn } = state;
  const parts = partsFor(kind, vpn);
  const [at, setAt] = useState<Part>(parts[0]);
  const part = shownPart(kind, vpn, parts.includes(at) ? at : parts[0], signals);
  const showsCode = pairing || part === 'check';
  const waited = useWaited(`${pairing} ${part} ${state.setup?.url ?? ''}`);
  const reached = useRef<number | null>(null);
  if (!signals.includes('reached')) reached.current = null;
  else reached.current ??= Date.now();
  const trouble = pairing ? null : troubleAt(part, signals, waited, reached.current === null ? null : Date.now() - reached.current);

  // Asked for once, when it is first needed. A code that is showing may be in the phone's hands already.
  useEffect(() => {
    void act(showsCode ? window.cth.phoneCode(true) : window.cth.phoneCode(false));
  }, [showsCode, act]);
  const needsPage = !pairing && vpn;
  useEffect(() => { if (needsPage) void act(window.cth.phoneSetup(true)); }, [needsPage, act]);
  const trusted = signals.includes('trusted');
  useEffect(() => { if (!pairing && trusted) toPair(); }, [pairing, trusted]); // eslint-disable-line react-hooks/exhaustive-deps

  if (pairing) {
    return (
      <>
        <Halves>
          <Half on="phone">
            {kind === 'ios' ? (
              <>
                <p style={body}>{t('native.phone.steps.ios.home')}</p>
                <Picture id="ios.home" />
                <p style={body}>{t('native.phone.steps.ios.open')}</p>
                <p style={body}>{t('native.phone.steps.ios.scan')}</p>
              </>
            ) : <p style={body}>{t('phoneSetup.pair.android')}</p>}
          </Half>
          <Half on="computer"><CodeQr state={state} act={act} /></Half>
        </Halves>
        <p role="status" style={small}>{t('phoneSetup.pair.waiting')}</p>
        <TrustHelp kind={kind} />
      </>
    );
  }

  const index = parts.indexOf(part);
  const id = stepOf(kind, part);
  return (
    <div data-phone-part={part} style={{ ...column, gap: 14, alignItems: 'stretch' }}>
      <p style={small}>{t('phoneSetup.certificate.why')}</p>
      <ol aria-label={t('phoneSetup.certificate.parts')} style={{ ...row, margin: 0, padding: 0, listStyle: 'none' }}>
        {parts.map((p, i) => (
          <li key={p} aria-current={p === part ? 'step' : undefined} style={{ ...small, ...(p === part ? { color: 'var(--cth-ink-900)', fontWeight: 700 } : {}) }}>
            {i < index ? '✓ ' : `${i + 1}. `}{t(`phoneSetup.certificate.part.${p}`)}
          </li>
        ))}
      </ol>
      <Halves>
        <Half on="phone">
          {part === 'scan' && <p style={body}>{t('phoneSetup.certificate.scan')}</p>}
          {part === 'file' && <p style={body}>{t('phoneSetup.certificate.fileOpen')}</p>}
          {part === 'check' && <p style={body}>{t(kind === 'ios' ? 'phoneSetup.certificate.checkIos' : 'phoneSetup.certificate.checkAndroid')}</p>}
          {part === 'install' && kind === 'android' && <p style={small}>{t('native.phone.steps.android.warning')}</p>}
          {id && <p style={body}>{t(`native.phone.steps.${id}`)}</p>}
          <Picture id={id} />
        </Half>
        <Half on="computer">
          {(part === 'scan' || part === 'download') && <SetupQr state={state} act={act} />}
          {part === 'file' && (
            <>
              <p style={body}>{t('settings.phone.trust.file')}</p>
              <span data-phone-save><PixelButton size="sm" onClick={() => { void act(window.cth.phoneSaveRoot(kind)); }}>{t(kind === 'ios' ? 'settings.phone.trust.saveIos' : 'settings.phone.trust.saveAndroid')}</PixelButton></span>
            </>
          )}
          {(part === 'install' || part === 'trust') && (
            <>
              <p style={body}>{t('phoneSetup.certificate.compare')}</p>
              <Fingerprint print={state.fingerprint} />
              {vpn && <Disclosure title={t('settings.phone.trust.show')}><SetupQr state={state} act={act} /></Disclosure>}
            </>
          )}
          {part === 'check' && <CodeQr state={state} act={act} />}
        </Half>
      </Halves>
      {trouble === 'not-opened' && <NotOpened />}
      {trouble === 'not-trusted' && (
        <div role="status" data-phone-trouble="not-trusted" style={box}>
          <p style={body}>{t(kind === 'ios' ? 'phoneSetup.trouble.trustIos' : 'phoneSetup.trouble.trustAndroid')}</p>
          <PixelButton variant="secondary" size="sm" onClick={() => setAt(kind === 'ios' ? 'trust' : 'install')}>{t('phoneSetup.trouble.showStep')}</PixelButton>
        </div>
      )}
      <div style={row}>
        <span data-phone-part-next>
          <PixelButton size="sm" onClick={() => (part === 'check' ? toPair() : setAt(parts[index + 1]))}>
            {t(part === 'check' ? 'phoneSetup.certificate.opened' : 'phoneSetup.certificate.did')}
          </PixelButton>
        </span>
        {(part === 'scan' || part === 'download' || part === 'check') && <span role="status" style={small}>{t('phoneSetup.byItself')}</span>}
      </div>
    </div>
  );
}

function TrustHelp({ kind }: { kind: 'ios' | 'android' }) {
  const { t } = useTranslation();
  return (
    <Disclosure title={t('phoneSetup.trouble.title')} dataAttr="phone-help">
      <p style={small}>{t('phoneSetup.trouble.notOpened')}</p>
      <p style={small}>{t(kind === 'ios' ? 'phoneSetup.trouble.trustIos' : 'phoneSetup.trouble.trustAndroid')}</p>
    </Disclosure>
  );
}

const CHOICES: { id: 'look' | 'command' | 'approve'; can: Permission[] }[] = [
  { id: 'look', can: [] }, { id: 'command', can: ['command'] }, { id: 'approve', can: ['command', 'approve'] }
];

function PermissionsStep({ phone, onChoose }: { phone: PhoneRow; onChoose: (can: Permission[]) => void }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState(phone.can.includes('approve') ? 2 : phone.can.includes('command') ? 1 : 0);
  return (
    <>
      <p style={body}>{t('phoneSetup.permissions.intro', { name: phone.name })}</p>
      <div role="radiogroup" aria-label={t('phoneSetup.step.permissions')} style={{ ...column, gap: 12 }}>
        {CHOICES.map(({ id }, i) => (
          <label key={id} style={{ ...row, flexWrap: 'nowrap', alignItems: 'flex-start' }}>
            <input type="radio" name="phone-can" data-phone-can={id} checked={i === chosen} onChange={() => setChosen(i)} style={{ marginTop: 4 }} />
            <span style={column}>
              <strong style={body}>{t(`phoneSetup.permissions.${id}`)}</strong>
              <span style={small}>{id === 'look' ? t('phoneSetup.permissions.lookNote') : t(`settings.phone.permission.${id}Ask`, { name: phone.name })}</span>
            </span>
          </label>
        ))}
      </div>
      <p style={small}>{t('phoneSetup.permissions.change')}</p>
      <div><span data-phone-guide-next><PixelButton size="sm" onClick={() => onChoose(CHOICES[chosen].can)}>{t('common.next')}</PixelButton></span></div>
    </>
  );
}

function AlertsStep({ state, phone, act, next }: { state: PhoneState; phone: PhoneRow; act: Act; next: () => void }) {
  const { t } = useTranslation();
  const [missing, setMissing] = useState(false);
  const kind = phone.kind === 'android' ? 'android' : 'ios';
  const ready = phone.alerts.kinds.length > 0 && !phone.alerts.stopped;
  const test = state.test?.phone === phone.id ? state.test.state : null;
  return (
    <div data-phone-test={test ?? 'none'} style={{ ...column, gap: 14, alignItems: 'stretch' }}>
      <p style={body}>{t('phoneSetup.alerts.intro')}</p>
      <Halves>
        <Half on="phone">
          <p style={body} data-phone-alerts={ready ? 'on' : 'off'}><ToneDot tone={ready ? 'success' : 'waiting'} /> {t(ready ? 'phoneSetup.alerts.on' : 'phoneSetup.alerts.turnOn')}</p>
          {!ready && <p style={small}>{t(`native.phone.steps.${kind}.alerts`)}</p>}
          {ready && <p style={body}>{t('phoneSetup.alerts.lock')}</p>}
        </Half>
        <Half on="computer">
          <span data-phone-test-send>
            <PixelButton size="sm" disabled={!ready || test === 'waiting'} onClick={() => { setMissing(false); void act(window.cth.phoneTestAlert(phone.id)); }}>{t('phoneSetup.alerts.send')}</PixelButton>
          </span>
          {test && <p role="status" style={body}>{t(`phoneSetup.alerts.test.${test}`)}</p>}
          {test === 'sent' && !missing && (
            <div style={row}>
              <PixelButton size="sm" onClick={next}>{t('phoneSetup.alerts.arrived')}</PixelButton>
              <PixelButton variant="secondary" size="sm" onClick={() => setMissing(true)}>{t('phoneSetup.alerts.missing')}</PixelButton>
            </div>
          )}
        </Half>
      </Halves>
      {(missing || test === 'failed') && <p role="status" style={body}>{t(kind === 'ios' ? 'phoneSetup.alerts.checkIos' : 'phoneSetup.alerts.checkAndroid')}</p>}
      <p style={small}>{t(state.approvalsAtDesk ? 'settings.phone.approvalsAtDesk' : 'phoneSetup.alerts.away')}</p>
      <div><span data-phone-guide-next><PixelButton variant={test === 'opened' ? 'primary' : 'secondary'} size="sm" onClick={next}>{t(test === 'opened' ? 'common.next' : 'phoneSetup.skip')}</PixelButton></span></div>
    </div>
  );
}

function LimitStep({ state, phone, next }: { state: PhoneState; phone: PhoneRow; next: () => void }) {
  const { t } = useTranslation();
  /** Once the rule is made: the phone has to go away and come back, since an open connection may outlive the rule. */
  const [checking, setChecking] = useState<'gone' | 'back' | null>(null);
  const [asking, setAsking] = useState(false);
  const waited = useWaited(String(checking !== null));
  useEffect(() => { if (checking === 'gone' && !phone.connected) setChecking('back'); }, [checking, phone.connected]);
  const worked = checking === 'back' && phone.connected;
  const ports = portsOf(state.url, PHONE_LIMITS.setupPort);
  return (
    <>
      <p style={body}>{t('phoneSetup.limit.intro')}</p>
      <ol style={{ ...body, paddingInlineStart: 20 }}>
        <li>{t('phoneSetup.limit.groups')}</li>
        <li>{t('phoneSetup.limit.policy')} <strong data-phone-ports>{ports}</strong></li>
        <li>{t('phoneSetup.limit.default')}</li>
      </ol>
      <p style={body}><strong>{t('phoneSetup.limit.warning')}</strong>{' '}
        <button type="button" style={link} onClick={() => open(LINKS.rules)}>{t('phoneSetup.limit.guide')}</button></p>
      <div style={row}>
        <PixelButton size="sm" onClick={() => open(LINKS.dashboard)}>{t('phoneSetup.limit.open')}</PixelButton>
        <PixelButton variant="secondary" size="sm" onClick={() => { void navigator.clipboard.writeText(ports.replaceAll(' ', '')); }}>{t('phoneSetup.limit.copy')}</PixelButton>
        {!checking && <PixelButton variant="secondary" size="sm" onClick={() => setAsking(true)}>{t('phoneSetup.limit.made')}</PixelButton>}
      </div>
      {asking && !checking && (
        <Confirm yes={t('phoneSetup.limit.check')} onNo={() => setAsking(false)} onYes={() => { setAsking(false); setChecking('gone'); }}>{t('phoneSetup.limit.reopen')}</Confirm>
      )}
      {checking && <p role="status" data-phone-limit={worked ? 'worked' : waited >= 60_000 ? 'late' : 'waiting'} style={body}>
        {t(worked ? 'phoneSetup.limit.worked' : waited >= 60_000 ? 'phoneSetup.limit.late' : 'phoneSetup.limit.waiting')}
      </p>}
      <div><span data-phone-guide-next><PixelButton variant={worked ? 'primary' : 'secondary'} size="sm" onClick={next}>{t(worked ? 'common.next' : 'phoneSetup.skip')}</PixelButton></span></div>
    </>
  );
}

function DoneStep({ phone, onShowKeepAwake }: { phone: PhoneRow; onShowKeepAwake: () => void }) {
  const { t } = useTranslation();
  const can = phone.can.includes('approve') ? 'approve' : phone.can.includes('command') ? 'command' : 'look';
  const alerts = phone.alerts.kinds.length > 0 && !phone.alerts.stopped;
  return (
    <>
      <p style={body}>{t('phoneSetup.done.intro', { name: phone.name })}</p>
      <ul style={{ ...body, paddingInlineStart: 20 }}>
        <li>{t(`phoneSetup.permissions.${can}`)}</li>
        <li>{t(alerts ? 'settings.phone.row.alertsOn' : 'settings.phone.row.alertsOff')}</li>
      </ul>
      <p style={small}>{t('phoneSetup.done.where')}</p>
      <p style={small}>{t('settings.phone.asleep')}{' '}<button type="button" style={link} onClick={onShowKeepAwake}>{t('settings.phone.keepAwake')}</button></p>
    </>
  );
}
