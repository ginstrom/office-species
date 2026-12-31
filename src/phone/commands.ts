/**
 * WHAT THIS PHONE HAS ASKED OF THE OFFICE (design 4.4). Each tap is one command
 * with an ID of its own. The app never sends one again by itself: after a
 * reconnect it only asks how the open ones went. The IDs are saved on the phone,
 * never with the text. What is typed and not yet taken by the office is also kept
 * in the tab's own storage, so that it survives the page being loaded again, as
 * when a phone unloads it to save memory. It goes with the tab, and on an Android
 * emulator also when the whole browser was closed. Nothing is kept of an approval.
 *
 * No React, no DOM: the connection, the clock and the IDs are handed in.
 */
import { PHONE_LIMITS } from '../shared/phone/limits';
import type { Command, FromOffice, FromPhone, OutcomeDetail, RefusedWhy, Stage } from '../shared/phone/protocol';
import type { PhoneView } from './connection';
import type { SavedPairing } from './storage';

export type SentStage = 'sending' | Stage;
export interface SentCommand {
  id: string; a: Command['a'];
  /** What it was said to: one button or box. */
  slot: string;
  /** The page whose thing may be gone by the time the answer is in: a question's need. */
  page?: string;
  /** By this phone's clock. */
  at: number;
  stage: SentStage; reason?: RefusedWhy; detail?: OutcomeDetail;
  /** True after disconnect / reload while waiting for `ask` reconciliation. */
  checking?: boolean;
  /** True once a human has reviewed an `unknown` outcome before sending again. */
  reviewed?: boolean;
  /** For an approval: which of the two was said. */
  decision?: 'allow' | 'deny';
}
export type Draft = { text: string; chosen: number[] };
/** Enough of a command to say which button or box it is. */
export type Target = Pick<Command, 'a'> & { agent?: string; job?: string; approval?: string; taskId?: string; ref?: { q: string; askedAt?: string; nth?: number; labels?: string[] } };

export function slotOf(c: Target): string {
  switch (c.a) {
    case 'tell-bear': return 'tell';
    case 'answer': return `answer ${c.taskId} ${JSON.stringify([c.ref?.q, c.ref?.askedAt, c.ref?.nth, c.ref?.labels])}`;
    case 'pause': case 'resume': return `pause ${c.agent}`;
    case 'go-on': return `go-on ${c.job}`;
    case 'reply': return `reply ${c.job}`;
    case 'approve': return `approve ${c.approval}`;
    default: return `${c.a} ${c.agent}`;
  }
}

export interface CommandConnection {
  view(): Pick<PhoneView, 'device' | 'link' | 'can' | 'offset'> & Partial<Pick<PhoneView, 'snapshot'>>;
  /** Null: not paired. The device ID alone could be used again by another computer. */
  pairing(): Pick<SavedPairing, 'deviceId' | 'devicePublicKey'> | null;
  subscribe(cb: () => void): () => void;
  /** False: not connected, and nothing is kept to be sent later. */
  send(m: Extract<FromPhone, { t: 'command' | 'ask' }>): boolean;
  onOutcome(cb: (m: Extract<FromOffice, { t: 'outcome' }>) => void): () => void;
  kept(): SentCommand[];
  keepOpen(open: SentCommand[]): Promise<void>;
}

/** The tab's own storage, such as `sessionStorage`. Any of the three may throw. */
export type TabStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const DRAFTS = 'phone-drafts';
type KeptDraft = [slot: string, draft: Draft, sentAs?: string];

const isKeptDraft = (k: unknown): k is KeptDraft => Array.isArray(k) && typeof k[0] === 'string' && typeof k[1]?.text === 'string'
  && Array.isArray(k[1].chosen) && k[1].chosen.every(Number.isInteger) && (k[2] == null || typeof k[2] === 'string');

const SHOWN = 30;
/** As many as one `ask` takes. */
const OPEN = 100;
const EMPTY: Draft = { text: '', chosen: [] };
/** A little inside the office's limit, as this phone's idea of its clock is only an estimate. */
const AHEAD_MS = PHONE_LIMITS.commandMs - 5000;

