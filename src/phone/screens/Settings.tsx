/** This phone: its name, what it may do, how to set it up or take it away, and forgetting the office. */
import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { androidTrust } from '../../shared/phone/trust-android';
import { iosTrust } from '../../shared/phone/trust-ios';
import type { AlertKind } from '../../shared/phone/protocol';
import type { StepId } from '../../shared/phone/trust';
import type { AlertProblem, PhoneAlerts } from '../alerts';
import type { PhoneView } from '../connection';
import type { PhonePlatform } from '../platform/types';
import { Said } from '../text';

const TRUST = { ios: iosTrust, android: androidTrust } as const;

export function Steps({ ids }: { ids: StepId[] }) {
  const { t } = useTranslation();
  return <ol>{ids.map((id) => <li key={id}>{t(`native.phone.steps.${id}`)}</li>)}</ol>;
}

const KINDS: AlertKind[] = ['decision', 'failure', 'delivery'];
export type AlertSwitches = Pick<PhoneAlerts, 'state' | 'subscribe' | 'set' | 'forget'> & Partial<Pick<PhoneAlerts, 'dismissOffer'>>;

export function AlertProblemNotice({ problem, className }: { problem: AlertProblem; className?: string }) {
  const { t } = useTranslation();
  return (
    <div className={className} role="alert">
      {problem.why === 'needs-install' ? (
        <>
          <p>{t('phone.alerts.iosInstallTitle')}</p>
          <p>{t('phone.alerts.iosInstallBody')}</p>
        </>
      ) : (
        <p>{t(`phone.alerts.${problem.why}`)}</p>
      )}
      {problem.steps.length > 0 && <Steps ids={problem.steps} />}
    </div>
  );
}

/** A switch for each kind of alert, and what to do when one can't be turned on. */
function Alerts({ alerts, connected, kind, install }: {
  alerts: AlertSwitches;
  connected: boolean;
  kind: PhonePlatform['kind'];
  install?: ReturnType<PhonePlatform['install']>;
}) {
  const { t } = useTranslation();
  const state = useSyncExternalStore((cb) => alerts.subscribe(cb), () => alerts.state(), () => alerts.state());
  const { problem } = state;
  const android = kind === 'android';
  if (kind === 'ios' && install?.state === 'needs-install') {
    return (
      <section>
        <h2>{t('phone.alerts.iosInstallTitle')}</h2>
        <p>{t('phone.alerts.iosInstallBody')}</p>
        <Steps ids={install.steps} />
      </section>
    );
  }
  return (
    <section>
      <h2>{t('phone.alerts.title')}</h2>
      <p className="quiet">{t('phone.alerts.intro')}</p>
      {state.stopped && <p className="notice">{t('phone.alerts.stopped')}</p>}
      <ul className="list">
        {KINDS.map((k) => {
          const on = state.on.includes(k);
          return (
            <li key={k}>
              <button type="button" role="switch" aria-checked={on} className="switch" disabled={!connected || state.busy} onClick={() => alerts.set(k, !on)}>
                <span className="grow">{t(`phone.alerts.${k}`)}</span>
                <span className="tag" aria-hidden="true">{t(on ? 'phone.alerts.on' : 'phone.alerts.off')}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {/* Turned off in Android's settings, everything still answers as if they were on. */}
      {android && state.on.length > 0 && <p className="quiet">{t('phone.alerts.androidOff')}</p>}
      {state.busy && <p role="status">{t('phone.alerts.busy')}</p>}
      {problem && <AlertProblemNotice problem={problem} className="notice" />}
    </section>
  );
}

export function Settings({ view, kind, install, forget, alerts }: {
  view: PhoneView;
  kind: PhonePlatform['kind'];
  install?: ReturnType<PhonePlatform['install']>;
  forget: () => void;
  alerts?: AlertSwitches;
}) {
  const { t } = useTranslation();
  const [sure, setSure] = useState(false);
  const trust = kind === 'other' ? null : TRUST[kind];
  return (
    <article>
      <h1>{t('phone.settings.title')}</h1>
      <dl>
        <dt>{t('phone.settings.name')}</dt><dd><Said>{view.name}</Said></dd>
        <dt>{t('phone.settings.can')}</dt>
        <dd>
          <ul>
            <li>{t('phone.settings.read')}</li>
            {view.can.includes('command') && <li>{t('phone.settings.command')}</li>}
            {view.can.includes('approve') && <li>{t('phone.settings.approve')}</li>}
          </ul>
        </dd>
      </dl>
      {alerts && view.alerts && <Alerts alerts={alerts} connected={view.link === 'connected'} kind={kind} install={install} />}
      {trust && (
        <>
          <details><summary>{t('phone.settings.setup')}</summary><Steps ids={trust.steps} /></details>
          <details><summary>{t('phone.settings.remove')}</summary><Steps ids={trust.removeSteps} /></details>
        </>
      )}
      {sure ? (
        <div className="notice">
          <p>{t('phone.settings.forgetSure')}</p>
          <button type="button" onClick={forget}>{t('phone.settings.forgetYes')}</button>
          <button type="button" onClick={() => setSure(false)}>{t('common.cancel')}</button>
        </div>
      ) : (
        <button type="button" onClick={() => setSure(true)}>{t('phone.settings.forget')}</button>
      )}
    </article>
  );
}
