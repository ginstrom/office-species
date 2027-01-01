/** A job, an agent and a question, each on a page of its own, with what this phone may ask about it. */
import { useTranslation } from 'react-i18next';
import type { PhoneAgent, PhoneJob, PhoneSnapshot } from '../../shared/phone/protocol';
import { Face } from '../faces';
import { jobHeld, nameOf, questionOf } from '../../shared/phoneClient/model';
import { hrefOf } from '../../shared/phoneClient/routes';
import { engineName, Said, useTime } from '../text';
import { AgentControls, AnswerControls, AnswerLines, GoOnControls, ReplyControls, useMayCommand, useSentFrom } from './Commands';
import { BehindLine, HeldLine, heldTag } from './Held';

/** The page's thing is over or was never here. A job may also be one of those `left` out of what the phone was sent. */
export function Gone({ left = 0 }: { left?: number }) {
  const { t } = useTranslation();
  return <p>{t(left > 0 ? 'phone.left.job' : 'phone.gone')}</p>;
}

/** A link opens only if it's https. A file is on the computer. */
function Link({ link }: { link: string }) {
  const { t } = useTranslation();
  if (/^https:\/\//i.test(link)) {
    return <p><a className="open" href={link} target="_blank" rel="noreferrer">{t('jobs.card.openPage')}</a><Said className="path">{link}</Said></p>;
  }
  return <p><Said className="path">{link}</Said><span className="quiet">{t('phone.onComputer')}</span></p>;
}

