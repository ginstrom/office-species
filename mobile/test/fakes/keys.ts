/**
 * The biometrics library 1.0.1 and our `key-level` module, as their native code behaves (read for native-12).
 * Real P-256 keys from Node stand in for the hardware.
 */
import { generateKeyPairSync, sign as nodeSign, type KeyObject } from 'node:crypto';

interface NativeKey { privateKey: KeyObject; level: string; prompt: boolean; strength?: string; credentials: boolean }
type Level = { level: string } | null;

const fresh = () => ({
  os: 'android' as 'android' | 'ios',
  keys: new Map<string, NativeKey>(),
  /** What happened, in order. */
  log: [] as string[],
  /** What is enrolled. */
  enrolled: 'strong' as 'strong' | 'weak' | 'none',
  /** Where a new key goes, in the words of `key-level`. */
  level: 'strongbox',
  /** Instead of the real answer of `key-level`, by the start of the alias. It may throw. */
  read: {} as Record<string, () => Level>,
  /** The next calls that fail, as "create os-identity", with the code of the rejection. */
  fail: new Map<string, string>(),
  /**
   * The key store answers every question with an error. Android's library then takes a key for one that isn't there:
   * a deletion resolves and deletes nothing, and a creation gets past `failIfExists` and fails.
   */
  storeFails: false,
  /** The next "create" that makes its key and then rejects, as iOS does when it can't export the public half. */
  failAfter: new Map<string, string>(),
  /** Instead of the real public key or signature: base64. */
  publicKey: undefined as string | undefined,
  signature: undefined as string | undefined
});
export const native = fresh();
export const newKeys = (): void => { Object.assign(native, fresh()); };

const rejection = (code: string, alias: string) => Object.assign(new Error(`${code} for '${alias}'`), { code });
const kind = (alias: string) => alias.split('-').slice(0, 2).join('-');
function step(what: string, alias: string): void {
  native.log.push(`${what} ${alias}`);
  const code = native.fail.get(`${what} ${kind(alias)}`);
  if (code) throw rejection(code, alias);
}

export const library = {
  BiometricStrength: { Strong: 'strong', Weak: 'weak' },
  InputEncoding: { UTF8: 'utf8', Base64: 'base64' },
  SignatureAlgorithm: { SHA256withECDSA: 'SHA256withECDSA', SHA512withECDSA: 'SHA512withECDSA' },

  isSensorAvailable: async () => {
    const { enrolled, os } = native;
    if (os === 'ios') {
      return enrolled === 'strong'
        ? { available: true, biometryType: 'FaceID', isDeviceSecure: true }
        : { available: false, biometryType: 'None', errorCode: 'BIOMETRY_NOT_ENROLLED', isDeviceSecure: true };
    }
    // Android answers "available" for weak biometrics too, also when asked for strong ones.
    if (enrolled === 'none') return { available: false, errorCode: 'BiometricErrorNoneEnrolled', isDeviceSecure: true };
    return { available: true, biometryType: 'Biometrics', biometricStrength: enrolled, isDeviceSecure: true, ...(enrolled === 'weak' && { fallbackUsed: 'weak' }) };
  },

  createKeysWithOptions: async (o: {
    keyAlias: string; keyType?: string; requireAuthentication?: boolean; biometricStrength?: string;
    allowDeviceCredentials?: boolean; failIfExists?: boolean; useStrongBox?: boolean;
  }) => {
    step('create', o.keyAlias);
    if (native.storeFails) throw rejection('CREATE_KEYS_ERROR', o.keyAlias);
    if (o.failIfExists && native.keys.has(o.keyAlias)) throw rejection('KEY_ALREADY_EXISTS', o.keyAlias);
    const prompt = o.requireAuthentication ?? true;
    native.keys.delete(o.keyAlias);
    if (prompt && native.os === 'android' && native.enrolled !== 'strong') throw rejection('CREATE_KEYS_ERROR', o.keyAlias);
    // Left out, the type is RSA on Android.
    const rsa = (o.keyType ?? (native.os === 'android' ? 'rsa2048' : 'ec256')) === 'rsa2048';
    const pair = rsa ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' });
    native.keys.set(o.keyAlias, {
      privateKey: pair.privateKey, prompt, credentials: prompt && (o.allowDeviceCredentials ?? false), strength: prompt ? o.biometricStrength : undefined,
      level: native.level === 'strongbox' && o.useStrongBox === false ? 'tee' : native.level
    });
    const code = native.failAfter.get(`create ${kind(o.keyAlias)}`);
    if (code) throw rejection(code, o.keyAlias);
    return { publicKey: native.publicKey ?? pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
  },

  deleteKeys: async (alias: string) => {
    step('delete', alias);
    if (native.storeFails) return { success: true };
    native.keys.delete(alias);
    return { success: true };
  },

  /** Never prompts, and never rejects: what goes wrong is in the answer. */
  sign: async (o: { keyAlias: string; data: string; inputEncoding?: string; algorithm?: string }) => {
    native.log.push(`sign ${o.keyAlias}`);
    const no = (errorCode: string) => ({ success: false, error: `${errorCode} for '${o.keyAlias}'`, errorCode });
    const key = native.keys.get(o.keyAlias);
    if (!key) return no('KEY_NOT_FOUND');
    if (key.prompt) return no('KEY_REQUIRES_AUTHENTICATION');
    // iOS takes base64 with its padding only.
    if (o.inputEncoding === 'base64' && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(o.data)) return no('INVALID_INPUT_ENCODING');
    const data = Buffer.from(o.data, o.inputEncoding === 'base64' ? 'base64' : 'utf8');
    const made = nodeSign(o.algorithm === 'SHA512withECDSA' ? 'sha512' : 'sha256', data, { key: key.privateKey, dsaEncoding: 'der' });
    return { success: true, signature: native.signature ?? made.toString('base64') };
  },

  /** On iOS it asks for the passcode even for a key without a prompt. */
  signWithOptions: async (o: { keyAlias: string; data: string; inputEncoding?: string }) => {
    native.log.push('prompt');
    return library.sign(o);
  }
};

export const keyLevel = {
  read: (alias: string): Level => {
    const instead = native.read[kind(alias)];
    if (instead) return instead();
    // Android 12 and later. Before that, `getKey` too gives null for an error.
    if (native.storeFails) throw new Error(`no answer about '${alias}'`);
    const key = native.keys.get(alias);
    return key ? { level: key.level } : null;
  }
};