const open = (c: SentCommand): boolean => c.stage === 'sending' || c.stage === 'acknowledged';
const needsKeep = (c: SentCommand): boolean => open(c) || (c.stage === 'unknown' && !c.reviewed);

export class PhoneCommands {
  private listeners = new Set<() => void>();
  private sent: readonly SentCommand[] = [];
  private drafts = new Map<string, Draft>();
  /** What was in the box when each command went. */
  private typed = new Map<string, Draft>();
  /** The pairing that all of the above belongs to. */
  private pairedAs: string | null = null;
  private connected = false;

  constructor(private deps: { connection: CommandConnection; now: () => number; newId: () => string; tab?: TabStorage }) {
    deps.connection.subscribe(() => this.changed());
    deps.connection.onOutcome((m) => this.heard(m));
    this.changed();
  }

  /** The office as the connection has it this moment, which a screen may not show yet. */
  view(): ReturnType<CommandConnection['view']> { return this.deps.connection.view(); }

  /** Oldest first. The same list until something changes. */
  list(): readonly SentCommand[] { return this.sent; }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  private update(sent: readonly SentCommand[] = this.sent): void {
    this.sent = [...sent];
    for (const cb of [...this.listeners]) cb();
  }

  /** The device ID and this phone's key for it, as one text. */
  private pairingNow(): string | null {
    const pairing = this.deps.connection.pairing();
    return pairing && `${pairing.devicePublicKey} ${pairing.deviceId}`;
  }

  private changed(): void {
    const { link } = this.deps.connection.view();
    const pairedAs = this.pairingNow();
    const connected = pairedAs !== null && link === 'connected';
    if (pairedAs !== this.pairedAs) {
      // A write for the last pairing that ended late may be read back as this one's.
      const before = new Set(this.sent.map((c) => c.id));
      this.pairedAs = pairedAs;
      this.drafts.clear();
      this.typed.clear();
      this.connected = false;
      this.restore();
      const restored = pairedAs === null ? [] : this.deps.connection.kept().filter((c) => !before.has(c.id));
      this.update(!connected ? restored.map((c) => (open(c) ? { ...c, checking: true } : c)) : restored);
    }
    if (!connected) {
      this.connected = false;
      if (this.sent.some((c) => open(c) && !c.checking)) {
        this.update(this.sent.map((c) => (open(c) && !c.checking ? { ...c, checking: true } : c)));
      }
      return;
    }
    const returned = !this.connected;
    this.connected = true;
    if (!returned) return;
    const ids = this.sent.filter(open).map((c) => c.id).slice(-OPEN);
    if (ids.length) this.deps.connection.send({ t: 'ask', ids });
  }

  /** What this tab kept, if it was typed on this phone as it's paired now. Otherwise it goes. */
  private restore(): void {
    try {
      const kept = JSON.parse(this.deps.tab?.getItem(DRAFTS) ?? 'null') as { pairedAs?: unknown; drafts?: unknown } | null;
      if (!kept) return;
      if (kept.pairedAs !== this.pairedAs || !Array.isArray(kept.drafts)) return this.deps.tab?.removeItem(DRAFTS);
      for (const [slot, { text, chosen }, sentAs] of kept.drafts.filter(isKeptDraft)) {
        const draft = { text, chosen };
        this.drafts.set(slot, draft);
        // So that hearing the office has it empties the box, as before the reload.
        if (sentAs) this.typed.set(sentAs, draft);
      }
    } catch {
      // Nothing can be read from the tab, or it isn't ours: the boxes start empty.
    }
  }