export function JobPage({ job, snapshot }: { job: PhoneJob; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const time = useTime();
  const name = (id?: string): string => nameOf(snapshot.agents, id, job);
  const cutOff = job.state === 'open' && job.stopped;
  const held = job.behind ? null : jobHeld(job, snapshot);
  return (
    <article>
      <h1><Said>{job.title || job.id}</Said></h1>
      <p><span className="tag">{t(cutOff ? 'jobs.stopped.badge' : job.behind ? 'jobs.held.badge' : heldTag(held, job.stage))}</span></p>
      {held && (
        <p className="notice">
          <HeldLine held={held} snapshot={snapshot} />
          {held.approval && <a className="open" href={hrefOf('approval', held.approval)}>{t('phone.approval.open')}</a>}
        </p>
      )}
      {job.behind && (
        <p className="notice">
          <BehindLine behind={job.behind} snapshot={snapshot} />
          <a className="open" href={hrefOf('job', job.behind.job)}>{t('phone.held.see')}</a>
        </p>
      )}
      {cutOff && <p>{t('jobs.stopped.what')}</p>}
      <ReplyControls job={job} snapshot={snapshot} />
      <GoOnControls job={job} snapshot={snapshot} />
      {job.result && <p className="result"><Said>{job.result}</Said></p>}
      {job.link && <Link link={job.link} />}
      {job.joined && <p>{t('jobs.joinedTo', { job: job.joined })}</p>}
      <ul className="list">
        {job.pieces.map((piece) => (
          <li key={piece.id} className="row">
            {piece.owner && <Face character={snapshot.agents.find((a) => a.id === piece.owner)?.character} />}
            <span className="grow">
              <Said className="line">{piece.title}</Said>
              <span className="tag">
                {t(job.stopped?.agents.includes(piece.owner ?? '') && (piece.state === 'assigned' || piece.state === 'working') ? 'jobs.stopped.badge'
                  : piece.state === 'blocked' && piece.question ? 'jobs.stage.question' : `jobs.piece.${piece.state}`)}
              </span>{' '}
              {piece.owner ? <Said>{name(piece.owner)}</Said> : <span>{t('jobs.nobody')}</span>}
              {piece.attempt > 1 && <span> · {t('jobs.attempt', { count: piece.attempt })}</span>}
            </span>
          </li>
        ))}
      </ul>
      <h2>{t('jobs.history')}</h2>
      <ol className="history">
        {job.events.map((e) => (
          <li key={e.seq}>
            <time className="quiet" dateTime={e.at}>{time(e.at)}</time>{' '}
            <Said>{t(`jobs.event.${e.kind}`, { who: name(e.agent), what: job.pieces.find((p) => p.id === e.piece)?.title ?? '' })}</Said>
          </li>
        ))}
      </ol>
    </article>
  );
}

export function AgentPage({ agent, snapshot }: { agent: PhoneAgent; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const control = snapshot.controls.find((c) => c.agent === agent.id);
  const waiting = snapshot.needs.filter((n) => n.agent === agent.id);
  return (
    <article>
      <header className="row">
        <Face character={agent.character} />
        <span className="grow">
          <h1><Said>{agent.name}</Said></h1>
          <Said>{agent.title}</Said>
        </span>
      </header>
      <dl>
        <dt>{t('phone.agent.engine')}</dt><dd><Said>{engineName(agent.engine)}</Said></dd>
        <dt>{t('phone.agent.state')}</dt><dd>{t(`phone.agent.states.${agent.state}`)}</dd>
        {agent.work && <><dt>{t('phone.agent.work')}</dt><dd><Said>{agent.work}</Said></dd></>}
      </dl>
      {control?.paused && <p>{t('phone.agent.paused')}</p>}
      {control?.stopping && <p>{t('phone.agent.stopping')}</p>}
      {!!control?.steers && <p>{t('phone.agent.steers', { count: control.steers })}</p>}
      <AgentControls agent={agent} snapshot={snapshot} />
      {waiting.map((need) => (
        <p key={need.id} className="notice">
          <span className="tag">{t(`phone.need.${need.reply ? 'reply' : need.kind}`)}</span>{' '}
          {need.reply && need.job ? <a className="open" href={hrefOf('job', need.job)}>{t('phone.held.see')}</a>
            : need.approval ? <a className="open" href={hrefOf('approval', need.approval)}>{t('phone.approval.open')}</a>
            : need.why ? t(`phone.approval.why.${need.why}`)
              : need.kind !== 'question' && t('phone.atComputer')}
        </p>
      ))}
    </article>
  );
}

export function QuestionPage({ id, snapshot }: { id: string; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const time = useTime();
  const need = snapshot.needs.find((n) => n.id === id);
  const question = need && questionOf(snapshot.questions, need);
  const may = useMayCommand();
  const sent = useSentFrom(id);
  // Answered from here: how that went is what's left to say.
  if (!question) return sent ? <AnswerLines need={id} /> : <Gone />;
  // A question shown without its own words can't be answered from here.
  const answers = may && question.ref.q !== '';
  const agent = snapshot.agents.find((a) => a.id === question.agent);
  return (
    <article>
      <h1><Said>{question.card}</Said></h1>
      {agent && <p className="row"><Face character={agent.character} /><Said>{agent.name}</Said></p>}
      <p className="question"><Said>{question.q}</Said></p>
      {answers ? <AnswerControls key={id} question={question} need={id} /> : (
        <>
          {question.options && (
            <>
              {question.multi && <p className="quiet">{t('askMe.pickAny')}</p>}
              <ul className="list">
                {question.options.map((option, i) => (
                  <li key={`${i} ${option.label}`} className="option">
                    <Said className="line strong">{option.label}</Said>
                    {question.recommended === i && <span className="tag">{t('askMe.recommended')}</span>}
                    {option.detail && <Said className="line">{option.detail}</Said>}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="notice">{t('phone.atComputer')}</p>
        </>
      )}
      <AnswerLines need={id} />
      {question.earlier.length > 0 && (
        <>
          <h2>{t('phone.earlier')}</h2>
          <ul className="list">
            {question.earlier.map((past, i) => (
              <li key={i} className="option">
                <Said className="line">{past.q}</Said>
                <Said className="line strong">{past.a}</Said>
                {past.answeredAt && <span className="quiet">{time(past.answeredAt)}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}
