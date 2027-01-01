/** Checks what a phone's hardware key signed. No electron import. */
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { decodeBase64UrlExact } from '../../shared/phone/relayProtocol';

/** Null for anything but a point on P-256. */
function p256(key: string): KeyObject | null {
  const der = decodeBase64UrlExact(key);
  if (!der) return null;
  try {
    const publicKey = createPublicKey({ key: Buffer.from(der), format: 'der', type: 'spki' });
    // P-256's name in OpenSSL. No other kind of key has a curve with that name.
    return publicKey.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? publicKey : null;
  } catch {
    return null;
  }
}

/** Whether signatures can be checked with this key at all: SPKI DER, in base64url. */
export const isP256 = (key: string): boolean => p256(key) !== null;

/** ECDSA on P-256 with SHA-256. The key is SPKI DER and the signature DER, both in base64url. Anything else is false. */
export function signedBy(key: string, data: Uint8Array, sig: string): boolean {
  const publicKey = p256(key);
  const signature = decodeBase64UrlExact(sig);
  if (!publicKey || !signature) return false;
  try {
    return verify('sha256', data, { key: publicKey, dsaEncoding: 'der' }, signature);
  } catch {
    return false;
  }
}
