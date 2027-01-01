/** Checks what a phone's hardware key signed. No electron import. */
import { createPublicKey, verify } from 'node:crypto';
import { decodeBase64UrlExact } from '../../shared/phone/relayProtocol';

/** ECDSA on P-256 with SHA-256. The key is SPKI DER and the signature DER, both in base64url. Anything else is false. */
export function signedBy(key: string, data: Uint8Array, sig: string): boolean {
  const der = decodeBase64UrlExact(key);
  const signature = decodeBase64UrlExact(sig);
  if (!der || !signature) return false;
  try {
    const publicKey = createPublicKey({ key: Buffer.from(der), format: 'der', type: 'spki' });
    // P-256's name in OpenSSL. No other kind of key has a curve with that name.
    if (publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return false;
    return verify('sha256', data, { key: publicKey, dsaEncoding: 'der' }, signature);
  } catch {
    return false;
  }
}
