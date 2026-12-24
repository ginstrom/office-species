/** Whether a notice of a failure is on screen, which is when the copier is jammed. */
const listeners = new Set<(jammed: boolean) => void>();
let jammed = false;

export function setJammed(now: boolean): void {
  if (now === jammed) return;
  jammed = now;
  for (const f of listeners) f(now);
}

/** Told at once how it stands, and then of every change. */
export function followJam(f: (jammed: boolean) => void): () => void {
  listeners.add(f);
  if (jammed) f(true);
  return () => { listeners.delete(f); };
}
