/**
 * Contract X4 as the phone app needs it now. native-10 brings these types to src/shared/phoneClient/storage.ts
 * (and `PhoneMode` to src/shared/phone/phoneKeys.ts): then delete this file and import them from there.
 */
import type { SentCommand } from '../../src/shared/phoneClient/commands';
import type { PhonePrefs, SavedView } from '../../src/shared/phoneClient/storage';

export type PhoneMode = 'full' | 'limited' | 'view-only';

export interface SavedPairing {
  schemaVersion: 3;
  /** 16 random bytes in base64url, made by the phone for each attempt. */
  pairingId: string;
  routeId: string;
  relayOrigin: string;
  protocolVersion: number;
  desktopPublicKey: string;
  deviceId: string;
  channelId: string;
  devicePublicKey: string;
  deviceSecretKey: string;
  renewalToken: string;
  channelTicket?: string;
  channelTicketExpiresAt?: number;
  pairedAt: number;
  name: string;
  mode: PhoneMode;
}

export interface SavedPhone {
  pairing: SavedPairing;
  view?: SavedView;
  /** Commands that have no final answer yet, to ask about. Never their text. */
  open?: SentCommand[];
}

/** Each call runs alone, after the one before it. One that rejects may be tried again. */
export interface PhoneStorage {
  /** Null only when nothing is paired. Rejects when the phone can't say, as while it's locked. */
  load(): Promise<SavedPhone | null>;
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
