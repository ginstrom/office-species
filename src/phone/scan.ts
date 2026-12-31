/**
 * What the camera sees. Only a relay invitation URL for this PWA's own origin counts:
 * anything else could send the phone, and its pairing, somewhere else.
 */
import jsQR from 'jsqr';
import { parseRelayInvitation, type InvitationOptions, type RelayInvitation } from '../shared/phone/relayProtocol';

export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** Null: no QR code in the picture. `other`: one that isn't a valid pairing invitation for this origin. */
export function readPairInvitation(
  picture: Pixels,
  origin: string,
  options: InvitationOptions = {}
): { invitation: RelayInvitation } | { other: true } | null {
  const found = jsQR(picture.data, picture.width, picture.height, { inversionAttempts: 'dontInvert' });
  if (!found) return null;
  const parsed = parseRelayInvitation(found.data, options);
  if (!parsed.ok || parsed.value.origin !== origin) return { other: true };
  return { invitation: parsed.value };
}
