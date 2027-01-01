/**
 * ONE REQUEST, AND WHAT TO SAY TO IT (design 4.5): who asks, exactly what they
 * ask to do, what that means, and two buttons. The page shows the whole action
 * or offers no "Allow once".
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { PhoneApproval, PhoneSnapshot } from '../../shared/phone/protocol';
import { hasRtl, showAction, showText, type Line, type ShownAction, type ShownField } from '../../shared/showAction';
import { AllowGate, decide, inView, isPaused, reasonFor, stageWords } from '../../shared/phoneClient/approval';
import type { SentCommand } from '../../shared/phoneClient/commands';
import { Face } from '../faces';
import { flavorNow } from '../i18n';
import { hrefOf } from '../../shared/phoneClient/routes';
import { engineName, Said, useTime } from '../text';
import { CommandsContext } from './Commands';

/** Text of an agent's, line by line in the order it's written. A line of its own has a number; a wrapped one hasn't. */
function Code({ lines, mark }: { lines: Line[]; mark?: boolean }) {
  return (
    <div data-office className={lines.length > 1 || mark ? 'code numbered' : 'code'} dir="ltr">
      {lines.map((line, i) => (
        <div key={i} className="ln">
          {line.map((part, j) => ('code' in part ? <span key={j} className="cp">{part.code}</span> : <span key={j}>{part.text}</span>))}
          {!line.length && <br />}
        </div>
      ))}
    </div>
  );
}

function Field({ field }: { field: ShownField }) {
  const { t } = useTranslation();
  return (
    <div className="field">
      {field.known ? <p className="quiet">{t(`phone.approval.field.${field.known}`)}</p> : <Code lines={field.name} />}
      {field.literal && <p className="quiet">{t('phone.approval.literal')}</p>}
      {field.empty ? <p className="quiet">{t('phone.approval.empty')}</p> : <Code lines={field.value} />}
    </div>
  );
}

const nothing: readonly SentCommand[] = [];
const never = () => () => {};
/** The last answer sent about this request. */
function useAnswer(id: string): SentCommand | undefined {
  const { commands } = useContext(CommandsContext);
  const list = () => commands?.list() ?? nothing;
  const sent = useSyncExternalStore(commands ? (cb) => commands.subscribe(cb) : never, list, list);
  return [...sent].reverse().find((c) => c.a === 'approve' && c.page === id);
}

/** How the answer got on, read out as it changes. The stamp is for one that was applied. */
function Answered({ sent }: { sent?: SentCommand }) {
  const { t } = useTranslation();
  const time = useTime();
  const words = sent && stageWords(sent);
  return (
    <>
      <p role="status" className="quiet">{words && t(words.key, { time: words.at ? time(words.at) : '' })}</p>
      {sent?.stage === 'applied' && <p className="stamp" aria-hidden="true">{flavorNow().signs?.approved ?? '✓'}</p>}
    </>
  );
}

/** The office's time, looked at once a second. */
function useNow(offset: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now + offset;
}

const later = (cb: () => void, ms: number): (() => void) => {
  const timer = setTimeout(cb, ms);
  return () => clearTimeout(timer);
};

