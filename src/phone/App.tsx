/** The frame around every page: the office's name, how the connection is, and the page the address asks for. */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { PhoneCommands } from '../shared/phoneClient/commands';
import type { PhoneConnection, PhoneView } from '../shared/phoneClient/connection';
import { setBear, speak } from './i18n';
import { platform } from './platform';
import { routeOf, type Route } from '../shared/phoneClient/routes';
import { openTarget } from '../shared/phoneClient/model';
import { CommandsContext } from './screens/Commands';
import { ApprovalPage } from './screens/Approval';
import { keepClear } from './keepClear';
import { HeldBanner } from './screens/Held';
import { Home } from './screens/Home';
import { AgentPage, Gone, JobPage, QuestionPage } from './screens/Pages';
import { PairingScreen } from './screens/Pairing';
import { Forget, Settings, Steps, type AlertSwitches } from './screens/Settings';
import { useTime } from './text';

const onHash = (cb: () => void): (() => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};

/** What the line by the office's name says, and whether what is shown may be old. */
function Status({ view }: { view: PhoneView }) {
  const { t } = useTranslation();
  const time = useTime();
  const last = view.lastContact === null ? '' : time(view.lastContact);
  const closed = view.link === 'closed' && view.closed;
  const words = closed ? t(`phone.link.${closed.why}`, { time: time(closed.at) })
    // The notice below says what to do. That the computer may be asleep would only confuse.
    : view.link === 'desktop-unavailable' && view.update ? t('phone.link.offline')
    : view.link === 'offline' && last ? t('phone.link.lastContact', { time: last })
      : t(`phone.link.${view.link}`);
  return <p role="status" className={`link ${view.link}`}>{view.link === 'connected' ? '● ' : ''}{words}</p>;
}

/** A tapped alert: home while the office is asked what it was about, then on to it. */
function useOpened(route: Route, view: PhoneView, connection: PhoneConnection): void {
  const alert = route.page === 'open' ? route.id : null;
  useEffect(() => { if (alert) connection.openAlert(alert); }, [alert, connection]);
  const { opened, snapshot, link } = view;
  useEffect(() => {
    // Replaced, so that "back" doesn't come through here again.
    if (alert && opened?.alert === alert && snapshot && link === 'connected') location.replace(openTarget(opened, snapshot));
  }, [alert, opened, snapshot, link]);
}

function Page({ route, view, forget, alerts }: { route: Route; view: PhoneView; forget: () => void; alerts?: AlertSwitches }) {
  const { snapshot } = view;
  const install = platform.install();
  if (route.page === 'settings') {
    return <Settings view={view} kind={platform.kind} install={install} alerts={alerts} forget={forget} />;
  }
  if (!snapshot) return null;
  if (route.page === 'job') {
    const job = snapshot.jobs.find((j) => j.id === route.id);
    return job ? <JobPage key={job.id} job={job} snapshot={snapshot} /> : <Gone left={snapshot.office.left} />;
  }
  if (route.page === 'agent') {
    const agent = snapshot.agents.find((a) => a.id === route.id);
    return agent ? <AgentPage key={agent.id} agent={agent} snapshot={snapshot} /> : <Gone />;
  }
  if (route.page === 'approval') return <ApprovalPage key={route.id} id={route.id} snapshot={snapshot} />;
  if (route.page === 'question') return <QuestionPage id={route.id} snapshot={snapshot} />;
  const alertsOffer = alerts && view.link === 'connected' && view.alerts ? { alerts, install, kind: platform.kind } : undefined;
  return <Home snapshot={snapshot} alertsOffer={alertsOffer} />;
}

export function App({ connection, commands, alerts }: { connection: PhoneConnection; commands?: PhoneCommands; alerts?: AlertSwitches }) {
  const { t } = useTranslation();
  const time = useTime();
  const view = useSyncExternalStore((cb) => connection.subscribe(cb), () => connection.view(), () => connection.view());
  const hash = useSyncExternalStore(onHash, () => location.hash, () => location.hash);
  const route = routeOf(hash);
  useEffect(() => { void speak(view.lang); }, [view.lang]);
  useEffect(() => { window.scrollTo(0, 0); }, [hash]);
  useOpened(route, view, connection);
  // Not on the page where the action is read before Allow: there the header scrolls away.
  const stays = route.page !== 'approval';
  const header = useRef<HTMLElement>(null);
  useEffect(() => (stays && header.current ? keepClear(header.current, document.documentElement) : undefined), [stays]);
  setBear(view.snapshot?.agents.find((a) => a.bear)?.name);

  // A QR invitation or pairing flow takes over from whatever is shown.
  const pairing = view.pairing !== null || view.device === null;
  const home = route.page === 'home';
  const install = platform.install();
  const forget = (): void => { location.hash = '#/'; void alerts?.forget(); void connection.forget(); };
  const staleTime = view.lastContact !== null ? time(view.lastContact) : '';
  return (
    <>
      {/* It stays in sight for the banner's sake. */}
      <header ref={header} className={stays ? 'top stays' : 'top'}>
        {!home && !pairing && <a className="back" href="#/" onClick={(e) => { if (history.length > 1) { e.preventDefault(); history.back(); } }}>‹ {t('common.back')}</a>}
        {/* A held request is said in the name's room, so that nothing moves under a finger when it arrives. */}
        <div className="middle">
          <div className="names">
            <span className="office" data-office>{view.snapshot?.office.name ?? 'Office Species'}</span>
            {!pairing && <Status view={view} />}
          </div>
          {!pairing && view.link === 'connected' && view.snapshot && <HeldBanner snapshot={view.snapshot} route={route} />}
        </div>
        {home && !pairing && <a className="settings" href="#/settings">{t('phone.settings.title')}</a>}
      </header>
      {view.storage === 'refused' && <p className="notice" role="alert">{t('phone.storageRefused')}</p>}
      {view.storage === 'kept' && <p className="notice" role="alert">{t('phone.forgetFailed')}</p>}
      {view.link === 'removed' && <p className="notice" role="alert">{t('phone.link.removed')}</p>}
      {view.update && (!pairing || view.pairing?.step === 'failed') && (
        <p className="notice" role="alert">{t(view.update === 'app' ? 'phone.link.oldPage' : 'phone.link.outdated')}</p>
      )}
      <main className={!pairing && view.link !== 'connected' ? 'old' : undefined}>
        {pairing ? (
          <PairingScreen
            pairing={view.pairing}
            paired={view.device !== null}
            platform={platform}
            connect={() => connection.confirmConnect()}
            scanned={(inv) => connection.stageInvitation(inv)}
            scanError={() => connection.stageInvitation(null, 'invalid-qr')}
            cancel={() => connection.cancelPairing()}
          />
        ) : (
          <>
            {view.link === 'replaced' && <button type="button" onClick={() => connection.front(true)}>{t('phone.link.openHere')}</button>}
            {view.link === 'refused' && route.page !== 'settings' && <Forget forget={forget} />}
            {!!view.snapshot && view.link !== 'connected' && (
              <p className="quiet">
                {t('phone.old')}
                {staleTime && view.link !== 'offline' ? ` (${t('phone.link.lastContact', { time: staleTime })})` : ''}
              </p>
            )}
            <CommandsContext.Provider value={{ commands, view }}>
              <Page route={route} view={view} forget={forget} alerts={alerts} />
            </CommandsContext.Provider>
            {home && install.state === 'optional' && install.steps.length > 0 && (
              <section>
                <h2>{t('native.phone.setup.title')}</h2>
                <Steps ids={install.steps} />
              </section>
            )}
          </>
        )}
      </main>
    </>
  );
}
