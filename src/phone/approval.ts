/**
 * ANSWERING AN APPROVAL from the phone (design 4.5): when "Allow once" may be
 * pressed, what a tap sends, and how far the answer got.
 *
 * No React, no DOM: the clock, the commands and what is shown are handed in.
 */
import type { DeskReason, Need } from '../shared/attention';
import type { PhoneSnapshot } from '../shared/phone/protocol';
import type { PhoneCommands, SentCommand } from './commands';

/** Never within this of the page appearing or changing. */
export const SETTLE_MS = 1000;
/** A fling draws the end for a frame that nobody reads: it has to stay this long. */
export const END_MS = 300;

/**
 * "Allow once" turns on once the end of the action has stayed on screen, and the
 * page has stood still for a second. `what` is the action: another one has to be
 * read to its end again. `page` is everything else that is shown above the
 * buttons: a change there starts the second again. Asking is by both, so a page
 * that has just changed is off before the gate has been told.
 */
export class AllowGate {
  private what: string | null = null;
  private page: string | null = null;
  private seen = false;
  private still = false;
  private cancel: (() => void) | undefined;
  private dwell: (() => void) | undefined;
  private listeners = new Set<() => void>();
  private version = 0;
  private place: string | null = null;
  private whole = true;

  constructor(private deps: { now: () => number; later: (cb: () => void, ms: number) => () => void }) {}

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }
  /** Changes whenever `ready` might, for React to notice. */
  state(): number { return this.version; }

  private changed(): void {
    this.version++;
    for (const cb of [...this.listeners]) cb();
  }

  show(what: string, page: string): void {
    if (what === this.what && page === this.page) return;
    if (what !== this.what) { this.seen = false; this.stopDwell(); }
    this.what = what;
    this.page = page;
    this.again();
  }

  /** It appeared anew: brought to the front, or laid out at another width. */
  again(): void {
    this.cancel?.();
    this.still = false;
    const since = this.deps.now();
    const wait = (ms: number): void => {
      this.cancel = this.deps.later(() => {
        // A timer can fire a little early by the clock that is asked.
        const left = SETTLE_MS - (this.deps.now() - since);
        if (left > 0) return wait(left);
        this.still = true;
        this.changed();
      }, ms);
    };
    wait(SETTLE_MS);
    this.changed();
  }

  /**
   * Where the buttons are on the page, which scrolling doesn't change. Another
   * place starts the second again: what a finger is over may be another button.
   */
  at(place: string): void {
    const moved = this.place !== null && place !== this.place;
    this.place = place;
    if (moved) this.again();
  }

  /** Is every line of the action seen whole? One that is cut off can't be allowed, however long it is looked at. */
  fits(whole: boolean): void {
    if (whole === this.whole) return;
    this.whole = whole;
    this.changed();
  }
  cut(): boolean { return !this.whole; }

  /**
   * Looks for the end of the action, whenever it may have come or gone. Once it's there, it's looked for again a
   * moment later, so `there` has to answer for the screen as it is when asked.
   */
  look(what: string, there: () => boolean): void {
    if (what !== this.what || this.seen) return;
    if (!there()) return this.stopDwell();
    if (this.dwell) return;
    const since = this.deps.now();
    const wait = (ms: number): void => {
      this.dwell = this.deps.later(() => {
        const left = END_MS - (this.deps.now() - since);
        if (left > 0) return wait(left);
        this.dwell = undefined;
        if (there()) this.sawEnd(what);
      }, ms);
    };
    wait(END_MS);
  }
  private stopDwell(): void {
    this.dwell?.();
    this.dwell = undefined;
  }

  sawEnd(what: string): void {
    if (what !== this.what || this.seen) return;
    this.seen = true;
    this.changed();
  }

  ready(what: string, page: string): boolean {
    return what === this.what && page === this.page && this.seen && this.still && this.whole;
  }

  /** The page is left. Shown again, it starts from nothing. */
  close(): void {
    this.cancel?.();
    this.stopDwell();
    this.still = this.seen = false;
    this.whole = true;
    this.what = this.page = this.place = null;
  }
}

type Box = { left: number; top: number; right: number; bottom: number };
type Shows = { offsetLeft: number; offsetTop: number; width: number; height: number };
/**
 * Is all of it in what is on screen? A pinch zoom shows only a part of the page,
 * and both are measured from the page's own window. A pixel is for rounding.
 */
export const inView = (box: Box, shows: Shows): boolean => box.left >= shows.offsetLeft - 1 && box.top >= shows.offsetTop - 1
  && box.right <= shows.offsetLeft + shows.width + 1 && box.bottom <= shows.offsetTop + shows.height + 1;

/** Is the agent paused or stopped? The office takes no "allow" for it then. */
export const isPaused = (snapshot: Pick<PhoneSnapshot, 'controls'>, agent: string): boolean =>
  snapshot.controls.some((c) => c.agent === agent && (c.paused || c.stopping));

/**
 * From a tap. The request is looked up as it is now, so that a tap in the same
 * moment as it was withdrawn or changed sends nothing. False: nothing was sent.
 */
export function decide({ commands, now, id, digest, decision, ready }: {
  commands: PhoneCommands; now: () => number;
  id: string; digest: string; decision: 'allow' | 'deny'; ready: boolean;
}): boolean {
  if (decision === 'allow' && !ready) return false;
  const { link, can, snapshot, offset } = commands.view();
  if (link !== 'connected' || !can.includes('approve')) return false;
  const held = snapshot?.approvals.find((a) => a.id === id);
  if (!held || held.action?.digest !== digest || held.until <= now() + offset) return false;
  if (decision === 'allow' && isPaused(snapshot!, held.agent)) return false;
  return commands.send({ a: 'approve', approval: id, digest, decision, until: held.until }, id);
}

/**
 * Why the terminal of the agent has a request that is no longer listed. An answer
 * that was sent and not refused says for itself how it went, and so does one that
 * was refused because the request was answered already: a reason then would be
 * some other prompt's.
 */
export function reasonFor(needs: readonly Need[], agent: string, sent: Pick<SentCommand, 'stage' | 'reason'> | undefined): DeskReason | undefined {
  if (sent && (sent.stage !== 'refused' || sent.reason === 'answered')) return undefined;
  return needs.find((n) => n.kind === 'terminal' && n.agent === agent && n.why && n.why !== 'not-taken' && n.why !== 'office-closed')?.why;
}

/** The words for how far an answer got. The stage is looked at first: `handed` stays to the end. */
export function stageWords({ stage, reason, detail, decision }: Pick<SentCommand, 'stage' | 'reason' | 'detail' | 'decision'>): { key: string; at?: string } {
  if (stage === 'applied') return { key: `phone.approval.applied.${decision === 'deny' ? 'deny' : 'allow'}` };
  if (stage === 'unknown') return { key: 'phone.approval.unknown' };
  if (stage === 'acknowledged' && detail?.handed) return { key: 'phone.approval.handed' };
  if (stage !== 'refused') return { key: `phone.command.stage.${stage}` };
  if (reason === 'answered') return { key: `phone.command.${detail?.by === 'phone' ? 'answeredPhone' : 'answeredDesktop'}`, at: detail?.at };
  return { key: `phone.command.refused.${reason ?? 'failed'}` };
}