  /** Each box's text, with the command it went with if it hasn't changed since. */
  private keepDrafts(): void {
    const drafts: KeptDraft[] = [...this.drafts]
      .filter(([slot, d]) => !slot.startsWith('approve ') && (d.text || d.chosen.length))
      .map(([slot, d]) => [slot, d, [...this.typed].reverse().find(([, sent]) => sent === d)?.[0]]);
    try {
      if (drafts.length) this.deps.tab?.setItem(DRAFTS, JSON.stringify({ pairedAs: this.pairedAs, drafts }));
      else this.deps.tab?.removeItem(DRAFTS);
    } catch {
      // Refused or full: what was typed stays for as long as the page does.
    }
  }

  private heard(m: Extract<FromOffice, { t: 'outcome' }>): void {
    const was = this.sent.find((c) => c.id === m.id);
    if (!was) return;
    const { reason: _, detail: __, checking: ___, reviewed: ____, ...kept } = was;
    const now: SentCommand = { ...kept, stage: m.stage, ...(m.reason ? { reason: m.reason } : {}), ...(m.detail ? { detail: m.detail } : {}) };
    if (m.stage === 'acknowledged' || m.stage === 'applied') {
      if (JSON.stringify(this.drafts.get(now.slot)) === JSON.stringify(this.typed.get(m.id))) {
        this.drafts.delete(now.slot);
        this.keepDrafts();
      }
    }
    this.update(this.sent.map((c) => (c.id === m.id ? now : c)));
    void this.save();
  }

  /** If the phone was paired again meanwhile, what was written may be under the new pairing: its own list goes over it. */
  private async save(): Promise<void> {
    this.changed();
    const { pairedAs } = this;
    try {
      await this.deps.connection.keepOpen(this.sent.filter(needsKeep).slice(-OPEN));
    } catch {
      // The app says by itself that the browser saves nothing.
    }
    if (this.pairingNow() !== pairedAs) await this.save();
  }

  latest(target: Target): SentCommand | undefined {
    const slot = slotOf(target);
    return [...this.sent].reverse().find((c) => c.slot === slot);
  }

  /** A button is off from the first tap until there's an answer, or until an `unknown` outcome is reviewed. */
  busy(target: Target): boolean {
    const last = this.latest(target);
    return !!last && (
      last.stage === 'sending'
      || (last.stage === 'acknowledged' && (last.a === 'answer' || last.a === 'approve' || last.a === 'go-on' || last.a === 'reply'))
      || (last.stage === 'unknown' && !last.reviewed)
    );
  }

  /** Acknowledge human review of an `unknown` outcome before sending again for that target. */
  review(id: string): void {
    const target = this.sent.find((c) => c.id === id);
    if (!target || target.stage !== 'unknown' || target.reviewed) return;
    this.update(this.sent.map((c) => (c.id === id ? { ...c, reviewed: true } : c)));
    void this.save();
  }

  draft(target: Target): Draft { return this.drafts.get(slotOf(target)) ?? EMPTY; }

  write(target: Target, change: Partial<Draft>): void {
    this.drafts.set(slotOf(target), { ...this.draft(target), ...change });
    this.keepDrafts();
    this.update();
  }

  /** From a tap. False: not now, and nothing was kept. */
  send(command: Command, page?: string): boolean {
    const { connection, now, newId } = this.deps;
    const view = connection.view();
    if (view.link !== 'connected' || !view.can.includes(command.a === 'approve' ? 'approve' : 'command') || this.busy(command)) return false;
    const id = newId();
    const slot = slotOf(command);
    const typed = this.drafts.get(slot);
    if (typed) {
      this.typed.set(id, typed);
      this.keepDrafts();
    }
    const expires = now() + view.offset + AHEAD_MS;
    this.update([...this.sent, { id, a: command.a, slot, ...(page ? { page } : {}), ...(command.a === 'approve' ? { decision: command.decision } : {}), at: now(), stage: 'sending' as const }].slice(-SHOWN));
    // Saved first, so that an app closed right after still asks how it went.
    const { pairedAs } = this;
    void this.save().then(() => {
      // Saving can be slow, and the phone paired with another computer by now. This was not said to that one.
      if (this.pairingNow() === pairedAs) connection.send({ t: 'command', id, expires, do: command });
      else this.changed();
    });
    return true;
  }
}
