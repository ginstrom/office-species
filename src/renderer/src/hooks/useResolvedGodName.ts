import { useEffect, useState } from 'react';
import { resolveGodName } from '@shared/godIdentity';

const GOD_ID = 'god';

/**
 * God's persisted display name, for the boot screens shown BEFORE the store
 * has god's live agent object (so before `agent.name` exists anywhere to
 * read). Reads the registry directly, the same way useHive.ts's spawn effect
 * does, rather than assuming the default — otherwise a renamed god's own
 * "clocking in" screen would flash the wrong name every launch.
 */
export function useResolvedGodName(): string {
  const [saved, setSaved] = useState<string | undefined>();
  useEffect(() => {
    let cancelled = false;
    void window.cth.hiveRegistry().then((reg) => {
      if (!cancelled) setSaved(reg?.agents?.[GOD_ID]?.name);
    }).catch(() => { /* keep the default while unknown */ });
    return () => { cancelled = true; };
  }, []);
  return resolveGodName(saved); // on each render, as the default follows the language
}
