import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useJobs } from '@/store/jobs';
import { useStore } from '@/store/store';
import { Icon } from './Icon';
import { PixelButton } from './PixelButton';

/** The app closed in the middle of some jobs, and they wait until the person says to go on. */
export function StoppedToast(): JSX.Element | null {
  const { t } = useTranslation();
  const count = useJobs().filter((j) => j.state === 'open' && j.stopped).length;
  const god = useStore((s) => s.agents.find((a) => a.isGod)?.id);
  const [closed, setClosed] = useState(false);
  if (!count || closed) return null;
  const see = (): void => {
    const s = useStore.getState();
    if (god) s.select(god);
    s.requestCommandCenterTab('jobs');
    setClosed(true);
  };
  return (
    <div data-stopped-notice role="status" style={{ maxWidth: 360, padding: 12, display: 'flex', flexDirection: 'column', gap: 8, background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-500), 4px 4px 0 0 var(--cth-ink-900)', pointerEvents: 'auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>
        <Icon name="folder" />
        <span style={{ flex: 1 }}>{t('jobs.stopped.toast', { count })} {t('jobs.stopped.next')}</span>
        <button type="button" onClick={() => setClosed(true)} aria-label={t('toast.dismiss')} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--cth-ink-700)', padding: 0 }}>✕</button>
      </div>
      <div><PixelButton size="sm" onClick={see}>{t('jobs.stopped.see')}</PixelButton></div>
    </div>
  );
}
