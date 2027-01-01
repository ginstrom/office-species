/**
 * Settings → スマホ (contract X7): outbound Cloudflare relay toggle, 2-minute QR
 * pairing with Cancel/Refresh, confirmation with verification code + editable label + Replace existing phone, View-only
 * paired phone list, and Full Reset. What phase 2 can't do (instructions, approvals, alerts) isn't offered.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isComposingKey } from '@shared/imeGuard';
import type { PhoneAnswer, PhoneError, PhoneRow, PhoneState } from '@shared/phoneDesk';
import { PHONE_LIMITS } from '@shared/phone/limits';
import { PixelButton } from '../PixelButton';
import { settingsKit } from './classicChrome';
import { classicInput } from './classicBits';
import {
  canAnswerApprovals,
  canGiveInstructions,
  canShowPairQr,
  defaultReplaceId,
  formatVerificationCode,
  modeWords,
  nextApprovalGrant,
  nextCommandGrant,
  pairingFailedWords,
  permissionSummaryKey,
  problemOf,
  replaceOptions,
  staleProblem
} from './phoneSteps';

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

/** The first of the two parts of pairing. No QR code until the app is in the stores. */
function GetApp() {
  const { t } = useTranslation();
  return (
    <div style={{ ...column, gap: 2 }} data-phone-get-app>
      <strong style={body}>{t('settings.phone.app.title')}</strong>
      <p style={small}>{t('settings.phone.app.notOut')}</p>
    </div>
  );
}

