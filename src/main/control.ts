/**
 * ControlRegistry — operator control over running agents (#7C.1–7C.3).
 *
 * Holds per-agent control state that the HookServer reads when deciding what to
 * return from a hook. This is how the floor exerts control WITHOUT typing into
 * the PTY: the decision rides Claude Code's own hook-return protocol.
 *
 *   - pause / gateTool (#7C.1) → PreToolUse returns permissionDecision:'deny'
 *     (race-free, immediate — no renderer round-trip, so it can't hit the shim
 *     timeout). Slow human APPROVAL deliberately rides Claude's native prompt
 *     instead, per the spec's latency mitigation.
 *   - steer (#7C.2) → the next UserPromptSubmit/PostToolUse returns
 *     additionalContext, injecting guidance into the agent's context once.
 *   - halt (#7C.3) → the next hook boundary returns { continue:false } so the
 *     agent stops CLEANLY (vs killing the PTY), and a tool about to run is denied.
 *     Codex only takes the deny (`stopReply`). Overrides the inbox-drain.
 *
 * Runs in the Electron main process; no electron import (unit-testable).
 */

/** Max steer notes queued per agent before the OLDEST is dropped. Each note
 *  rides the next hook's additionalContext; a stalled/halted agent never drains
 *  the queue, so without a cap a burst of steers (a looping caller, a stuck
 *  one) would grow memory forever. The latest instruction wins: when full we
 *  drop from the front (FIFO) so a busy agent still hears the most recent note. */
const MAX_PENDING_STEERS = 20;

export interface AgentControlSnapshot {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  gatedTools: string[];
  pendingSteers: number;
}

interface AgentControl {
  paused: boolean;
  halted: boolean;
  /** A stop that holds only while this says so: one aimed at a single session. */
  haltWhile?: (ends: boolean) => boolean;
  autoDeliveryPaused: boolean;
  gatedTools: Set<string>;
  steerQueue: SteerNote[];
}

/** A queued note, numbered so that one can be told from another with the same words. */
export interface SteerNote { note: number; text: string }

/** What whoever queued a note can still do about it. */
export interface QueuedSteer {
  note: number;
  /** The note goes out only if this holds at that moment, also after it came back. Otherwise it is dropped. */
  onlyWhile(still: () => boolean): void;
  /** Takes it out of the queue, which counts as dropped. False: it isn't there, so it is on its way or gone. */
  withdraw(): boolean;
  /** It arrived, so it can't come back. */
  arrived(): void;
}

export class ControlRegistry {
  private readonly map = new Map<string, AgentControl>();
  private readonly listeners = new Set<(agentId: string) => void>();
  private readonly dropped = new Set<(note: number) => void>();
  private notes = 0;
  /** By note. Kept while a note is on its way, as one that comes back is still tied. */
  private readonly checks = new Map<number, () => boolean>();

