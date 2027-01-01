/** What a phone keeps, and what any place it keeps it in must do (`X6`, `C-STORAGE`). Each app brings its own. */
import type { PhoneMode } from '../phone/phoneKeys';
import type { Permission, PhoneSnapshot } from '../phone/protocol';
import type { SentCommand } from './commands';

export interface SavedPairing {
  schemaVersion: 2;
  /** Made by the phone for each attempt. Its hardware keys go by it. */
  pairingId: string;
  /** What those keys are good for. */
  mode: PhoneMode;
  /** The version the desktop is spoken to in: from the QR code, and after that only from an authenticated message. Without one it's 2. */
  protocolVersion?: number;
  routeId: string;
  desktopPublicKey: string;
  deviceId: string;
  channelId: string;
  devicePublicKey: string;
  deviceSecretKey: string;
  channelTicket?: string;
  renewalToken?: string;
  pairedAt: number;
  /** Non-secret display/routing metadata preserved alongside `X6`. */
  name?: string;
  relayOrigin?: string;
  channelTicketExpiresAt?: number;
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

/** Each call is one transaction: another tab of the same app shares the storage. */
export interface PhoneStorage {
  load(): Promise<SavedPhone | null>;
  save(pairing: SavedPairing): Promise<void>;
  /** Only if this device is still the one saved. */
  keep(deviceId: string, view: SavedView): Promise<void>;
  /** Clears the one-shot admission ticket. Only if this device is still the one saved. */
  spendTicket(deviceId: string): Promise<void>;
  /** Only if this device is still the one saved. */
  keepOpen(deviceId: string, open: SentCommand[]): Promise<void>;
  /** Deletes what is saved, unless a device is named and another is saved by now: then false. */
  forget(deviceId?: string): Promise<boolean>;
  loadPrefs(): Promise<PhonePrefs>;
  savePrefs(prefs: Partial<PhonePrefs>): Promise<void>;
}

/** Strip approval action payloads before any persistence or offline rendering (`C-STORAGE`). */
export const withoutActions = (snapshot: PhoneSnapshot): PhoneSnapshot =>
  ({ ...snapshot, approvals: snapshot.approvals.map(({ action: _, ...rest }) => rest) });
