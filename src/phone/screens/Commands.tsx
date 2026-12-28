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
import type { PhoneCommands, SentCommand, Target } from '../commands';
import type { PhoneView } from '../connection';
import { nameOf } from '../model';
import { hrefOf } from '../routes';
import { Said, useTime } from '../text';

export const CommandsContext = createContext<{ commands?: PhoneCommands; view?: PhoneView }>({});

const nothing: readonly SentCommand[] = [];
const never = () => () => {};

/** Null: this phone may only look. `off`: it isn't connected, so nothing can be pressed. */
function useCommands() {
  const { commands, view } = useContext(CommandsContext);
  const list = () => commands?.list() ?? nothing;
  const sent = useSyncExternalStore(commands ? (cb) => commands.subscribe(cb) : never, list, list);
  if (!commands || !view?.can.includes('command')) return null;
  return { commands, sent, off: view.link !== 'connected', offOr: (target: Target) => view.link !== 'connected' || commands.busy(target) };
}
export const useMayCommand = (): boolean => useCommands() !== null;

/** How far one command got, in words. Read out as it changes. */
function Line({ command, idle, job }: { command?: SentCommand; idle?: boolean; job?: PhoneJob }) {
  const { t } = useTranslation();
  const time = useTime();
  let words = '';
  if (command) {
    const { stage, reason, detail, a } = command;
    if (stage !== 'refused') words = t(`phone.command.stage.${stage}`);
    else if (reason === 'answered') {
      words = t(`phone.command.${detail?.by === 'phone' ? 'answeredPhone' : 'answeredDesktop'}`, { time: detail?.at ? time(detail.at) : '' });
    } else words = t(`phone.command.refused.${reason ?? 'failed'}`);
    if (stage === 'acknowledged' && (a === 'steer' || a === 'stop')) words += ` ${t(`phone.command.${idle ? 'nextTurn' : 'nextStep'}`)}`;
  }
  return (
    <p role="status" className="quiet">
      {words}
      {job && <> <a className="open" href={hrefOf('job', job.id)}>{t('phone.command.openJob')}</a></>}
    </p>
  );
}

/** A box, its button, and nothing that sends by itself. */
function Box({ label, value, max, rows = 3, write }: { label: string; value: string; max: number; rows?: number; write: (text: string) => void }) {
  return (
    <label className="command">
      <span>{label}</span>
      <textarea rows={rows} maxLength={max} value={value} onChange={(e) => write(e.target.value)} />
    </label>
  );
}

export function TellBear({ snapshot }: { snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const can = useCommands();
  if (!can) return null;
  const target: Target = { a: 'tell-bear' };
  const { text } = can.commands.draft(target);
  const last = can.commands.latest(target);
  return (
    <section>
      <h2>{t('phone.command.tell.title')}</h2>
      <Box label={t('phone.command.tell.label')} value={text} max={PHONE_LIMITS.tellChars} write={(next) => can.commands.write(target, { text: next })} />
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
        max={PHONE_LIMITS.answerChars - picked - 10} write={(next) => can.commands.write(target, { text: next })} />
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
  const bear = snapshot.agents.find((a) => a.bear)?.name ?? '';
  const target: Target = { a: 'reply', job: job.id };
  const asks = job.state === 'open' ? job.asks : undefined;
  const last = can?.commands.latest(target);
  if (!asks) return last ? <Line command={last} /> : null;
  const text = can?.commands.draft(target).text ?? '';
  return (
    <section>
      <p className="notice">{t('phone.reply.line', { who: bear })}</p>
      {asks.text && <p className="question said"><Said>{asks.text}</Said></p>}
      {can ? (
        <>
          <Box label={t('phone.reply.label')} value={text} max={PHONE_LIMITS.answerChars} write={(next) => can.commands.write(target, { text: next })} />
          <button type="button" disabled={can.offOr(target) || !text.trim()}
            onClick={() => can.commands.send({ a: 'reply', job: job.id, since: asks.at, text: text.trim() })}>
            {t('phone.reply.send')}
          </button>
          <Line command={last} />
        </>
      ) : <p className="quiet">{t('phone.atComputer')}</p>}
    </section>
  );
}

/** How the answers sent from a question's page went, which it goes on saying after the question is gone. */
export function AnswerLines({ need }: { need: string }) {
  const can = useCommands();
  const last = can && [...can.sent].reverse().find((c) => c.page === need);
  return last ? <Line command={last} /> : null;
}
export function useSentFrom(need: string): boolean {
  return !!useCommands()?.sent.some((c) => c.page === need);
}

export function AgentControls({ agent, snapshot }: { agent: PhoneAgent; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const can = useCommands();
  const [asking, setAsking] = useState(false);
  const start = agent.start;
  if (!can || !start) return null;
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
  const idle = agent.state === 'idle' || agent.state === 'asleep';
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
          <button type="button" onClick={() => setAsking(false)}>{t('common.cancel')}</button>
        </div>
      )}
      <Line command={can.commands.latest({ a: 'pause', agent: agent.id })} />
      <Line command={can.commands.latest({ a: 'stop', agent: agent.id })} idle={idle} />
      {offered && (
        <>
          <Box label={t('phone.command.steer.label')} value={text} max={PHONE_LIMITS.steerChars} write={(next) => can.commands.write(target, { text: next })} />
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
  // Who was confirmed for a new session, and for which cut-off: a later one is asked about again.
  const [fresh, setFresh] = useState<{ seq: number; agents: string[] }>({ seq: -1, agents: [] });
  const [asking, setAsking] = useState<string | null>(null);
  if (!can) return null;
  const target: Target = { a: 'go-on', job: job.id };
  const last = can.commands.latest(target);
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
              <button type="button" onClick={() => setAsking(null)}>{t('common.cancel')}</button>
            </>
          ) : (
            <button type="button" disabled={can.offOr(target)} onClick={() => setAsking(problem.agent)}>{t('jobs.stopped.fresh')}</button>
          ))}
        </div>
      ))}
    </>
  );
}