/** The two buttons, and the gate in front of the first. `pausedName`: the agent's, while it is paused or stopped and only "Deny" can be pressed. */
function Buttons({ approval, what, page, pausedName, end }: { approval: PhoneApproval; what: string; page: string; pausedName: string | null; end: React.RefObject<HTMLSpanElement | null> }) {
  const { t } = useTranslation();
  const { commands, view } = useContext(CommandsContext);
  const [gate] = useState(() => new AllowGate({ now: () => Date.now(), later }));
  useSyncExternalStore((cb) => gate.subscribe(cb), () => gate.state(), () => gate.state());
  useEffect(() => { gate.show(what, page); });
  useEffect(() => () => gate.close(), [gate]);
  useEffect(() => {
    // Brought to the front, or turned: what is on screen has just appeared. A browser's bar that comes and goes changes only the height.
    let width = window.innerWidth;
    const turned = (): void => { if (window.innerWidth !== width) { width = window.innerWidth; gate.again(); } };
    const front = (): void => { if (document.visibilityState === 'visible') gate.again(); };
    window.addEventListener('resize', turned);
    document.addEventListener('visibilitychange', front);
    return () => { window.removeEventListener('resize', turned); document.removeEventListener('visibilitychange', front); };
  }, [gate]);
  useEffect(() => {
    // Without it, the end is never seen and "Allow once" stays off.
    const mark = end.current;
    if (!mark || typeof IntersectionObserver === 'undefined') return;
    const look = (): void => {
      // Asked again a moment later, of the page as it is then.
      gate.look(what, () => {
        const now = window.visualViewport ?? { offsetLeft: 0, offsetTop: 0, width: window.innerWidth, height: window.innerHeight };
        return mark.isConnected && inView(mark.getBoundingClientRect(), now);
      });
    };
    const observer = new IntersectionObserver(look, { threshold: [0.99, 1] });
    observer.observe(mark);
    // The observer goes by the page's window, which a pinch zoom shows only a part of: look again as that part moves.
    const zoomed = window.visualViewport;
    zoomed?.addEventListener('scroll', look);
    zoomed?.addEventListener('resize', look);
    window.addEventListener('scroll', look, { passive: true });
    return () => {
      observer.disconnect();
      zoomed?.removeEventListener('scroll', look);
      zoomed?.removeEventListener('resize', look);
      window.removeEventListener('scroll', look);
    };
  }, [gate, what, end]);

  // Where the buttons are on the page. Scrolling leaves that alone; anything else that moves them starts the second again.
  const buttons = useRef<HTMLParagraphElement>(null);
  const placed = (): void => {
    const row = buttons.current;
    if (!row) return;
    // A line wider than its box is cut off there.
    gate.fits([...row.closest('article')!.querySelectorAll('.code .ln')].every((line) => line.scrollWidth <= line.clientWidth));
    const at = [...row.children].map((b) => {
      const box = b.getBoundingClientRect();
      return [box.left + window.scrollX, box.top + window.scrollY, box.width, box.height].map(Math.round);
    });
    // The page's height too: one that shrinks under somebody at its bottom moves everything on screen.
    gate.at(JSON.stringify([at, document.documentElement.scrollHeight]));
  };
  // After each drawing, and before it's painted; and when something else changes the page's height.
  useLayoutEffect(placed);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    // A frame later, as what is drawn for it changes the height again. A tap looks for itself.
    let frame = 0;
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(placed); });
    observer.observe(document.body);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [gate]);

  const sent = useAnswer(approval.id);
  if (!commands || !view?.can.includes('approve')) return null;
  const busy = commands.busy({ a: 'approve', approval: approval.id });
  const off = view.link !== 'connected' || busy;
  const ready = gate.ready(what, page);
  const paused = pausedName !== null;
  const tap = (decision: 'allow' | 'deny'): void => {
    // Once more, in case it moved since it was last looked at.
    placed();
    decide({ commands, now: () => Date.now(), id: approval.id, digest: approval.action!.digest, decision, ready: gate.ready(what, page) });
  };
  return (
    <>
      {/* Not beside a line that is cut off: resuming wouldn't help there. */}
      {paused && !gate.cut() && (
        <p id="allow-held" className="notice">
          {t('phone.approval.paused')}{' '}<a className="open" data-office href={hrefOf('agent', approval.agent)}>{pausedName}</a>
        </p>
      )}
      <p className="actions" ref={buttons}>
        {!gate.cut() && <button type="button" data-allow disabled={off || paused || !ready} aria-describedby={paused ? 'allow-held' : !off && !ready ? 'allow-waits' : undefined} onClick={() => tap('allow')}>{t('phone.approval.allow')}</button>}
        <button type="button" data-deny disabled={off} onClick={() => tap('deny')}>{t('phone.approval.deny')}</button>
      </p>
      {/* Always there: were it taken away, the page would get shorter as "Allow once" turns on, and the buttons move. */}
      {gate.cut() ? <p className="notice">{t('phone.approval.cannotShow')}</p>
        : <p id="allow-waits" className="quiet" style={{ visibility: !off && !paused && !ready ? 'visible' : 'hidden' }}>{t('phone.approval.allowWaits')}</p>}
      <Answered sent={sent} />
    </>
  );
}

function Means({ action }: { action: ShownAction }) {
  const { t } = useTranslation();
  // An MCP sentence holds the server's and the tool's own names.
  if (action.kind === 'mcp') return <p data-office>{t('phone.approval.means.mcp', { server: action.server, tool: action.mcpTool })}</p>;
  return <p>{t(`phone.approval.means.${action.kind}`)}</p>;
}

