/**
 * What the desktop's phone settings are told and ask (contract P13). Main is
 * `src/main/phone/index.ts`; the window is `PhoneSection.tsx`.
 */
import type { AlertKind, Command, Permission, PhoneKind, RefusedWhy, Stage } from './phone/protocol';

/** Why something in the settings didn't work. Each has its words in `settings.phone.error`. */
export type PhoneError =
  | 'no-sealing' | 'damaged' | 'no-address' | 'port' | 'certificate'
  | 'own-unreadable' | 'own-mismatch' | 'own-name' | 'own-expired'
  | 'not-saved' | 'not-confirmed' | 'floor' | 'failed';

/** For the button in the title bar. Asking for it doesn't start anything. */
export interface PhoneGlance { floor: boolean; on: boolean; problem: boolean; phones: number; connected: number }

export interface PhoneAddress { address: string; name: string; vpn: boolean; current: boolean }
export interface OwnCertificateChoice { name: string; chainFile: string; keyFile: string }
/** `own` not said keeps the certificate in use; null drops it. Phones are removed only with `removePhones`. */
export interface TurnOnChoice { address: string; own?: OwnCertificateChoice | null; removePhones?: boolean }

export interface PhoneRow {
  id: string; name: string; kind: PhoneKind; can: Permission[]; pairedAt: number; lastSeen?: number;
  connected: boolean;
  alerts: { kinds: AlertKind[]; stopped: boolean };
}

export interface PhoneState {
  /** An extra floor, which never starts a phone server. */
  floor: boolean;
  on: boolean;
  address?: string;
  /** Your own certificate, by the name phones use. */
  own?: { name: string };
  /** The chosen address is on a VPN. */
  vpn: boolean;
  sealing: 'ready' | 'no-sealing' | 'damaged';
  status: 'off' | 'on' | 'waiting-for-address' | 'error';
  url?: string;
  error?: PhoneError;
  /** SHA-256 of the app's own root certificate. */
  fingerprint?: string;
  /** Phones also answer Codex and helpers while somebody is at the computer. Their terminals show nothing meanwhile. */
  always: boolean;
  /** This computer can't tell when nobody is there. */
  approvalsAtDesk?: true;
  phones: PhoneRow[];
  waiting: { request: string; check: string; kind: PhoneKind } | null;
  /** Only for the window that has setup open: the setup page, and the code. `qr` is an SVG. */
  setup: { url: string; until: number; qr: string; movedTo?: number } | null;
  code: { code: string; until: number; url: string; qr: string } | null;
  /** The last test alert. `opened`: the phone says it was tapped. */
  test: { phone: string; state: 'waiting' | 'sent' | 'opened' | 'failed' } | null;
}

/** What an action answers with: how things are now, and why it didn't work. */
export interface PhoneAnswer { state: PhoneState; error?: PhoneError }

/** One command from a phone, as Settings lists it (`phone:record`). Never any of its text. */
export interface RecordRow {
  at: number; device: string; name: string; a: Command['a']; on?: string; tool?: string;
  decision?: 'allow' | 'deny'; digest?: string; stage: Stage; reason?: RefusedWhy;
}
