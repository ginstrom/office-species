/**
 * Holds the question about closing or quitting until the page can hear it. A page that's loading, after a crash
 * say, isn't listening yet: the question would be lost, and the quit it had stopped with it.
 * No Electron here, so a test can run it.
 */

/** A crashed window is usually back within a second. A slow computer needs longer. */
export const PAGE_WAIT_MS = 15_000;

export class CloseQuestion {
  private readonly listening = new WeakSet<object>();
  /** Pages that didn't come back in time. Asking them would hold the app open for good. */
  private readonly silent = new WeakSet<object>();
  /** Pages that are there but can't draw the question, as the error screen can't. */
  private readonly mute = new WeakSet<object>();
  private readonly held = new Map<object, { again: () => void; timer: NodeJS.Timeout }>();

  constructor(private readonly waitMs = PAGE_WAIT_MS) {}

  /** The page says it's listening, or that it stopped. */
  heard(page: object, on: boolean): void {
    if (!on) { this.listening.delete(page); this.mute.add(page); return; }
    this.mute.delete(page);
    this.listening.add(page);
    this.silent.delete(page);
    this.release(page)?.();
  }

  /** The page went away: it crashed, or another took its place. What is held stays held. */
  lost(page: object): void { this.listening.delete(page); this.mute.delete(page); }

  /** The window closed. */
  forget(page: object): void { this.lost(page); this.release(page); }

  canAnswer(page: object): boolean { return !this.silent.has(page); }

  /** It's up, and somebody else has to ask. */
  isMute(page: object): boolean { return this.mute.has(page); }

  /**
   * True if nobody is listening yet. `again` then runs once: when the page listens, or when it has had its time,
   * and `canAnswer` is false. Asked twice, the last one counts and the time isn't longer.
   */
  hold(page: object, again: () => void): boolean {
    if (this.listening.has(page)) return false;
    const held = this.held.get(page);
    if (held) { held.again = again; return true; }
    const timer = setTimeout(() => { this.silent.add(page); this.release(page)?.(); }, this.waitMs);
    this.held.set(page, { again, timer });
    return true;
  }

  private release(page: object): (() => void) | undefined {
    const held = this.held.get(page);
    if (held) clearTimeout(held.timer);
    this.held.delete(page);
    return held?.again;
  }
}