/** The request is no longer listed: how it was answered from here, or why it has to be answered at the computer. */
function Over({ id, was, snapshot }: { id: string; was?: PhoneApproval; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const sent = useAnswer(id);
  // The terminal has it now, if its agent's terminal is what waits.
  const why = was && reasonFor(snapshot.needs, was.agent, sent);
  return (
    <article>
      {why && <p className="notice" role="alert">{t(why === 'at-desk' ? 'phone.approval.back' : `phone.approval.why.${why}`)}</p>}
      <Answered sent={sent} />
      {!why && !sent && <p>{t('phone.gone')}</p>}
    </article>
  );
}

export function ApprovalPage({ id, snapshot }: { id: string; snapshot: PhoneSnapshot }) {
  const { t } = useTranslation();
  const { view } = useContext(CommandsContext);
  const approval = snapshot.approvals.find((a) => a.id === id);
  const was = useRef<PhoneApproval | undefined>(undefined);
  if (approval) was.current = approval;
  const end = useRef<HTMLSpanElement>(null);
  const now = useNow(view?.offset ?? 0);
  if (!approval) return <Over id={id} was={was.current} snapshot={snapshot} />;

  const agent = snapshot.agents.find((a) => a.id === approval.agent);
  const name = agent?.name ?? approval.agent;
  const { action: asked } = approval;
  const shown = asked ? showAction({ engine: approval.engine, tool: approval.tool, input: asked.input, reason: asked.reason }) : null;
  const left = Math.ceil((approval.until - now) / 1000);
  // What can't be shown may be too deep to be written out, and has nothing to allow.
  const what = shown ? JSON.stringify([id, asked]) : '';
  const paused = isPaused(snapshot, approval.agent);
  const page = JSON.stringify([paused, name, approval.helper, approval.engine, approval.tool, approval.same ?? 1, view?.link, view?.lang]);
  return (
    <article className="approval">
      <h1>{t('phone.approval.title')}</h1>
      <p className="row">
        <Face character={agent?.character ?? ''} />
        <span className="grow" data-office>{approval.helper ? t('phone.approval.helperOf', { agent: name }) : name}</span>
      </p>
      <dl>
        <dt>{t('phone.agent.engine')}</dt><dd><Said>{engineName(approval.engine)}</Said></dd>
        {asked && <><dt>{t('phone.approval.workspace')}</dt><dd><Code lines={showText(asked.cwd)} /></dd></>}
      </dl>
      {left <= 0 ? <p className="notice" role="alert">{t('phone.approval.why.timed-out')}</p> : (
        <>
          {(approval.same ?? 1) > 1 && <p className="notice">{t('phone.approval.same', { count: approval.same })}</p>}
          {!view?.can.includes('approve') ? <p className="notice">{t('phone.approval.noPermission')}</p>
            : !asked ? <p className="notice">{t('phone.approval.reconnect')}</p>
              : (
                <>
                  <h2>{t('phone.approval.action')}</h2>
                  {shown ? (
                    <>
                      <Code lines={shown.tool} />
                      {shown.fields.map((field, i) => <Field key={i} field={field} />)}
                      {(shown.rtl || hasRtl(asked.cwd)) && <p className="quiet">{t('phone.approval.rtl')}</p>}
                      <p className="end">{t('phone.approval.end')}<span ref={end} className="end-mark" aria-hidden="true" /></p>
                      <h2>{t('phone.approval.meaning')}</h2>
                      <Means action={shown} />
                      {shown.reason && <><h2>{t('phone.approval.agentSays')}</h2><Code lines={shown.reason} /></>}
                    </>
                  ) : <p className="notice">{t('phone.approval.cannotShow')}</p>}
                  {/* Digits of one width, so that counting down doesn't wrap the line differently. */}
                  {/* A screen reader reads a line again when it changes, so it's given one that changes once a minute. */}
                  <p className="left">
                    <span aria-hidden="true">{t('phone.approval.timeLeft', { minutes: Math.floor(left / 60), seconds: String(left % 60).padStart(2, '0') })}</span>
                    <span className="sr-only">{t('phone.approval.timeLeftMinutes', { minutes: Math.ceil(left / 60) })}</span>
                  </p>
                  {shown ? <Buttons key={what} approval={approval} what={what} page={page} pausedName={paused ? name : null} end={end} />
                    : <DenyOnly approval={approval} />}
                </>
              )}
        </>
      )}
    </article>
  );
}

/** What can't be shown can still be turned down. */
function DenyOnly({ approval }: { approval: PhoneApproval }) {
  const { t } = useTranslation();
  const { commands, view } = useContext(CommandsContext);
  const sent = useAnswer(approval.id);
  if (!commands || !view?.can.includes('approve')) return null;
  return (
    <>
      <button type="button" data-deny disabled={view.link !== 'connected' || commands.busy({ a: 'approve', approval: approval.id })}
        onClick={() => decide({ commands, now: () => Date.now(), id: approval.id, digest: approval.action!.digest, decision: 'deny', ready: false })}>
        {t('phone.approval.deny')}
      </button>
      <Answered sent={sent} />
    </>
  );
}
