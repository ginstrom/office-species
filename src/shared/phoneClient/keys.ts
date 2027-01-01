/** The phone's hardware keys, as each app brings them (`X4`). The private halves never leave the hardware. */
import type { PhoneKeySet } from '../phone/phoneKeys';

export interface PhoneKeysPort {
  /** Makes the keys once for this pairing and never replaces any. */
  create(pairingId: string): Promise<PhoneKeySet>;
  /** ECDSA with SHA-256 over `data`, as DER. Rejects with the `code` of `isLocked` while the phone is locked. */
  signIdentity(pairingId: string, data: Uint8Array): Promise<Uint8Array>;
  remove(pairingId: string): Promise<void>;
}

/** Did the chip refuse only because the phone is locked? iOS says so, and it passes. */
export const isLocked = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'KEY_REQUIRES_AUTHENTICATION';
