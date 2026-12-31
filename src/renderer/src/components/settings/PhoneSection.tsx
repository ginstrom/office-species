/**
 * Settings → スマホ: the switch, the phones and what they may do. Setting one up
 * is components/phone/PhoneGuide.tsx. Main does everything and says how things
 * are (`phone:state`, `phone:changed`); this only asks.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isComposingKey } from '@shared/imeGuard';
import type { PhoneRow, RecordRow } from '@shared/phoneDesk';
import { inOneLine } from '@shared/showAction';
import type { Permission } from '@shared/phone/protocol';
import { PixelButton } from '../PixelButton';
import { body, box, column, Confirm, link, mono, Problem, row, small, usePhone, type Act } from '../phone/parts';
import { settingsKit } from './classicChrome';
import { classicInput } from './classicBits';

export function PhoneSection({ onShowKeepAwake, onSetUp }: { onShowKeepAwake: () => void; onSetUp: () => void }) {
  const { t, i18n } = useTranslation();
  const { state, act, problem } = usePhone();
  const [asking, setAsking] = useState<'removeAll' | null>(null);
  if (!state) return null;

  const on = state.on;
  const approves = state.phones.some((phone) => phone.can.includes('approve'));
  const flip = (): void => {
    if (on) void act(window.cth.phoneTurnOff());
    // Its phones know the address it had. Anything else is for the setup.
    else if (state.address && state.phones.length > 0) void act(window.cth.phoneTurnOn({ address: state.address }));
    else onSetUp();
  };

  return (
    <div data-phone-section data-phone-status={state.status} style={{ ...column, gap: 14 }}>
      <div style={{ ...row, justifyContent: 'space-between', alignSelf: 'stretch' }}>
        <div style={{ ...column, gap: 2 }}>
          <div style={settingsKit.sectionHeadFlush}>{t('settings.phone.title')}</div>
          <p style={small}>{t('settings.phone.intro')}</p>
        </div>
        {!state.floor && (
          <span data-phone-switch>
            <PixelButton variant={on ? 'primary' : 'secondary'} size="sm" onClick={flip}>
              {on ? t('common.on') : t('common.off')}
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
      <Problem problem={problem} />
      {on && state.status === 'on' && state.url && <p style={small}>{t('settings.phone.listening')} <span style={mono} data-phone-url>{state.url}</span></p>}
      {on && state.status === 'waiting-for-address' && <p style={body}>{t('settings.phone.waitingForAddress', { address: state.address })}</p>}

      {!state.floor && state.sealing !== 'no-sealing' && (on || state.phones.length === 0) && (
        <span data-phone-set-up><PixelButton size="sm" onClick={onSetUp}>{t(state.phones.length > 0 ? 'phoneSetup.add' : 'phoneSetup.connect')}</PixelButton></span>
      )}

      {state.phones.length > 0 && (
        <div style={{ ...column, alignSelf: 'stretch' }}>
          <div style={settingsKit.sectionHeadTight}>{t('settings.phone.phones')}</div>
          {state.phones.map((phone) => <Phone key={phone.id} phone={phone} act={act} lang={i18n.language} />)}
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
        <Confirm yes={t('settings.phone.removeAll')} onNo={() => setAsking(null)} onYes={() => { setAsking(null); void act(window.cth.phoneRemoveAll()); void window.cth.updateConfig({ phoneGuide: null }); }}>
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

function Phone({ phone, act, lang }: { phone: PhoneRow; act: Act; lang: string }) {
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
