import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { stageOf, type JobStage } from '@shared/jobShow';
import type { Job, JobPiece } from '@shared/jobs';
import { useJobs } from '@/store/jobs';
import { PixelButton } from './PixelButton';
import { JobLink, usePeople } from './ResultsCard';
import { CoverSheet } from './Signs';
import { SpritePortrait } from './SpritePortrait';

const COLOR: Record<JobStage | JobPiece['state'], string> = {
  asked: 'var(--cth-cream-200)', waiting: 'var(--cth-cream-200)', assigned: 'var(--cth-cream-200)', planned: 'var(--cth-cream-200)',
  working: 'var(--cth-sky)', finishing: 'var(--cth-lemon)', finished: 'var(--cth-mint)', delivered: 'var(--cth-mint)',
  blocked: 'var(--cth-coral)', question: 'var(--cth-coral)', returned: 'var(--cth-coral)',
  failed: 'var(--cth-coral)', dropped: 'var(--cth-ink-100)', dismissed: 'var(--cth-ink-100)', joined: 'var(--cth-ink-100)', lapsed: 'var(--cth-ink-100)'
};
/** Finished jobs listed before "show all". */
const RECENT = 10;

/** Each request: who has what, what's stuck, and whether the bear has handed it over. */
export function JobsTab() {
  const { t } = useTranslation();
  const jobs = useJobs();
  const [all, setAll] = useState(false);
  const newest = [...jobs].reverse();
  const open = newest.filter((j) => j.state === 'open');
  const closed = newest.filter((j) => j.state !== 'open' && (all || j.state === 'delivered' || j.state === 'failed'));
  const shown = all ? closed : closed.slice(0, RECENT);
  const hidden = jobs.length - open.length - shown.length;
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10, background: 'var(--cth-paper-200)' }}>
      <Heading>{t('jobs.open', { count: open.length })}</Heading>
      {open.length === 0 && <p style={{ margin: 0, fontSize: 13, color: 'var(--cth-ink-700)' }}>{t('jobs.none')}</p>}
      {open.map((job) => <JobCard key={job.id} job={job} />)}
      {shown.length > 0 && <Heading>{t('jobs.closed')}</Heading>}
      {shown.map((job) => <JobCard key={job.id} job={job} />)}
      {(hidden > 0 || all) && (
        <div><PixelButton variant="secondary" size="sm" onClick={() => setAll(!all)}>{all ? t('jobs.showLess') : t('jobs.showAll', { count: hidden })}</PixelButton></div>
      )}
    </div>
  );
}

const Heading = ({ children }: { children: React.ReactNode }) => (
  <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 700, color: 'var(--cth-ink-900)' }}>{children}</div>
);

const Badge = ({ state, children }: { state: JobStage | JobPiece['state']; children: React.ReactNode }) => (
  <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 5, padding: '1px 7px', fontSize: 11, lineHeight: '16px', color: 'var(--cth-ink-900)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)' }}>
    <span aria-hidden style={{ width: 8, height: 8, background: COLOR[state], boxShadow: 'inset 0 0 0 1px var(--cth-ink-500)' }} />{children}
  </span>
);

function JobCard({ job }: { job: Job }) {
  const { t, i18n } = useTranslation();
  const people = usePeople();
  const [history, setHistory] = useState(false);
  const who = people.find;
  const name = (id?: string): string => people.name(job, id);
  const stage = stageOf(job);
  const clock = new Intl.DateTimeFormat(i18n.language === 'qps' ? 'en' : i18n.language, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <section data-job={job.id} style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)' }}>
      <header style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: '20px', fontWeight: 700, overflowWrap: 'anywhere' }}>{job.title || job.id}</span>
        <Badge state={stage}>{t(`jobs.stage.${stage}`)}</Badge>
      </header>
      {job.result && (job.state === 'failed' ? <p style={{ margin: 0, fontSize: 13, lineHeight: '20px', overflowWrap: 'anywhere' }}>{job.result}</p> : <CoverSheet><p style={{ margin: 0, fontSize: 13, lineHeight: '20px', overflowWrap: 'anywhere' }}>{job.result}</p></CoverSheet>)}
      {job.joined && <p style={{ margin: 0, fontSize: 12 }}>{t('jobs.joinedTo', { job: job.joined })}</p>}
      {job.pieces.map((piece) => (
        <div key={piece.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>{who(piece.owner) && <SpritePortrait character={who(piece.owner)!.character} scale={1} />}</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={piece.title}>{piece.title}</span>
            <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{name(piece.owner)}{piece.attempt > 1 && ` · ${t('jobs.attempt', { count: piece.attempt })}`}</span>
          </span>
          <Badge state={piece.state}>{t(piece.state === 'blocked' && piece.question ? 'jobs.stage.question' : `jobs.piece.${piece.state}`)}</Badge>
        </div>
      ))}
      <footer style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--cth-ink-500)' }}>
        <span style={{ flex: 1 }}>{job.id} · {job.by && `${name(job.by)} · `}{clock.format(new Date(job.openedAt))}</span>
        <JobLink job={job} />
        <PixelButton variant="secondary" size="sm" onClick={() => setHistory(!history)}>{history ? t('jobs.hideHistory') : t('jobs.history')}</PixelButton>
        {job.state === 'open' && <PixelButton variant="secondary" size="sm" title={t('jobs.dismissHint')} onClick={() => { void window.cth.jobsDismiss(job.id); }}>{t('jobs.dismiss')}</PixelButton>}
      </footer>
      {history && (
        <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12, lineHeight: '18px' }}>
          {job.events.map((e) => (
            <li key={e.seq} style={{ display: 'flex', gap: 8 }}>
              <time dateTime={e.at} style={{ flexShrink: 0, color: 'var(--cth-ink-500)' }}>{clock.format(new Date(e.at))}</time>
              <span style={{ overflowWrap: 'anywhere' }}>{t(`jobs.event.${e.kind}`, { who: name(e.agent), what: job.pieces.find((p) => p.id === e.piece)?.title ?? '' })}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
