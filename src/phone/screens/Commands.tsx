/**
 * What a phone with permission can ask of the office (design 4.4), and how far
 * each command got. Nothing here sends on Enter, so the Enter that picks a kanji
 * stays in the box. Every command starts with a tap on its button.
 */
import { createContext, useContext, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { composeAnswer, togglePick } from '../../shared/humanQuestion';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import type { PhoneAgent, PhoneJob, PhoneQuestion, PhoneSnapshot } from '../../shared/phone/protocol';
import { slotOf, type PhoneCommands, type SentCommand, type Target } from '../../shared/phoneClient/commands';
import type { PhoneView } from '../../shared/phoneClient/connection';
import { nameOf } from '../../shared/phoneClient/model';
import { hrefOf } from '../../shared/phoneClient/routes';
import { Said, useTime } from '../text';

export const CommandsContext = createContext<{ commands?: PhoneCommands; view?: PhoneView }>({});

const nothing: readonly SentCommand[] = [];
const never = () => () => {};

function useSent(): readonly SentCommand[] {
  const { commands } = useContext(CommandsContext);
  const list = () => commands?.list() ?? nothing;
  return useSyncExternalStore(commands ? (cb) => commands.subscribe(cb) : never, list, list);
}

const latestOf = (sent: readonly SentCommand[], target: Target): SentCommand | undefined => {
  const slot = slotOf(target);
  return [...sent].reverse().find((c) => c.slot === slot);
};

/** Null: this phone may only look. `off`: it isn't connected, so nothing can be pressed. */
function useCommands() {
  const { commands, view } = useContext(CommandsContext);
  const sent = useSent();
  if (!commands || !view?.can.includes('command')) return null;
  return { commands, sent, off: view.link !== 'connected', offOr: (target: Target) => view.link !== 'connected' || commands.busy(target) };
}
export const useMayCommand = (): boolean => useCommands() !== null;

/** How far one command got, in words. Read out as it changes. */
function Line({ command, idle, job }: { command?: SentCommand; idle?: boolean; job?: PhoneJob }) {
  const { t } = useTranslation();
  const time = useTime();
  const { commands, view } = useContext(CommandsContext);
  const off = view?.link !== 'connected';
  if (!command) return <p role="status" className="quiet" />;
  const { stage, reason, detail, a, checking, reviewed } = command;
  let words = '';
  if (checking) {
    words = t('phone.command.checking');
  } else if (stage !== 'refused') {
    words = t(`phone.command.stage.${stage}`);
  } else if (reason === 'answered') {
    words = t(`phone.command.${detail?.by === 'phone' ? 'answeredPhone' : 'answeredDesktop'}`, { time: detail?.at ? time(detail.at) : '' });
  } else {
    words = t(`phone.command.refused.${reason ?? 'failed'}`);
  }
  if (!checking && stage === 'acknowledged' && (a === 'steer' || a === 'stop')) {
    words += ` ${t(`phone.command.${idle ? 'nextTurn' : 'nextStep'}`)}`;
  }
  const needsReview = !checking && stage === 'unknown' && !reviewed;
  if (!needsReview) {
    return (
      <p role="status" className="quiet">
        {words}
        {job && <> <a className="open" href={hrefOf('job', job.id)}>{t('phone.command.openJob')}</a></>}
      </p>
    );
  }
  return (
    <div className="notice" role="alert">
      <p>
        {words}
        {job && <> <a className="open" href={hrefOf('job', job.id)}>{t('phone.command.openJob')}</a></>}
      </p>
      <p className="quiet">{t('phone.command.unknownReview')}</p>
      {commands && (
        <button type="button" data-review-unknown disabled={off} onClick={() => commands.review(command.id)}>
          {t('phone.command.reviewConfirm')}
        </button>
      )}
    </div>
  );
}

/** A box, its button, and nothing that sends by itself. */
function Box({ label, value, max, rows = 3, disabled, write }: { label: string; value: string; max: number; rows?: number; disabled?: boolean; write: (text: string) => void }) {
  return (
    <label className="command">
      <span>{label}</span>
      <textarea rows={rows} maxLength={max} disabled={disabled} value={value} onChange={(e) => write(e.target.value)} />
    </label>
  );
}

export function TellBear({ snapshot }: { snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const can = useCommands();
  const sent = useSent();
  const target: Target = { a: 'tell-bear' };
  const last = can ? can.commands.latest(target) : latestOf(sent, target);
  if (!can) return last ? <Line command={last} job={snapshot.jobs.find((j) => j.sent === last.id)} /> : null;
  const { text } = can.commands.draft(target);
  return (
    <section>
      <h2>{t('phone.command.tell.title')}</h2>
      <Box label={t('phone.command.tell.label')} value={text} max={PHONE_LIMITS.tellChars} disabled={can.off} write={(next) => can.commands.write(target, { text: next })} />
      <button type="button" disabled={can.offOr(target) || !text.trim()} onClick={() => can.commands.send({ a: 'tell-bear', text: text.trim() })}>
        {t('phone.command.tell.send')}
      </button>
      <Line command={last} job={last ? snapshot.jobs.find((j) => j.sent === last.id) : undefined} />
    </section>
  );
}

export function AnswerControls({ question, need }: { question: PhoneQuestion; need: string }) {
  const { t } = useTranslation();
  const can = useCommands();
  if (!can) return null;
  const { taskId, ref, options, multi } = question;
  const target: Target = { a: 'answer', taskId, ref };
  const { text, chosen } = can.commands.draft(target);
  // As the desktop writes it: the picked labels, then the note.
  const answer = composeAnswer(options, chosen, text);
  const picked = composeAnswer(options, chosen, '')?.length ?? 0;
  return (
    <>
      {options && (
        <>
          {multi && <p className="quiet">{t('askMe.pickAny')}</p>}
          <ul className="list">
            {options.map((option, i) => (
              <li key={`${i} ${option.label}`} className="option">
                <button type="button" className="pick" aria-pressed={chosen.includes(i)} disabled={can.off}
                  onClick={() => can.commands.write(target, { chosen: togglePick(multi, chosen, i) })}>
                  <Said>{option.label}</Said>
                </button>
                {question.recommended === i && <span className="tag">{t('askMe.recommended')}</span>}
                {option.detail && <Said className="line">{option.detail}</Said>}
              </li>
            ))}
          </ul>
        </>
      )}
      <Box label={t(options ? 'phone.command.answer.note' : 'phone.command.answer.text')} value={text}
        max={PHONE_LIMITS.answerChars - picked - 10} disabled={can.off} write={(next) => can.commands.write(target, { text: next })} />
      <button type="button" disabled={can.offOr(target) || !answer}
        onClick={() => answer && can.commands.send({ a: 'answer', taskId, ref, text: answer, ...(chosen.length ? { chosen } : {}) }, need)}>
        {t('phone.command.answer.send')}
      </button>
    </>
  );
}

/** What the bear said when he stopped, and the box that answers him. */
export function ReplyControls({ job, snapshot }: { job: PhoneJob; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const can = useCommands();
  const sent = useSent();
  const bear = snapshot.agents.find((a) => a.bear)?.name ?? '';
  const target: Target = { a: 'reply', job: job.id };
  const asks = job.state === 'open' ? job.asks : undefined;
  const last = can ? can.commands.latest(target) : latestOf(sent, target);
  if (!asks) return last ? <Line command={last} /> : null;
  const text = can?.commands.draft(target).text ?? '';
  return (
    <section>
      <p className="notice">{t('phone.reply.line', { who: bear })}</p>
      {asks.text && <p className="question said"><Said>{asks.text}</Said></p>}
      {can ? (
        <>
          <Box label={t('phone.reply.label')} value={text} max={PHONE_LIMITS.answerChars} disabled={can.off} write={(next) => can.commands.write(target, { text: next })} />
          <button type="button" disabled={can.offOr(target) || !text.trim()}
            onClick={() => can.commands.send({ a: 'reply', job: job.id, since: asks.at, text: text.trim() })}>
            {t('phone.reply.send')}
          </button>
          <Line command={last} />
        </>
      ) : (
        <>
          <p className="quiet">{t('phone.atComputer')}</p>
          {last && <Line command={last} />}
        </>
      )}
    </section>
  );
}

/** How the answers sent from a question's page went, which it goes on saying after the question is gone. */
export function AnswerLines({ need }: { need: string }) {
  const sent = useSent();
  const last = [...sent].reverse().find((c) => c.page === need);
  return last ? <Line command={last} /> : null;
}
export function useSentFrom(need: string): boolean {
  return useSent().some((c) => c.page === need);
}

export function AgentControls({ agent, snapshot }: { agent: PhoneAgent; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const can = useCommands();
  const sent = useSent();
  const [asking, setAsking] = useState(false);
  const start = agent.start;
  const idle = agent.state === 'idle' || agent.state === 'asleep';
  if (!can || !start) {
    const pause = latestOf(sent, { a: 'pause', agent: agent.id });
    const stop = latestOf(sent, { a: 'stop', agent: agent.id });
    const steer = latestOf(sent, { a: 'steer', agent: agent.id });
    if (!pause && !stop && !steer) return null;
    return (
      <section>
        {pause && <Line command={pause} />}
        {stop && <Line command={stop} idle={idle} />}
        {steer && <Line command={steer} idle={idle} />}
      </section>
    );
  }
  const control = snapshot.controls.find((c) => c.agent === agent.id);
  const at = { agent: agent.id, start };
  // What the engine can do, as the office last asked it. Null: it hasn't answered yet.
  const known = agent.engine === 'claude' || agent.engine === 'codex';
  const stop = known ? snapshot.features[agent.engine as 'claude' | 'codex']?.stop : undefined;
  const offered = stop?.state === 'available';
  const why = !known ? 'engineFeatures.reason.not-offered'
    : !stop || offered ? null
      : stop.reason ? `engineFeatures.reason.${stop.reason}` : `engineFeatures.state.${stop.state}`;
  const button = (a: 'pause' | 'resume' | 'stop', words: string, onClick = () => { can.commands.send({ a, ...at }); }) => (
    <button type="button" disabled={can.offOr({ a, agent: agent.id })} onClick={onClick}>{words}</button>
  );
  const target: Target = { a: 'steer', agent: agent.id };
  const { text } = can.commands.draft(target);
  return (
    <section>
      {why && <p className="quiet">{t(why)}</p>}
      <p className="actions">
        {offered && !control?.paused && button('pause', t('phone.command.pause'))}
        {(control?.paused || control?.stopping) && button('resume', t('phone.command.resume'))}
        {offered && !control?.stopping && !asking && button('stop', t('phone.command.stop'), () => setAsking(true))}
      </p>
      {asking && (
        <div className="notice" role="alertdialog" aria-label={t('phone.command.stopSure')}>
          <p>{t('phone.command.stopSure')}</p>
          {button('stop', t('phone.command.stopYes'), () => { if (can.commands.send({ a: 'stop', ...at })) setAsking(false); })}
          <button type="button" disabled={can.off} onClick={() => setAsking(false)}>{t('common.cancel')}</button>
        </div>
      )}
      <Line command={can.commands.latest({ a: 'pause', agent: agent.id })} />
      <Line command={can.commands.latest({ a: 'stop', agent: agent.id })} idle={idle} />
      {offered && (
        <>
          <Box label={t('phone.command.steer.label')} value={text} max={PHONE_LIMITS.steerChars} disabled={can.off} write={(next) => can.commands.write(target, { text: next })} />
          <button type="button" disabled={can.offOr(target) || !text.trim()} onClick={() => can.commands.send({ a: 'steer', ...at, text: text.trim() })}>
            {t('phone.command.steer.send')}
          </button>
        </>
      )}
      <Line command={can.commands.latest(target)} idle={idle} />
    </section>
  );
}

/** "Go on", on a job that was cut off. What is in the way is said in the desktop's words. */
export function GoOnControls({ job, snapshot }: { job: PhoneJob; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const can = useCommands();
  const sent = useSent();
  // Who was confirmed for a new session, and for which cut-off: a later one is asked about again.
  const [fresh, setFresh] = useState<{ seq: number; agents: string[] }>({ seq: -1, agents: [] });
  const [asking, setAsking] = useState<string | null>(null);
  const target: Target = { a: 'go-on', job: job.id };
  const last = can ? can.commands.latest(target) : latestOf(sent, target);
  if (!can) return last ? <Line command={last} /> : null;
  const who = (id: string): string => nameOf(snapshot.agents, id, job);
  const confirmed = fresh.seq === job.stopped?.seq ? fresh.agents : [];
  const goOn = (starting: string[]): void => {
    if (!job.stopped) return;
    can.commands.send({ a: 'go-on', job: job.id, stoppedSeq: job.stopped.seq, ...(starting.length ? { fresh: starting } : {}) });
  };
  const cutOff = job.state === 'open' && job.stopped;
  return (
    <>
      {cutOff && <button type="button" disabled={can.offOr(target)} onClick={() => goOn([])}>{t('jobs.stopped.goOn')}</button>}
      <Line command={last} />
      {cutOff && last?.detail?.problems?.map((problem, i) => (
        <div key={i} className="notice">
          <p><Said>{t(`jobs.stopped.problem.${problem.kind}`, { ...problem, who: who(problem.agent) })}</Said></p>
          {(problem.kind === 'session' || problem.kind === 'changed') && (asking === problem.agent ? (
            <>
              <p>{t('jobs.stopped.freshSure', { who: who(problem.agent) })}</p>
              <button type="button" disabled={can.offOr(target)} onClick={() => {
                const next = [...new Set([...confirmed, problem.agent])];
                setFresh({ seq: job.stopped!.seq, agents: next });
                setAsking(null);
                goOn(next);
              }}>{t('jobs.stopped.fresh')}</button>
              <button type="button" disabled={can.off} onClick={() => setAsking(null)}>{t('common.cancel')}</button>
            </>
          ) : (
            <button type="button" disabled={can.offOr(target)} onClick={() => setAsking(problem.agent)}>{t('jobs.stopped.fresh')}</button>
          ))}
        </div>
      ))}
    </>
  );
}