/** A question in place, before something that can't be taken back. */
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
  const [error, setError] = useState<PhoneError | null>(null);
  /** How many calls wait for their answer. */
  const [pending, setPending] = useState(0);
  const [asking, setAsking] = useState<'reset' | null>(null);
  const [hadQr, setHadQr] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const had = useRef<PhoneError | undefined>(undefined);
  const take = useCallback((next: PhoneState): void => {
    const before = had.current;
    had.current = next.error;
    setState(next);
    setError((answered) => staleProblem(answered, before, next.error));
    if (next.pairing) setHadQr(true);
    if (!next.on || next.waiting) setHadQr(false);
  }, []);

  useEffect(() => {
    const stop = window.cth.onPhoneChanged(take);
    void window.cth.phoneState().then(take);
    return () => {
      stop();
      void window.cth.phoneCancelCode();
    };
  }, [take]);

  useEffect(() => {
    if (!state?.pairing) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [state?.pairing]);

  const act = useCallback(async (asked: Promise<PhoneAnswer>): Promise<PhoneAnswer> => {
    setPending((n) => n + 1);
    try {
      const answer = await asked;
      take(answer.state);
      setError(answer.error ?? null);
      return answer;
    } finally {
      setPending((n) => n - 1);
    }
  }, [take]);

  if (!state) return null;

  // Turning off and Remove don't wait for it: they take access away.
  const busy = pending > 0;
  const on = state.on;
  const approves = state.remoteApprovals === true && state.phones.some((phone) => canAnswerApprovals(phone));
  const unsealed = state.sealing === 'no-sealing';
  const unreadable = state.sealing === 'unreadable';
  const problem = problemOf(error, state);
  const showPairArea = canShowPairQr(state);

  const handleEnable = async (): Promise<void> => {
    const answer = await act(window.cth.phoneEnable());
    if (!answer.error && answer.state.on) {
      setHadQr(false);
      await act(window.cth.phoneNewCode());
    }
  };

  const handleToggle = (): void => {
    setError(null);
    if (on) {
      setHadQr(false);
      void act(window.cth.phoneDisable());
    } else {
      void handleEnable();
    }
  };

  const qrSeconds = state.pairing ? Math.max(0, Math.ceil((state.pairing.until - nowMs) / 1000)) : 0;

  return (
    <div data-phone-section data-phone-status={state.relayStatus} style={{ ...column, gap: 14 }}>
      <div style={{ ...row, justifyContent: 'space-between', alignSelf: 'stretch' }}>
        <div style={{ ...column, gap: 2 }}>
          <div style={settingsKit.sectionHeadFlush}>{t('settings.phone.title')}</div>
          <p style={small}>{t('settings.phone.intro')}</p>
        </div>
        {!state.floor && (
          <span data-phone-switch>
            <PixelButton variant={on ? 'primary' : 'secondary'} size="sm" disabled={busy && !on} onClick={handleToggle}>
              {on ? t('common.on') : t('common.off')}
            </PixelButton>
          </span>
        )}
      </div>

      {state.floor && <p style={body}>{t('settings.phone.error.floor')}</p>}

      {!state.floor && (
        <div style={{ ...column, gap: 4 }}>
          <p style={small}>{t('settings.phone.disclosure')}</p>
          <p style={small}>
            {t('settings.phone.asleep')}{' '}
            <button type="button" style={link} onClick={onShowKeepAwake}>{t('settings.phone.keepAwake')}</button>
          </p>
        </div>
      )}

      {problem && (
        <p role="alert" data-phone-error={problem} {...(problem === 'no-sealing' ? { 'data-phone-unsealed': true } : {})}
          style={{ ...body, color: 'var(--cth-danger-700, #a4262c)' }}>
          {t(`settings.phone.error.${problem}`)}
        </p>
      )}

      {!state.floor && state.reset && (
        <p role="status" data-phone-reset={state.reset} style={body}>{t(`settings.phone.resetResult.${state.reset}`)}</p>
      )}

      {!state.floor && state.pairingFailed && (
        <p role="alert" data-phone-pairing-failed style={{ ...body, color: 'var(--cth-danger-700, #a4262c)' }}>
          {pairingFailedWords(state.pairingFailed).map((key) =>
            t(key, { names: new Intl.ListFormat(i18n.language).format(state.pairingFailed?.replaced ?? []) })).join(' ')}
        </p>
      )}

      {!state.floor && state.oldApp && <p role="alert" data-phone-old-app style={body}>{t('settings.phone.oldApp')}</p>}

      {!state.floor && on && (
        <p style={small} data-phone-relay-status={state.relayStatus}>
          {t(`settings.phone.relayStatus.${state.relayStatus}`)}
        </p>
      )}

      {!state.floor && unsealed && problem !== 'no-sealing' && (
        <p data-phone-unsealed style={body}>{t('settings.phone.error.no-sealing')}</p>
      )}

      {!state.floor && unreadable && problem !== 'unreadable' && (
        <p data-phone-unreadable style={body}>{t('settings.phone.error.unreadable')}</p>
      )}

      {!state.floor && !unsealed && !unreadable && !on && (
        <div style={box} data-phone-connect-box>
          <GetApp />
          <PixelButton size="sm" disabled={busy} onClick={() => { void handleEnable(); }}>
            {t('settings.phone.connectPhone')}
          </PixelButton>
        </div>
      )}

      {showPairArea && (
        <div style={box} data-phone-pair-box>
          <GetApp />
          <strong style={body}>{t('settings.phone.pair.title')}</strong>
          {state.pairing ? (
            <>
              <p style={body}>{t('settings.phone.pair.scan')}</p>
              <Qr svg={state.pairing.qr} label={t('settings.phone.pair.qr')} />
              <p style={small} data-phone-qr-expiry>{t('settings.phone.pair.expiresIn', { seconds: qrSeconds })}</p>
              <div style={row}>
                <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => { void act(window.cth.phoneNewCode()); }}>
                  {t('settings.phone.pair.refresh')}
                </PixelButton>
                <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => { setHadQr(false); void act(window.cth.phoneCancelCode()); }}>
                  {t('common.cancel')}
                </PixelButton>
              </div>
            </>
          ) : (
            <>
              {hadQr && !state.pairingFailed?.codeUsed && <p style={body} data-phone-qr-expired>{t('settings.phone.pair.expired')}</p>}
              <PixelButton size="sm" disabled={busy} onClick={() => { void act(window.cth.phoneNewCode()); }}>
                {hadQr || state.pairingFailed?.codeUsed ? t('settings.phone.pair.refresh') : t('settings.phone.connectPhone')}
              </PixelButton>
            </>
          )}
        </div>
      )}

      {!state.floor && on && state.waiting && (
        <ConfirmStep
          key={state.waiting.request}
          waiting={state.waiting}
          phones={state.phones}
          busy={busy}
          onPair={async (request, name, replaceId) => {
            await act(window.cth.phoneConfirm({ request, name, ...(replaceId ? { replaceId } : {}) }));
          }}
          onDecline={async (request) => {
            setHadQr(false);
            await act(window.cth.phoneDecline(request));
          }}
        />
      )}

      {state.phones.length > 0 && (
        <div style={{ ...column, alignSelf: 'stretch' }}>
          <div style={settingsKit.sectionHeadTight}>{t('settings.phone.phones')}</div>
          {!state.remoteInstructions && <p style={small}>{t('settings.phone.mode.lookOnly')}</p>}
          {state.phones.map((phone) => <Phone key={phone.id} phone={phone} floor={state.floor} remoteInstructions={state.remoteInstructions === true} remoteApprovals={state.remoteApprovals === true} act={act} busy={busy} lang={i18n.language} />)}
        </div>
      )}

      {!state.floor && on && approves && (
        <div style={{ ...column, gap: 2 }}>
          <label style={{ ...row, ...body }}>
            <input type="checkbox" data-phone-always checked={state.always} disabled={busy} onChange={(e) => { void act(window.cth.phoneAlways(e.target.checked)); }} />
            {t('settings.phone.always')}
          </label>
          <p style={small}>{t('settings.phone.alwaysNote', { button: t('phone.approval.card.terminal') })}</p>
        </div>
      )}

      {!state.floor && on && state.remoteApprovals && state.approvalsAtDesk && (
        <p style={small} data-phone-at-desk>
          {t('settings.phone.approvalsAtDesk')}{approves && ` ${t('settings.phone.approvalsAtDeskStill')}`}
        </p>
      )}

      {!state.floor && (on || unreadable || state.registered || state.phones.length > 0) && (asking === 'reset' ? (
        <Confirm yes={t('settings.phone.reset')} onNo={() => setAsking(null)} onYes={() => {
          setAsking(null);
          setHadQr(false);
          void act(window.cth.phoneReset());
        }}>
          {t(unreadable ? 'settings.phone.resetAskUnreadable' : 'settings.phone.resetAsk')}
        </Confirm>
      ) : (
        <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => setAsking('reset')}>
          {t('settings.phone.reset')}
        </PixelButton>
      ))}
    </div>
  );
}

