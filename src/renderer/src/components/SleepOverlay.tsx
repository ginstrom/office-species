/**
 * A sleeping agent's terminal shows its saved last screen (terminalPool's
 * sleepScreen). This small box over it says the agent is sleeping and offers
 * Wake, which starts it again in the same session (`window.cth.wakeAgent`).
 * If the app closed in the middle of its work and that session or folder isn't
 * as it was, it says so, and only starts a new session once you agree.
 * While it wakes there is nothing to press. The orchestrator never sleeps.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useJobs } from '@/store/jobs';
import { useStore } from '@/store/store';
import { PixelButton } from './PixelButton';

const setWaking = (agentId: string, waking: boolean): void =>
  useStore.setState((s) => ({ agents: s.agents.map((a) => (a.id === agentId && (waking ? a.sleeping : a.waking) ? { ...a, waking } : a)) }));

/** Open the list of jobs, which is in the bear's panel. */
export function seeJobs(): void {
  const s = useStore.getState();
  const god = s.agents.find((a) => a.isGod)?.id;
  if (god) s.select(god);
  s.requestCommandCenterTab('jobs');
}

export function SleepOverlay({ ptyId }: { ptyId: string }) {
  const { t } = useTranslation();
  const agent = useStore((s) => s.agents.find((a) => a.ptyId === ptyId));
  const jobs = useJobs();
  const said = useStore((s) => (agent ? s.wakeProblems[agent.id] : undefined));
  // Once their work has gone on, whatever was wrong is over.
  const problem = agent && jobs.some((j) => j.state === 'open' && j.stopped?.includes(agent.id)) ? said : undefined;
  const [failed, setFailed] = useState(false);
  if (!agent || agent.isGod || !(agent.sleeping || agent.waking)) return null;
  const waking = agent.waking === true;
  const wake = async (fresh = false): Promise<void> => {
    setFailed(false);
    setWaking(agent.id, true);
    const r = await window.cth.wakeAgent(agent.id, true, fresh).catch(() => null);
    useStore.getState().noteWake(agent.id, r?.problem);
    if (r?.ok === true) return;
    // Not started: it says Sleeping again, and the registry's next read agrees.
    setWaking(agent.id, false);
    setFailed(!r?.problem);
  };
  const startFresh = (): void => { if (window.confirm(t('jobs.stopped.freshSure', { who: agent.name }))) void wake(true); };
  return (
    <div
      role="status"
      data-agent-sleep={waking ? 'waking' : 'sleeping'}
      style={{
        position: 'absolute', top: 12, insetInlineEnd: 12, zIndex: 3, maxWidth: 300,
        display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px',
        background: 'var(--cth-paper-100)', color: 'var(--cth-ink-700)',
        boxShadow: 'inset 0 0 0 1px var(--cth-ink-500), var(--cth-shadow-hard)'
      }}
    >
      <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px', textTransform: 'uppercase', color: 'var(--cth-ink-900)' }}>
        {waking ? t('pro.agentSleep.waking') : t('pro.status.sleeping')}
      </span>
      {(waking || !problem) && (
        <span style={{ fontSize: 12, lineHeight: '16px' }}>{waking ? t('pro.agentSleep.wakingDetail') : t('pro.agentSleep.detail')}</span>
      )}
      {failed && (
        <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-status-blocked)' }}>
          {t('pro.agentSleep.wakeFailed', { name: agent.name })}
        </span>
      )}
      {!waking && problem && (
        <div role="alert" data-wake-problem={problem.kind} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, fontSize: 12, lineHeight: '16px', overflowWrap: 'anywhere' }}>
          <span>{t(`jobs.stopped.problem.${problem.kind}`, { ...problem, who: agent.name })}</span>
          {(problem.kind === 'session' || problem.kind === 'changed') && <PixelButton variant="secondary" size="sm" onClick={startFresh}>{t('jobs.stopped.fresh')}</PixelButton>}
          <PixelButton variant="secondary" size="sm" onClick={seeJobs}>{t('jobs.stopped.see')}</PixelButton>
        </div>
      )}
      {!waking && (
        <PixelButton
          variant="primary"
          size="sm"
          onClick={() => { void wake(); }}
          title={t('pro.agentSleep.wakeTitle', { name: agent.name })}
          dataAttrs={{ 'data-agent-wake': '' }}
          style={{ alignSelf: 'flex-start' }}
        >
          {t('pro.agentSleep.wake')}
        </PixelButton>
      )}
    </div>
  );
}
