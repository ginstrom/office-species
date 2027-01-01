/**
 * What the desktop's phone settings are told and ask (contract X7). Main is
 * `src/main/phone/index.ts`; the window is `PhoneSection.tsx`.
 */
import type { PhoneMode } from './phone/phoneKeys';
import type { AlertKind, Command, Permission, PhoneKind, RefusedWhy, Stage } from './phone/protocol';

/** Live state of the outbound relay connection. */
export type RelayStatus =
  | 'off'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'unavailable'
  | 'quota-exceeded'
  | 'error';

/** Why something in the settings didn't work. Each has its words in `settings.phone.error`. */
export type PhoneError =
  | 'no-sealing'
  | 'unreadable'
  | 'damaged'
  | 'try-later'
  | 'quota-exceeded'
  | 'unavailable'
  | 'pairing-disabled'
  | 'not-registered'
  | 'not-saved'
  | 'floor'
  | 'failed';

/** For the button in the title bar. Asking for it doesn't start anything. */
export interface PhoneGlance { floor: boolean; on: boolean; problem: boolean; phones: number; connected: number }

export interface ConfirmChoice {
  request: string;
  name: string;
  replaceId?: string;
}

export interface PhoneRow {
  id: string;
  name: string;
  kind: PhoneKind;
  /** What its keys are good for, and so the most it can be given. */
  mode: PhoneMode;
  can: Permission[];
  pairedAt: number;
  lastSeen?: number;
  connected: boolean;
  alerts: { kinds: AlertKind[]; stopped: boolean };
}

export interface PhoneState {
  /** An extra floor, which never connects to the phone relay. */
  floor: boolean;
  on: boolean;
  /** Whether this installation has sealed relay credentials from registration. */
  registered: boolean;
  sealing: 'ready' | 'no-sealing' | 'unreadable' | 'damaged';
  relayStatus: RelayStatus;
  error?: PhoneError;
  /** After a full reset. `untold`: it holds here, and the relay hasn't been told yet. */
  reset?: 'done' | 'untold';
  /** Phones also answer Codex and helpers while somebody is at the computer. Their terminals show nothing meanwhile. */
  always: boolean;
  /** This computer can't tell when nobody is there. */
  approvalsAtDesk?: true;
  /** This build lets phones answer permission requests. Without it, Settings doesn't offer the switch. */
  remoteApprovals?: true;
  /** This build lets phones give instructions. Without it no phone has any permission. */
  remoteInstructions?: true;
  /** A phone with an old app tried to connect since the relay connection was made. Anyone can make it so: only a text may depend on it. */
  oldApp?: true;
  phones: PhoneRow[];
  waiting: { request: string; check: string; kind: PhoneKind; suggestedName: string } | null;
  /**
   * The last phone that was let in never got its credentials, and is gone again. `replaced`: the phones that went for it.
   * `codeUsed`: the QR code was used up and no phone was shown for it, so somebody else may have used it. It's off the screen.
   */
  pairingFailed?: { replaced: string[]; codeUsed?: true };
  /** Only for the window that has pairing open: 2-minute QR invitation (`url` is its text, `qr` an SVG). */
  pairing: { url: string; qr: string; until: number } | null;
  /** The last test alert. `opened`: the phone says it was tapped. */
  test: { phone: string; state: 'waiting' | 'sent' | 'opened' | 'failed' } | null;
}

/** Is something wrong that the person should look at? `reconnecting` passes by itself. */
export const hasProblem = (s: Pick<PhoneState, 'error' | 'relayStatus'>): boolean =>
  s.error !== undefined || s.relayStatus === 'unavailable' || s.relayStatus === 'quota-exceeded' || s.relayStatus === 'error';

/** What an action answers with: how things are now, and why it didn't work. */
export interface PhoneAnswer { state: PhoneState; error?: PhoneError }

/** One command from a phone, as Settings lists it (`phone:record`). Never any of its text. */
export interface RecordRow {
  at: number; device: string; name: string; a: Command['a']; on?: string; tool?: string;
  decision?: 'allow' | 'deny'; digest?: string; stage: Stage; reason?: RefusedWhy;
}
