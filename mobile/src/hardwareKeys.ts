/**
 * The phone's two hardware keys for each pairing (`X4`), made and used by the system's own key store.
 *
 * The library's errors name the key, and so the pairing: only their codes go on from here.
 */
import {
  BiometricStrength, createKeysWithOptions, deleteKeys, InputEncoding, isSensorAvailable, sign, SignatureAlgorithm
} from '@sbaiahmed1/react-native-biometrics';
import { requireNativeModule } from 'expo';
import { Platform } from 'react-native';
import { isPhoneKey, isPhoneSignature, type KeyLevel, type PhoneKeySet } from '../../src/shared/phone/phoneKeys';
import { decodeBase64UrlExact, encodeBase64Url } from '../../src/shared/phone/relayProtocol';
import type { PhoneKeysPort } from '../../src/shared/phoneClient/keys';
import type { AppStorage } from './storage';

const KeyLevelModule = requireNativeModule<{ read(alias: string): { level?: string } | null }>('KeyLevel');

const identityName = (pairingId: string) => `os-identity-${pairingId}`;
const authorizeName = (pairingId: string) => `os-authorize-${pairingId}`;

const failed = (code: string) => Object.assign(new Error(`hardware keys: ${code}`), { code });
const codeOf = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'UNKNOWN';
};
/** A call of the library, whose error keeps only its code. */
const native = <T>(call: Promise<T>): Promise<T> => call.catch((e: unknown) => { throw failed(codeOf(e)); });

/** The library takes and gives base64 with padding. */
const toBase64 = (bytes: Uint8Array): string => {
  const text = encodeBase64Url(bytes).replace(/-/g, '+').replace(/_/g, '/');
  return text.padEnd(Math.ceil(text.length / 4) * 4, '=');
};
const fromBase64 = (text: string): string => text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Rejects what can't be told. iOS gives null for that too. */
function isThere(name: string): boolean {
  try {
    return KeyLevelModule.read(name) !== null;
  } catch {
    throw failed('KEY_READ_FAILED');
  }
}

/** Where the system says the key is. What it doesn't say, or says in words we don't know, is never better than software. */
function levelOf(name: string): KeyLevel {
  let level: string | undefined;
  try {
    level = KeyLevelModule.read(name)?.level;
  } catch {
    return 'software';
  }
  switch (level) {
    case 'strongbox':
    case 'secure-enclave':
      return level;
    case 'tee':
      return 'trusted-environment';
    default:
      return 'software';
  }
}

/** Asked for strong biometrics, Android also says "available" when it has only weak ones. iOS has one kind and doesn't name it. */
async function hasStrongBiometrics(): Promise<boolean> {
  const sensor = await native(isSensorAvailable({ biometricStrength: BiometricStrength.Strong }));
  return sensor.available && (sensor.biometricStrength ?? BiometricStrength.Strong) === BiometricStrength.Strong;
}

/** Gives the public half, as SPKI DER in base64url. */
async function make(name: string, options: Parameters<typeof createKeysWithOptions>[0]): Promise<string> {
  const made = await native(createKeysWithOptions({ ...options, keyAlias: name, keyType: 'ec256', failIfExists: true }));
  const key = fromBase64(made.publicKey);
  if (!isPhoneKey(key)) throw failed('BAD_PUBLIC_KEY');
  return key;
}

/** On Android the library takes any error of the key store for "no such key", and says it was deleted. So look again. */
async function removeKey(name: string): Promise<void> {
  await native(deleteKeys(name));
  if (Platform.OS === 'android' && isThere(name)) throw failed('KEY_DELETION_FAILED');
}

/**
 * Deletes both keys of a pairing. One that isn't there is no failure. Rejects when one couldn't be deleted, after
 * trying the other: storage then keeps the ID and asks again at the next start.
 */
export async function removeHardwareKeys(pairingId: string): Promise<void> {
  const results = await Promise.allSettled([identityName(pairingId), authorizeName(pairingId)].map(removeKey));
  const bad = results.find((r) => r.status === 'rejected');
  if (bad) throw bad.reason;
}

export function createHardwareKeys(storage: Pick<AppStorage, 'noteKeys'>): PhoneKeysPort {
  return {
    async create(pairingId): Promise<PhoneKeySet> {
      await storage.noteKeys(pairingId);
      const strong = await hasStrongBiometrics();
      // They belong to an earlier call, or nobody knows: then nothing is deleted. Storage has the ID, and removes at
      // the next start what no pairing has.
      if ([identityName(pairingId), authorizeName(pairingId)].map(isThere).includes(true)) throw failed('KEY_ALREADY_EXISTS');
      let ours = false;
      try {
        const identity = await make(identityName(pairingId), { requireAuthentication: false });
        ours = true;
        const key = strong && await make(authorizeName(pairingId), {
          requireAuthentication: true, biometricStrength: BiometricStrength.Strong, allowDeviceCredentials: false
        });
        return {
          identity, level: levelOf(identityName(pairingId)),
          ...(key && { authorize: { key, level: levelOf(authorizeName(pairingId)) } })
        };
      } catch (e) {
        // An identity key that came since is another call's, with all its pair. Otherwise nothing of
        // this pair may stay. What can't be removed now is still noted, and storage removes it at the next start.
        if (ours || codeOf(e) !== 'KEY_ALREADY_EXISTS') await removeHardwareKeys(pairingId).catch(() => {});
        throw e;
      }
    },

    async signIdentity(pairingId, data) {
      // `sign` can't ask for anything. `signWithOptions` asks for the passcode on iOS, also for this key.
      const signed = await native(sign({
        keyAlias: identityName(pairingId), data: toBase64(data), inputEncoding: InputEncoding.Base64, algorithm: SignatureAlgorithm.SHA256withECDSA
      }));
      if (!signed.success) throw failed(signed.errorCode ?? 'UNKNOWN');
      const signature = fromBase64(signed.signature ?? '');
      const der = isPhoneSignature(signature) ? decodeBase64UrlExact(signature) : null;
      if (!der) throw failed('BAD_SIGNATURE');
      return der;
    },

    remove: removeHardwareKeys
  };
}