type Act = (asked: Promise<PhoneAnswer>) => Promise<PhoneAnswer>;

/** Keyed by the request, so that what is typed and chosen lasts as long as it, whatever else the state says. */
function ConfirmStep({ waiting, phones, busy, onPair, onDecline }: {
  waiting: NonNullable<PhoneState['waiting']>;
  phones: PhoneRow[];
  busy: boolean;
  onPair: (request: string, name: string, replaceId?: string) => void;
  onDecline: (request: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(waiting.suggestedName);
  const [first] = useState(() => defaultReplaceId(phones));
  const [picked, setPicked] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { request } = waiting;
  const { mustReplace, choices } = replaceOptions(phones);

  // Until the person picks one, the first is only suggested, and only while one has to go. One that is gone isn't
  // swapped for another: the person chooses again.
  const wanted = picked ?? (mustReplace ? first : '');
  const replaceId = choices.some((p) => p.id === wanted) ? wanted : '';
  const ready = !busy && name.trim() !== '' && (!mustReplace || replaceId !== '');

  useEffect(() => { input.current?.focus(); }, []);

  const pair = (): void => {
    if (ready) onPair(request, name.trim(), replaceId || undefined);
  };

  return (
    <div style={box} data-phone-waiting>
      <p style={body}>{t('settings.phone.confirm.asks', { kind: t(`settings.phone.kind.${waiting.kind}`) })}</p>
      <span data-phone-check style={{ ...mono, fontSize: 28, letterSpacing: 4 }}>{formatVerificationCode(waiting.check)}</span>
      <p style={small}>{t('settings.phone.confirm.match')}</p>
      <label style={{ ...column, ...small }}>
        {t('settings.phone.confirm.name')}
        <input
          ref={input}
          data-phone-name
          style={classicInput}
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingKey(e)) pair(); }}
        />
      </label>
      {choices.length > 0 && (
        <label style={{ ...column, ...small }}>
          {t('settings.phone.confirm.replace')}
          {mustReplace && <span style={small}>{t('settings.phone.confirm.limitReached', { max: PHONE_LIMITS.phones })}</span>}
          <select
            data-phone-replace
            style={classicInput}
            value={replaceId}
            onChange={(e) => setPicked(e.target.value)}
          >
            {!mustReplace && <option value="">{t('settings.phone.confirm.replaceNone')}</option>}
            {mustReplace && !replaceId && <option value="" disabled>{t('settings.phone.confirm.replaceChoose')}</option>}
            {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      <div style={row}>
        <span data-phone-pair>
          <PixelButton size="sm" disabled={!ready} onClick={pair}>
            {t('settings.phone.confirm.pair')}
          </PixelButton>
        </span>
        <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => onDecline(request)}>
          {t('settings.phone.confirm.decline')}
        </PixelButton>
      </div>
    </div>
  );
}

function Phone({ phone, floor, remoteInstructions, remoteApprovals, act, busy, lang }: { phone: PhoneRow; floor: boolean; remoteInstructions: boolean; remoteApprovals: boolean; act: Act; busy: boolean; lang: string }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState<'remove' | 'command' | 'approve' | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const canCommand = canGiveInstructions(phone);
  const canApprove = canAnswerApprovals(phone);
  const last = phone.connected ? t('settings.phone.row.connected')
    : phone.lastSeen ? t('settings.phone.row.lastSeen', { time: new Date(phone.lastSeen).toLocaleString(lang) }) : t('settings.phone.row.never');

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
          <input
            autoFocus
            aria-label={t('settings.phone.confirm.name')}
            style={{ ...classicInput, maxWidth: 240 }}
            maxLength={40}
            value={renaming}
            onChange={(e) => setRenaming(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingKey(e)) rename(); }}
          />
        )}
        <div style={row}>
          <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => (renaming === null ? setRenaming(phone.name) : rename())}>
            {renaming === null ? t('settings.phone.row.rename') : t('common.save')}
          </PixelButton>
          <span data-phone-remove>
            <PixelButton variant="secondary" size="sm" onClick={() => setAsking('remove')}>
              {t('settings.phone.row.remove')}
            </PixelButton>
          </span>
        </div>
      </div>
      <p style={small} {...(!canCommand ? { 'data-phone-view-only': true } : {})}>
        {t(`settings.phone.kind.${phone.kind}`)} · {last}{remoteInstructions && ` · ${t(permissionSummaryKey(phone))}`}
      </p>
      <p style={small} data-phone-mode={phone.mode}>
        {modeWords(phone).map((key) => t(key)).join(' ')}
      </p>
      {!floor && remoteInstructions && (
        <>
          <div style={{ ...row, justifyContent: 'space-between', alignSelf: 'stretch' }}>
            <span style={body}>{t('settings.phone.permission.command')}</span>
            <span data-phone-command-switch>
              <PixelButton
                variant={canCommand ? 'primary' : 'secondary'}
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (canCommand) {
                    setAsking(null);
                    void act(window.cth.phonePermit(phone.id, nextCommandGrant(false)));
                  } else {
                    setAsking('command');
                  }
                }}
              >
                {canCommand ? t('common.on') : t('common.off')}
              </PixelButton>
            </span>
          </div>
          {remoteApprovals && (
            <div style={{ ...row, justifyContent: 'space-between', alignSelf: 'stretch' }}>
              <span style={body}>{t('settings.phone.permission.approve')}</span>
              <span data-phone-approve-switch>
                <PixelButton
                  variant={canApprove ? 'primary' : 'secondary'}
                  size="sm"
                  disabled={busy || !canCommand}
                  onClick={() => {
                    if (!canCommand) return;
                    if (canApprove) {
                      setAsking(null);
                      void act(window.cth.phonePermit(phone.id, nextApprovalGrant(false, phone.can)));
                    } else {
                      setAsking('approve');
                    }
                  }}
                >
                  {canApprove ? t('common.on') : t('common.off')}
                </PixelButton>
              </span>
            </div>
          )}
        </>
      )}
      {(asking === 'command' || asking === 'approve') && (
        <Confirm
          yes={t('settings.phone.permission.allow')}
          onNo={() => setAsking(null)}
          onYes={() => {
            const grant = asking === 'approve' ? nextApprovalGrant(true, phone.can) : nextCommandGrant(true);
            setAsking(null);
            void act(window.cth.phonePermit(phone.id, grant));
          }}
        >
          {t(asking === 'approve' ? 'settings.phone.permission.approveAsk' : 'settings.phone.permission.commandAsk', { name: phone.name })}
        </Confirm>
      )}
      {asking === 'remove' && (
        <Confirm yes={t('settings.phone.row.remove')} onNo={() => setAsking(null)} onYes={() => { setAsking(null); void act(window.cth.phoneRemove(phone.id)); }}>
          {t('settings.phone.row.removeAsk', { name: phone.name })}
        </Confirm>
      )}
    </div>
  );
}
