import { useEffect } from 'react';
import { glance } from '@shared/glance';
import { useJobs } from '@/store/jobs';
import { useStore } from '@/store/store';

/** Keep main told how the office is doing, for the tray icon. */
export function useGlance(): void {
  const jobs = useJobs();
  const line = useStore((s) => JSON.stringify(glance(s.agents, jobs)));
  useEffect(() => { window.cth.glance?.(JSON.parse(line)); }, [line]);
}
