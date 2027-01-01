/** What the camera sees. */
import jsQR from 'jsqr';

export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** The text of the QR code in the picture. Null: there is none. */
export const readCode = (picture: Pixels): string | null =>
  jsQR(picture.data, picture.width, picture.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
