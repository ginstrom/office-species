import { useEffect, useState } from 'react';

/**
 * Whether the window is out of sight. Main has to say, because Chromium reports
 * a minimised window as visible here: OfficeFloor.tsx explains why, and does
 * the same for the floor.
 */
export function useWindowHidden(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let heard = false;
    const off = window.cth.onWindowVisibility?.((v) => { heard = true; setHidden(v.hidden === true); });
    void window.cth.getWindowVisibility?.().then((v) => { if (!heard) setHidden(v?.hidden === true); }).catch(() => {});
    return () => { off?.(); };
  }, []);
  // If main's "shown" went missing, anything the person does in the window says so.
  useEffect(() => {
    if (!hidden) return;
    const here = (): void => setHidden(false);
    const signs = ['pointermove', 'keydown', 'resize'] as const;
    for (const s of signs) window.addEventListener(s, here, true);
    return () => { for (const s of signs) window.removeEventListener(s, here, true); };
  }, [hidden]);
  return hidden;
}
