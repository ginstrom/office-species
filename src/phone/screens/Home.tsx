/** The one page you see first: who's waiting, what's being done, and what came of it. */
import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { Need } from '../../shared/attention';
import { inOneLine } from '../../shared/showAction';
import type { PhoneJob, PhoneSnapshot } from '../../shared/phone/protocol';
import { Face } from '../faces';
import { flavorNow } from '../i18n';
import { atWork, homeLists, jobHeld, nameOf, questionOf } from '../../shared/phoneClient/model';
import type { PhonePlatform } from '../platform/types';
import { hrefOf } from '../../shared/phoneClient/routes';
import { Said, useTime } from '../text';
import { TellBear } from './Commands';
import { BehindLine, HeldLine, heldTag } from './Held';
import { AlertProblemNotice, Steps, type AlertSwitches } from './Settings';

export interface AlertsOfferProps {
  alerts: AlertSwitches;
  install: ReturnType<PhonePlatform['install']>;
  kind: PhonePlatform['kind'];
}

function AlertsOffer({ alerts, install, kind }: AlertsOfferProps) {
  const { t } = useTranslation();
  const state = useSyncExternalStore((cb) => alerts.subscribe(cb), () => alerts.state(), () => alerts.state());
  if (state.on.length > 0 || state.stopped || state.offerDismissed || install.state === 'unsupported') return null;
  if (kind === 'ios' && install.state === 'needs-install') {
    return (
      <section className="notice" data-alerts-offer>
        <h2>{t('phone.alerts.iosInstallTitle')}</h2>
        <p>{t('phone.alerts.iosInstallBody')}</p>
        <Steps ids={install.steps} />
        {alerts.dismissOffer && (
          <button type="button" onClick={() => alerts.dismissOffer!()}>{t('phone.alerts.notNow')}</button>
        )}
      </section>
    );
  }
  return (
    <section className="notice" data-alerts-offer>
      <h2>{t('phone.alerts.offerTitle')}</h2>
      <p>{t('phone.alerts.offerBody')}</p>
      <div className="actions">
        <button type="button" disabled={state.busy} onClick={() => alerts.set('decision', true)}>{t('phone.alerts.turnOn')}</button>
        <a href="#/settings">{t('phone.settings.title')}</a>
        {alerts.dismissOffer && (
          <button type="button" onClick={() => alerts.dismissOffer!()}>{t('phone.alerts.notNow')}</button>
        )}
      </div>
      {state.problem && state.problem.why !== 'needs-install' && <AlertProblemNotice problem={state.problem} />}
    </section>
  );
}

export function Home({ snapshot, alertsOffer }: { snapshot: PhoneSnapshot; alertsOffer?: AlertsOfferProps }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const { waiting, cutOff, active, recent, earlier } = homeLists(snapshot);
  const bear = snapshot.agents.find((a) => a.bear);
  return (
    <>
      {waiting.length === 0 && cutOff.length === 0 ? (
        <p className="clear">
          <Face character={bear?.character ?? 'bear'} />
          <span>{flavorNow().signs?.phoneClear}</span>
        </p>
      ) : (
        <section>
          <h2>{waiting.length ? t('native.tray.needYou', { count: snapshot.people }) : t('jobs.stopped.badge')}</h2>
          <ul className="list">
            {waiting.map((need) => <NeedRow key={need.id} need={need} snapshot={snapshot} />)}
            {cutOff.map((job) => <JobRow key={job.id} job={job} snapshot={snapshot} />)}
          </ul>
        </section>
      )}
      <TellBear snapshot={snapshot} />
      {alertsOffer && <AlertsOffer {...alertsOffer} />}
      <section>
        <h2>{t('native.tray.jobs', { count: active.length })}</h2>
        <ul className="list">
          {active.map((job) => <JobRow key={job.id} job={job} snapshot={snapshot} />)}
        </ul>
      </section>
      {recent.length + earlier.length > 0 && (
        <section>
          <h2>{t('jobs.closed')}</h2>
          <ul className="list">
            {(all ? [...recent, ...earlier] : recent).map((job) => <JobRow key={job.id} job={job} snapshot={snapshot} />)}
          </ul>
          {earlier.length > 0 && (
            <button type="button" onClick={() => setAll(!all)}>{all ? t('jobs.showLess') : t('jobs.showAll', { count: earlier.length })}</button>
          )}
        </section>
      )}
      {!!snapshot.office.left && <p className="quiet">{t('phone.left.count', { count: snapshot.office.left })}</p>}
    </>
  );
}

function NeedRow({ need, snapshot }: { need: Need; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const agent = snapshot.agents.find((a) => a.id === need.agent);
  const question = need.question ? questionOf(snapshot.questions, need) : undefined;
  const approval = snapshot.approvals.find((a) => a.id === need.approval);
  const asks = need.reply ? snapshot.jobs.find((j) => j.id === need.job)?.asks : undefined;
  const href = need.reply && need.job ? hrefOf('job', need.job)
    : question ? hrefOf('question', need.id)
    : need.approval ? hrefOf('approval', need.approval)
    : agent ? hrefOf('agent', agent.id)
      : need.job ? hrefOf('job', need.job) : undefined;
  const inside = (
    <>
      {agent && <Face character={agent.character} />}
      <span className="grow">
        <span className="tag">{t(`phone.need.${need.reply ? 'reply' : need.kind}`)}</span> {agent && <Said>{agent.name}</Said>}
        {/* The question is at the end of it. */}
        {asks?.text && <Said className="line">{inOneLine(asks.text.split('\n').filter((l) => l.trim()).at(-1) ?? '')}</Said>}
        {question && <Said className="line">{question.q || question.card}</Said>}
        {/* What for, only to a phone that may answer it. */}
        {approval?.action && <Said className="line">{inOneLine(approval.tool)}</Said>}
        {need.why && <span className="line">{t(`phone.approval.why.${need.why}`)}</span>}
      </span>
    </>
  );
  return <li>{href ? <a className="row" href={href}>{inside}</a> : <div className="row">{inside}</div>}</li>;
}

function JobRow({ job, snapshot }: { job: PhoneJob; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const time = useTime();
  const who = job.state === 'open' && !job.stopped ? atWork(job) : [];
  const held = job.behind ? null : jobHeld(job, snapshot);
  return (
    <li>
      <a className="row" href={hrefOf('job', job.id)}>
        <span className="grow">
          <Said className="line strong">{job.title || job.id}</Said>
          {job.state !== 'open' && job.result && <Said className="line">{job.result}</Said>}
          <span className="tag">{t(job.stopped && job.state === 'open' ? 'jobs.stopped.badge' : job.behind ? 'jobs.held.badge' : heldTag(held, job.stage))}</span>
          {job.closedAt && <span className="quiet"> {time(job.closedAt)}</span>}
          {held && <HeldLine held={held} snapshot={snapshot} />}
          {job.behind && <BehindLine behind={job.behind} snapshot={snapshot} />}
          {who.length > 0 && (
            <span className="faces">
              {who.map((id) => (
                <span key={id} className="who">
                  <Face character={snapshot.agents.find((a) => a.id === id)?.character} />
                  <Said>{nameOf(snapshot.agents, id, job)}</Said>
                </span>
              ))}
            </span>
          )}
        </span>
      </a>
    </li>
  );
}
