/**
 * What the installed engines can do (#8), for a screen that hands out work.
 * Asked when `active` turns on, and again when the window comes back to the
 * front: that's when somebody has just updated an engine or signed in to one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { FEATURE_ENGINES, type EngineFeatureReport } from '@shared/engineFeatures';
import type { AgentProvider } from '@/store/config';

export const reportsFeatures = (provider: AgentProvider | undefined): boolean =>
  (FEATURE_ENGINES as readonly string[]).includes(provider ?? '');

export function useEngineFeatures(active: boolean) {
  const [reports, setReports] = useState<EngineFeatureReport[]>([]);
  const [busy, setBusy] = useState(false);
  const asking = useRef(false);

  const recheck = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    setBusy(true);
    try { setReports(await window.cth.engineFeatures()); } catch { setReports([]); }
    finally { asking.current = false; setBusy(false); }
  }, []);

  useEffect(() => {
    if (!active) return;
    const onFocus = () => { void recheck(); };
    onFocus();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active, recheck]);

  return { busy, recheck, reportFor: (provider: AgentProvider | undefined) => reports.find((r) => r.engine === provider) };
}
