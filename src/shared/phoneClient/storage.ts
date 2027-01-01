/** What a phone keeps, and what any place it keeps it in must do (`X6`, `C-STORAGE`). Each app brings its own. */
import type { PhoneMode } from '../phone/phoneKeys';
import type { Permission, PhoneSnapshot } from '../phone/protocol';
import type { SentCommand } from './commands';

export interface SavedPairing {
  schemaVersion: 3;
  /** 16 random bytes in base64url, made by the phone for each attempt. Its hardware keys go by it, and so does all that is saved. */
  pairingId: string;
  routeId: string;
  relayOrigin: string;
  /** The version the desktop is spoken to in: from the QR code, and after that only from an authenticated message. */
  protocolVersion: number;
  desktopPublicKey: string;
  /** The computer chose it, and another one could choose it too. */
  deviceId: string;
  channelId: string;
  devicePublicKey: string;
  deviceSecretKey: string;
  renewalToken: string;
  channelTicket?: string;
  channelTicketExpiresAt?: number;
  pairedAt: number;
  name: string;
  /** What the hardware keys are good for. */
  mode: PhoneMode;
}

/** What is kept of the office for when it can't be reached. No approval's contents. */
export interface SavedView {
  snapshot: PhoneSnapshot;
  can: Permission[];
  lang: string;
  at: number;
}

export interface PhonePrefs {
  lang?: string;
  alertsOptIn?: boolean;
}

export interface SavedPhone {
  pairing: SavedPairing;
  view?: SavedView;
  /** Commands that have no final answer yet, to ask about. Never their text. */
  open?: SentCommand[];
}

/** Each call runs alone, after the one before it: another tab of the same app shares the storage. One that rejects may be tried again. */
export interface PhoneStorage {
  /** Null only when nothing is paired. Rejects when the phone can't say, as while it's locked. */
  load(): Promise<SavedPhone | null>;
  /** Makes it the one pairing, and only then deletes what was saved of the one before. Rejected is not saved: the one before stays whole. */
  save(pairing: SavedPairing): Promise<void>;
  /** Only if this pairing is still the one saved. */
  keep(pairingId: string, view: SavedView): Promise<void>;
  /** Clears the one-shot admission ticket. Only if this pairing is still the one saved. */
  spendTicket(pairingId: string): Promise<void>;
  /** Only if this pairing is still the one saved. */
  keepOpen(pairingId: string, open: SentCommand[]): Promise<void>;
  /** Deletes what is saved, unless a pairing is named and another is saved by now: then false. A named one that isn't listed is erased all the same. */
  forget(pairingId?: string): Promise<boolean>;
  loadPrefs(): Promise<PhonePrefs>;
  savePrefs(prefs: Partial<PhonePrefs>): Promise<void>;
}

/** Strip approval action payloads before any persistence or offline rendering (`C-STORAGE`). */
export const withoutActions = (snapshot: PhoneSnapshot): PhoneSnapshot =>
  ({ ...snapshot, approvals: snapshot.approvals.map(({ action: _, ...rest }) => rest) });
