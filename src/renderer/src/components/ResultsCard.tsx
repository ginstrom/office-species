import { useTranslation } from 'react-i18next';
import type { Job } from '@shared/jobs';
import type { EndingKind } from '@shared/jobEndings';
import { useStore } from '@/store/store';
import { showToast } from './toast';
import { PixelButton } from './PixelButton';
import { CoverSheet } from './Signs';
import { StampLedger } from './Souvenirs';
import { SpritePortrait } from './SpritePortrait';

/** Opens where the result is. A file is shown in its folder, never opened: an agent wrote the path. */
export function JobLink({ job }: { job: Job }) {
  const { t } = useTranslation();
  const link = job.link;
  if (!link) return null;
  const open = async (): Promise<void> => {
    const done = /^https:/i.test(link) ? await window.cth.openExternal(link) : await window.cth.revealPath(link);
    if (!done.ok) showToast(t('jobs.card.linkMissing', { link }), { tone: 'bad', wrap: true });
  };
  return <PixelButton variant="primary" size="sm" title={link} onClick={() => { void open(); }}>{t(/^https:/i.test(link) ? 'jobs.card.openPage' : 'jobs.card.showFile')}</PixelButton>;
}

/** Who people were, for names and faces. A temp who has left keeps the name. */
export function usePeople(): { find: (id?: string) => { name: string; character: Parameters<typeof SpritePortrait>[0]['character'] } | undefined; name: (job: Job, id?: string) => string } {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const away = useStore((s) => s.restorableAgents);
  const find = (id?: string) => agents.find((a) => a.id === id) ?? away.find((a) => a.id === id);
  return { find, name: (job, id) => find(id)?.name ?? (id && job.names?.[id]) ?? id ?? t('jobs.nobody') };
}

/**
 * How a job ended, or what it's waiting for, and what to do next. It stays until
 * you close it or the job moves on. The Jobs tab keeps the same facts.
 */
export function ResultsCard({ job, kind, more, onNext, onClose }: { job: Job; kind: EndingKind; more: number; onNext: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const people = usePeople();
  const { select, requestCommandCenterTab } = useStore.getState();
  const boss = useStore((s) => s.agents.find((a) => a.isGod)?.id);
  const stuck = job.pieces.find((p) => p.state === 'blocked' || p.state === 'returned');
  /** Work somebody has, or will find in their mail. Closing a job doesn't take it back. */
  const still = job.pieces.filter((p) => p.owner && (p.state === 'assigned' || p.state === 'working' || p.state === 'blocked'));
  const last = job.events.at(-1)?.agent;
  /** Whoever can say more about it. */
  const contact = kind === 'blocked' ? stuck?.owner : kind === 'dismissed' ? still[0]?.owner : job.by ?? boss;
  const known = contact && people.find(contact) ? contact : boss;
  const talk = (): void => {
    if (!known) return;
    select(known);
    if (known === boss) requestCommandCenterTab('terminal');
  };
  const tab = (name: string): void => { if (boss) select(boss); requestCommandCenterTab(name); };
  const next = kind !== 'delivered' && t(`jobs.card.next.${kind === 'dismissed' && still.length ? 'stillWorking' : kind}`, { who: people.name(job, known), what: stuck?.title ?? '' });
  const pieces = job.pieces.filter((p) => kind !== 'delivered' || p.state !== 'dropped');
  return (
    <section className="cth-results" data-kind={kind} data-results={job.id} aria-live="polite">
      <header>
        <strong>{t(`jobs.card.${kind}`)}</strong>
        <button type="button" onMouseDown={(e) => e.preventDefault()} aria-label={t('jobs.card.close')} title={t('jobs.card.close')} onClick={onClose}>×</button>
      </header>
      <div className="cth-results-body">
        <p className="cth-results-asked"><small>{t('jobs.card.asked')}</small>{job.title || job.id}</p>
        {job.result && (kind === 'delivered' ? <CoverSheet><p>{job.result}</p></CoverSheet> : <p className="cth-results-why">{job.result}</p>)}
        {pieces.length > 0 && (
          <ul>
            {pieces.map((p) => (
              <li key={p.id}>
                <span className="cth-results-face">{people.find(p.owner) && <SpritePortrait character={people.find(p.owner)!.character} scale={1} />}</span>
                <span><b>{people.name(job, p.owner)}</b> {p.title}</span>
                <small>{t(p.state === 'blocked' && p.question ? 'jobs.stage.question' : `jobs.piece.${p.state}`)}</small>
              </li>
            ))}
          </ul>
        )}
        {!pieces.length && last && kind === 'delivered' && <p><b>{people.name(job, last)}</b></p>}
        {next && <p className="cth-results-next">{next}</p>}
        {kind === 'delivered' && <StampLedger />}
      </div>
      <footer>
        {kind === 'delivered' && <JobLink job={job} />}
        {kind === 'question' && <PixelButton variant="primary" size="sm" onClick={() => tab('human')}>{t('jobs.card.answer')}</PixelButton>}
        {kind === 'failed' && <PixelButton variant="primary" size="sm" onClick={() => { useStore.getState().requestDispatchSeed(job.title); tab('floor'); }}>{t('jobs.card.askAgain')}</PixelButton>}
        {known && (kind !== 'dismissed' || still.length > 0) && <PixelButton variant="secondary" size="sm" onClick={talk}>{t('jobs.card.talk', { who: people.name(job, known) })}</PixelButton>}
        {more > 0 && <PixelButton variant="secondary" size="sm" onClick={onNext}>{t('jobs.card.more', { count: more })}</PixelButton>}
      </footer>
    </section>
  );
}
