import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { stageOf, type JobStage } from '@shared/jobShow';
import { unfinished, type GoOnHow, type GoOnProblem, type Job, type JobBehind, type JobPiece } from '@shared/jobs';
import { useBehind, useJobs } from '@/store/jobs';
import { useStore } from '@/store/store';
import { PixelButton } from './PixelButton';
import { JobLink, usePeople } from './ResultsCard';
import { CoverSheet } from './Signs';
import { SpritePortrait } from './SpritePortrait';

const COLOR: Record<JobStage | JobPiece['state'], string> = {
  asked: 'var(--cth-cream-200)', waiting: 'var(--cth-cream-200)', assigned: 'var(--cth-cream-200)', planned: 'var(--cth-cream-200)',
  working: 'var(--cth-sky)', finishing: 'var(--cth-lemon)', reply: 'var(--cth-lemon)', finished: 'var(--cth-mint)', delivered: 'var(--cth-mint)',
  blocked: 'var(--cth-coral)', question: 'var(--cth-coral)', returned: 'var(--cth-coral)',
  failed: 'var(--cth-coral)', dropped: 'var(--cth-ink-100)', dismissed: 'var(--cth-ink-100)', joined: 'var(--cth-ink-100)', lapsed: 'var(--cth-ink-100)'
};
/** Finished jobs listed before "show all". */
const RECENT = 10;

/** Each request: who has what, what's stuck, and whether the bear has handed it over. */
export function JobsTab() {
  const { t } = useTranslation();
  const jobs = useJobs();
  const behind = useBehind();
  const [all, setAll] = useState(false);
  const [going, setGoing] = useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = useState<Record<string, GoOnProblem[]>>({});
  const goOn = async (id: string, how?: GoOnHow): Promise<void> => {
    setGoing((now) => new Set(now).add(id));
    try {
      const answer = await window.cth.jobsCarryOn(id, how);
      setProblems((now) => ({ ...now, [id]: answer.problems }));
    } finally { setGoing((now) => new Set([...now].filter((j) => j !== id))); }
  };
  const newest = [...jobs].reverse();
  const stopped = newest.filter((j) => j.state === 'open' && j.stopped);
  const open = [...stopped, ...newest.filter((j) => j.state === 'open' && !j.stopped)];
  const closed = newest.filter((j) => j.state !== 'open' && (all || j.state === 'delivered' || j.state === 'failed'));
  const shown = all ? closed : closed.slice(0, RECENT);
  const hidden = jobs.length - open.length - shown.length;
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10, background: 'var(--cth-paper-200)' }}>
      <Heading>{t('jobs.open', { count: open.length })}</Heading>
      {stopped.length > 1 && <div><PixelButton size="sm" onClick={() => { for (const j of stopped) void goOn(j.id); }}>{t('jobs.stopped.goOnAll', { count: stopped.length })}</PixelButton></div>}
      {open.length === 0 && <p style={{ margin: 0, fontSize: 13, color: 'var(--cth-ink-700)' }}>{t('jobs.none')}</p>}
      {open.map((job) => <JobCard key={job.id} job={job} behind={behind[job.id] && <Behind job={job} behind={behind[job.id]} title={jobs.find((j) => j.id === behind[job.id].job)?.title || behind[job.id].job} />} waits={!!behind[job.id]} stopped={job.stopped && <Stopped job={job} problems={problems[job.id] ?? NONE} busy={going.has(job.id)} goOn={(how) => void goOn(job.id, how)} />} />)}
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

