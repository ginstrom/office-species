/**
 * What the camera sees. Only a code for this office's own address counts:
 * anything else could send the phone, and its pairing, somewhere else.
 */
import jsQR from 'jsqr';
import { pairCodeIn } from './routes';

export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** Null: no QR code in the picture. `other`: one that isn't this office's pairing code. */
export function readPairCode(picture: Pixels, origin: string): { code: string } | { other: true } | null {
  const found = jsQR(picture.data, picture.width, picture.height, { inversionAttempts: 'dontInvert' });
  if (!found) return null;
  const code = found.data.startsWith(`${origin}/`) ? pairCodeIn(found.data.slice(origin.length + 1)) : null;
  return code ? { code } : { other: true };
}
