/**
 * How the rest of the app asks for a sound, in one line and with nothing to
 * load. Ask where the thing shows on screen: a sound never says more than that.
 */
import type { Cue } from '@shared/sound';

const listeners = new Set<(cue: Cue) => void>();

export const playCue = (cue: Cue): void => listeners.forEach((f) => f(cue));

export function onCue(f: (cue: Cue) => void): () => void {
  listeners.add(f);
  return () => { listeners.delete(f); };
}
