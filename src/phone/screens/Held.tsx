/**
 * SOMEBODY WAITS FOR AN ANSWER: said over whatever page is open while a request
 * is held, and on each job that waits because of it.
 */
import { useTranslation } from 'react-i18next';
import type { PhoneJob, PhoneSnapshot } from '../../shared/phone/protocol';
import { nameOf, type JobHeld } from '../../shared/phoneClient/model';
import { hrefOf, type Route } from '../../shared/phoneClient/routes';

/** The oldest held request. Not over a live request's own page, where it would move the buttons. */
export function HeldBanner({ snapshot, route }: { snapshot: PhoneSnapshot; route: Route }) {
  const { t } = useTranslation();
  const [oldest] = [...snapshot.approvals].sort((a, b) => a.at - b.at);
  if (!oldest || (route.page === 'approval' && snapshot.approvals.some((a) => a.id === route.id))) return null;
  return (
    <p className="held" role="alert">
      {/* Two short lines, so that it fits the header at any text size: only a very long name is cut. */}
      <a href={hrefOf('approval', oldest.id)}>
        <span className="who">{nameOf(snapshot.agents, oldest.agent)}</span> <span>{t('phone.held.waiting')}</span>
      </a>
    </p>
  );
}

/** The job's tag: what holds it up, or else, when nothing says this one is held, how far it has got. */
export const heldTag = (held: JobHeld | null, stage: PhoneJob['stage']): string =>
  held?.queued ? 'phone.held.tag.queued' : held?.sure ? `phone.held.tag.${held.kind}` : `jobs.stage.${stage}`;

export function HeldLine({ held, snapshot }: { held: JobHeld; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const key = held.closed ? 'officeClosed' : held.notTaken ? 'notTaken' : held.queued ? (held.kind === 'approval' ? 'queuedApproval' : 'queuedTerminal') : held.kind;
  return <span className="line">{t(`phone.held.${key}`, { agent: nameOf(snapshot.agents, held.agent) })}</span>;
}

/** A job nobody will start until another, cut off when the app closed, is gone on with or closed. */
export function BehindLine({ behind, snapshot }: { behind: NonNullable<PhoneJob['behind']>; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const title = snapshot.jobs.find((j) => j.id === behind.job)?.title || behind.job;
  return <span className="line">{t('phone.held.behind', { title, who: nameOf(snapshot.agents, behind.agent) })}</span>;
}