  /** Hear of every change to an agent's controls, whoever made it, a hook
   *  taking a steer included. Returns the unsubscribe. */
  onChange(cb: (agentId: string) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  /** Hear of a queued note that will never arrive. Returns the unsubscribe. */
  onDropped(cb: (note: number) => void): () => void {
    this.dropped.add(cb);
    return () => { this.dropped.delete(cb); };
  }

  private drop(notes: SteerNote[]): void {
    for (const { note } of notes) {
      this.checks.delete(note);
      for (const cb of this.dropped) {
        try { cb(note); } catch (e) { console.error('[control] a dropped-note listener failed:', e); }
      }
    }
  }

  private change<T>(id: string, act: () => T): T {
    const before = JSON.stringify(this.snapshot(id));
    const result = act();
    if (JSON.stringify(this.snapshot(id)) !== before) {
      for (const cb of this.listeners) {
        // Hooks come through here: a listener's failure must not reach the reply.
        try { cb(id); } catch (e) { console.error('[control] a change listener failed:', e); }
      }
    }
    return result;
  }

  private ensure(id: string): AgentControl {
    let c = this.map.get(id);
    if (!c) {
      c = {
        paused: false,
        halted: false,
        autoDeliveryPaused: false,
        gatedTools: new Set(),
        steerQueue: []
      };
      this.map.set(id, c);
    }
    return c;
  }

  // ─── Operator actions (wired to IPC) ───────────────────────────────────────

  pause(id: string, on: boolean): void { this.change(id, () => { this.ensure(id).paused = on; }); }
  pauseAutoDelivery(id: string, on: boolean): void {
    this.change(id, () => { this.ensure(id).autoDeliveryPaused = on; });
  }
  replaceAutoDeliveryPauses(ids: Iterable<string>): void {
    const paused = new Set(ids);
    for (const id of new Set([...this.map.keys(), ...paused])) this.pauseAutoDelivery(id, paused.has(id));
  }
  gateTool(id: string, tool: string, on: boolean): void {
    this.change(id, () => {
      const c = this.ensure(id);
      if (on) c.gatedTools.add(tool); else c.gatedTools.delete(tool);
    });
  }
  /** Undefined when there was nothing to say. */
  steer(id: string, text: string): QueuedSteer | undefined {
    const t = text.trim();
    if (!t) return undefined;
    const note = ++this.notes;
    this.change(id, () => this.queueSteer(id, { note, text: t.slice(0, 10000) })); // hook additionalContext cap
    return {
      note,
      onlyWhile: (still) => { this.checks.set(note, still); },
      withdraw: () => this.change(id, () => {
        const q = this.ensure(id).steerQueue;
        const at = q.findIndex((n) => n.note === note);
        if (at < 0) return false;
        this.drop(q.splice(at, 1));
        return true;
      }),
      arrived: () => { this.checks.delete(note); }
    };
  }
  /** A check that fails to answer holds the note back: this is asked inside a hook. */
  private mayGo(note: number): boolean {
    try { return this.checks.get(note)?.() ?? true; } catch (e) { console.error('[control] a note\'s check failed:', e); return false; }
  }
  private queueSteer(id: string, added: SteerNote): void {
    const q = this.ensure(id).steerQueue;
    if (q.length >= MAX_PENDING_STEERS) {
      // Drop the oldest so the newest instruction still reaches the next hook
      // boundary. Log a breadcrumb so a note silently falling off the front is
      // diagnosable — a full queue means the agent has been unreachable for a long time.
      console.warn(`[control] ${id}: steer queue full (${MAX_PENDING_STEERS}) — dropping oldest note`);
      this.drop(q.splice(0, 1)); // keep the newest note, drop the oldest
    }
    q.push(added);
  }
  /** Request a graceful stop at the next hook boundary. */
  halt(id: string): void { this.change(id, () => { this.ensure(id).halted = true; }); }
  /** Cancel a pending halt before a hook boundary consumed it. The stop-after
   *  control is a toggle, and the second click means "keep going" — this
   *  touches ONLY the halt flag: pause, gated tools and queued steers stay
   *  exactly as they are (resume() is the broader clear). */
  unhalt(id: string): void { this.change(id, () => { const c = this.map.get(id); if (c) { c.halted = false; delete c.haltWhile; } }); }
  /** A stop for as long as `still()` holds. It leaves the desktop's own stop as it is. `ends`: a hook asks, and its
   *  reply will end the turn. */
  haltWhile(id: string, still: (ends: boolean) => boolean): void { this.change(id, () => { this.ensure(id).haltWhile = still; }); }
  /** Drop all queued-but-undelivered steer notes (e.g. a steer withdrawn
   *  before a busy agent's next hook boundary consumed the instruction). */
  clearSteers(id: string): void { this.change(id, () => { const c = this.map.get(id); if (c) this.drop(c.steerQueue.splice(0)); }); }
  /** Clear pause + halt (lets a paused/halted agent run again). Keeps gates. */
  resume(id: string): void { this.change(id, () => { const c = this.ensure(id); c.paused = false; c.halted = false; delete c.haltWhile; }); }

  // ─── Reads (used by HookServer) ────────────────────────────────────────────

  /** Asked as a hook arrives, so a stop whose session is over is dropped before it can reach the next. `ends`: can
   *  the hook's reply end the agent's turn? Without it, no. */
  shouldHalt(id: string, ends?: () => boolean): boolean {
    const c = this.map.get(id);
    if (!c) return false;
    if (c.haltWhile && !c.haltWhile(!!ends?.())) this.change(id, () => { delete c.haltWhile; });
    return c.halted || !!c.haltWhile;
  }
  isAutoDeliveryPaused(id: string): boolean {
    return this.map.get(id)?.autoDeliveryPaused ?? false;
  }

  /** Whether a tool call should be denied (paused agent, or this tool gated). */
  toolDecision(id: string, tool: string): { deny: boolean; reason?: string } {
    const c = this.map.get(id);
    if (!c) return { deny: false };
    if (c.paused) return { deny: true, reason: 'Paused by operator — resume from the floor to continue.' };
    if (tool && c.gatedTools.has(tool)) return { deny: true, reason: `Tool ${tool} is gated by the operator.` };
    return { deny: false };
  }

  /** Put back a steer whose hook reply could not be written, ahead of the notes queued after it. One that is back
   *  already stays as it is, and one that may not go any more is dropped. */
  returnSteer(id: string, text: string, note?: number): void {
    this.change(id, () => {
      const q = this.ensure(id).steerQueue;
      if (note === undefined) { q.unshift({ note: ++this.notes, text }); return; }
      if (q.some((n) => n.note === note)) return;
      if (!this.mayGo(note)) { this.drop([{ note, text }]); return; }
      const later = q.findIndex((n) => n.note > note);
      q.splice(later < 0 ? q.length : later, 0, { note, text });
    });
  }

  /** Dequeue one pending steer note for delivery, or undefined. Those that may not go any more are dropped. */
  takeNote(id: string): SteerNote | undefined {
    return this.change(id, () => {
      const q = this.map.get(id)?.steerQueue;
      for (let next = q?.shift(); next; next = q?.shift()) {
        if (this.mayGo(next.note)) return next;
        this.drop([next]);
      }
      return undefined;
    });
  }
  takeSteer(id: string): string | undefined { return this.takeNote(id)?.text; }

  snapshot(id: string): AgentControlSnapshot {
    const c = this.map.get(id);
    return {
      paused: c?.paused ?? false,
      halted: (c?.halted || !!c?.haltWhile) ?? false,
      autoDeliveryPaused: c?.autoDeliveryPaused ?? false,
      gatedTools: c ? Array.from(c.gatedTools) : [],
      pendingSteers: c?.steerQueue.length ?? 0
    };
  }
}