const NONE: GoOnProblem[] = [];
const clockIn = (language: string): Intl.DateTimeFormat => new Intl.DateTimeFormat(language === 'qps' ? 'en' : language, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function JobCard({ job, stopped, behind, waits }: { job: Job; stopped?: React.ReactNode; behind?: React.ReactNode; waits?: boolean }) {
  const { t, i18n } = useTranslation();
  const people = usePeople();
  const [history, setHistory] = useState(false);
  const who = people.find;
  const name = (id?: string): string => people.name(job, id);
  const stage = stageOf(job);
  const cutOff = (p: JobPiece): boolean => !!p.owner && !!job.stopped?.includes(p.owner) && unfinished(p);
  const clock = clockIn(i18n.language);
  return (
    <section data-job={job.id} style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)' }}>
      <header style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: '20px', fontWeight: 700, overflowWrap: 'anywhere' }}>{job.title || job.id}</span>
        <Badge state={job.stopped || waits ? 'blocked' : stage}>{t(job.stopped ? 'jobs.stopped.badge' : waits ? 'jobs.held.badge' : `jobs.stage.${stage}`)}</Badge>
      </header>
      {stopped}
      {behind}
      {job.asks && job.state === 'open' && <Asks text={job.asks.text} who={name(job.asks.by)} />}
      {job.result && (job.state === 'failed' ? <p style={{ margin: 0, fontSize: 13, lineHeight: '20px', overflowWrap: 'anywhere' }}>{job.result}</p> : <CoverSheet><p style={{ margin: 0, fontSize: 13, lineHeight: '20px', overflowWrap: 'anywhere' }}>{job.result}</p></CoverSheet>)}
      {job.joined && <p style={{ margin: 0, fontSize: 12 }}>{t('jobs.joinedTo', { job: job.joined })}</p>}
      {job.pieces.map((piece) => (
        <div key={piece.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>{who(piece.owner) && <SpritePortrait character={who(piece.owner)!.character} scale={1} />}</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={piece.title}>{piece.title}</span>
            <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{name(piece.owner)}{piece.attempt > 1 && ` · ${t('jobs.attempt', { count: piece.attempt })}`}</span>
          </span>
          <Badge state={cutOff(piece) ? 'blocked' : piece.state}>{t(cutOff(piece) ? 'jobs.stopped.badge' : piece.state === 'blocked' && piece.question ? 'jobs.stage.question' : `jobs.piece.${piece.state}`)}</Badge>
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

/** The bear stopped with it still open: what he said, and where to answer. */
function Asks({ text, who }: { text?: string; who: string }) {
  const { t } = useTranslation();
  return (
    <div data-asks style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, lineHeight: '20px' }}>
      <span>{t('jobs.reply.line', { who })}</span>
      {text && <p style={{ margin: 0, maxHeight: 160, overflowY: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', paddingInlineStart: 8, boxShadow: 'inset 2px 0 0 var(--cth-ink-300)' }}>{text}</p>}
      <span style={{ color: 'var(--cth-ink-500)' }}>{t('jobs.reply.how', { who })}</span>
    </div>
  );
}

/** Nobody starts this one until the job in its way is gone on with or closed, which is done on that job's card. */
function Behind({ job, behind, title }: { job: Job; behind: JobBehind; title: string }) {
  const { t } = useTranslation();
  const people = usePeople();
  const see = (): void => { document.querySelector(`[data-job="${behind.job}"]`)?.scrollIntoView({ block: 'nearest' }); };
  return (
    <div data-held-notice style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, fontSize: 13, lineHeight: '20px' }}>
      <span>{t('jobs.held.line', { title, who: people.name(job, behind.agent) })}</span>
      <PixelButton variant="secondary" size="sm" onClick={see}>{t('jobs.held.see')}</PixelButton>
    </div>
  );
}

/** Cut off when the app closed: how far it got, the button to go on, and anything to settle first. */
function Stopped({ job, problems, busy, goOn }: { job: Job; problems: GoOnProblem[]; busy: boolean; goOn: (how?: GoOnHow) => void }) {
  const { t, i18n } = useTranslation();
  const people = usePeople();
  const updateAgent = useStore((s) => s.updateAgent);
  const clock = clockIn(i18n.language);
  const name = (id?: string): string => people.name(job, id);
  const steps = job.pieces.filter((p) => unfinished(p) && p.seen);
  // It may be further down than the button that was pressed.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (problems.length) box.current?.scrollIntoView({ block: 'nearest' }); }, [problems]);
  const choose = async (agent: string): Promise<void> => {
    const picked = await window.cth.chooseFolder();
    if (!picked.ok) return;
    // Where they work from now on, so a later start doesn't go back to the old folder.
    updateAgent(agent, { cwd: picked.path, worktreePath: undefined });
    goOn({ folders: { [agent]: picked.path } });
  };
  const fresh = (agent: string): void => { if (window.confirm(t('jobs.stopped.freshSure', { who: name(agent) }))) goOn({ fresh: [agent] }); };
  return (
    <div ref={box} data-stopped={job.id} style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, lineHeight: '18px', background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)' }}>
      <span>{t('jobs.stopped.what')}</span>
      {steps.map((p) => <span key={p.id}>{t('jobs.stopped.step', { who: name(p.owner), tool: p.seen!.tool, when: clock.format(new Date(p.seen!.at)) })}</span>)}
      {!problems.length && <span>{t('jobs.stopped.next')}</span>}
      {problems.map((p) => (
        <div key={p.agent} role="alert" data-problem={p.kind} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, background: 'var(--cth-paper-100)', overflowWrap: 'anywhere' }}>
          <span>{t(`jobs.stopped.problem.${p.kind}`, { ...p, who: name(p.agent) })}</span>
          {(p.kind === 'gone' || p.kind === 'changed' || p.kind === 'session') && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {p.kind !== 'session' && <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => void choose(p.agent)}>{t('jobs.stopped.choose')}</PixelButton>}
              {p.kind !== 'gone' && <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => fresh(p.agent)}>{t('jobs.stopped.fresh')}</PixelButton>}
            </div>
          )}
        </div>
      ))}
      <div><PixelButton size="sm" disabled={busy} dataAttrs={{ 'data-go-on': job.id }} onClick={() => goOn()}>{t(busy ? 'jobs.stopped.going' : problems.length ? 'jobs.stopped.again' : 'jobs.stopped.goOn')}</PixelButton></div>
    </div>
  );
}
