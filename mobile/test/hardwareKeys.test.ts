import { Platform } from 'react-native';
import { keysText, modeOf, readKeysMessage, statement } from '../../src/shared/phone/phoneKeys';
import { encodeBase64Url } from '../../src/shared/phone/relayProtocol';
import { signedBy } from '../../src/main/phone/signatures';
import { createHardwareKeys, removeHardwareKeys } from '../src/hardwareKeys';
import { native, newKeys } from './fakes/keys';

jest.mock('@sbaiahmed1/react-native-biometrics', () => jest.requireActual('./fakes/keys').library);
jest.mock('expo', () => ({
  requireNativeModule: (name: string) => {
    if (name !== 'KeyLevel') throw new Error(`no module ${name}`);
    return jest.requireActual('./fakes/keys').keyLevel;
  }
}));

// Ends and starts as base64url can: with both of its own characters.
const ID = '-pairing_AAAAAAAAAAA-_';
const IDENTITY = `os-identity-${ID}`;
const AUTHORIZE = `os-authorize-${ID}`;
const HASH = new Uint8Array(64).fill(7);

let noted: () => Promise<void>;
const keys = createHardwareKeys({ noteKeys: (id) => { native.log.push(`note ${id}`); return noted(); } });
const names = () => [...native.keys.keys()];

beforeEach(() => {
  newKeys();
  Platform.OS = native.os;
  noted = async () => {};
});

/** RFC 6979, A.2.5: P-256 with SHA-256, over "sample" and "test". `r` and `s` start high, and high and low. */
const POINT = '60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb67903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299';
const SPKI = Buffer.from(`3059301306072a8648ce3d020106082a8648ce3d03010703420004${POINT}`, 'hex');
const SIGNED = {
  sample: '3046022100efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716022100f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8',
  test: '3045022100f1abb023518351cd71d881567b1ea663ed3efcf6c5132b354f28d3b0b7d383670220019f4113742a2b14bd25926b49c649155f267e60d3814b4c0cc84250e46f0083'
};

describe.each(['ios', 'android'] as const)('on %s', (os) => {
  beforeEach(() => {
    Platform.OS = native.os = os;
    native.level = os === 'ios' ? 'secure-enclave' : 'strongbox';
  });

  test('makes both keys, and the computer accepts what they say and sign', async () => {
    const set = await keys.create(ID);
    expect(names()).toEqual([IDENTITY, AUTHORIZE]);
    expect(modeOf(set)).toBe('full');
    const pair = statement('pair', HASH, keysText(set));
    const sig = encodeBase64Url(await keys.signIdentity(ID, pair));
    expect(readKeysMessage({ t: 'keys', ...set, sig })).toEqual({ t: 'keys', ...set, sig });
    expect(signedBy(set.identity, pair, sig)).toBe(true);
    expect(signedBy(set.authorize!.key, pair, sig)).toBe(false);
  });

  test('the authorization key asks for strong biometrics, and the identity key for nothing', async () => {
    await keys.create(ID);
    expect(native.keys.get(AUTHORIZE)).toMatchObject({ prompt: true, strength: 'strong', credentials: false });
    expect(native.keys.get(IDENTITY)).toMatchObject({ prompt: false });
  });

  test('signing never asks the person for anything', async () => {
    await keys.create(ID);
    await keys.signIdentity(ID, HASH);
    expect(native.log).not.toContain('prompt');
  });

  test.each(['none', 'weak'] as const)('without strong biometrics (%s) there is no authorization key', async (enrolled) => {
    native.enrolled = enrolled;
    const set = await keys.create(ID);
    expect(set).not.toHaveProperty('authorize');
    expect(modeOf(set)).toBe('limited');
    expect(names()).toEqual([IDENTITY]);
    expect(native.log).not.toContain(`create ${AUTHORIZE}`);
  });

  test('keys that are there are neither replaced nor removed', async () => {
    const set = await keys.create(ID);
    const before = new Map(native.keys);
    await expect(keys.create(ID)).rejects.toThrow('KEY_ALREADY_EXISTS');
    expect(native.keys).toEqual(before);
    expect(signedBy(set.identity, HASH, encodeBase64Url(await keys.signIdentity(ID, HASH)))).toBe(true);
  });

  test.each([IDENTITY, AUTHORIZE])('with only %s there, it is neither taken over nor removed, and none is made', async (left) => {
    await keys.create(ID);
    native.keys.delete(left === IDENTITY ? AUTHORIZE : IDENTITY);
    const before = new Map(native.keys);
    native.log = [];
    await expect(keys.create(ID)).rejects.toThrow('KEY_ALREADY_EXISTS');
    expect(native.keys).toEqual(before);
    // Noted all the same, so that storage removes what no pairing has.
    expect(native.log).toEqual([`note ${ID}`]);
  });

  test('keys that are there survive a second call whose creation would fail for another reason', async () => {
    await keys.create(ID);
    const before = new Map(native.keys);
    native.fail.set('create os-identity', 'CREATE_KEYS_ERROR');
    await expect(keys.create(ID)).rejects.toThrow('KEY_ALREADY_EXISTS');
    expect(native.keys).toEqual(before);
  });

  test.each(['os-identity', 'os-authorize'])('when nobody can say whether %s is there, nothing is made or removed', async (which) => {
    native.read[which] = () => { throw new Error(`no answer about '${which}-${ID}'`); };
    const error = await keys.create(ID).catch((e) => e);
    expect(error.message).toBe('hardware keys: KEY_READ_FAILED');
    expect(native.log).toEqual([`note ${ID}`]);
  });

  test('two calls at once for one pairing leave the first one whole', async () => {
    const [first, second] = await Promise.allSettled([keys.create(ID), keys.create(ID)]);
    expect([first.status, second.status]).toEqual(['fulfilled', 'rejected']);
    expect(names()).toEqual([IDENTITY, AUTHORIZE]);
  });

  test.each(['os-identity', 'os-authorize'])('a failed %s leaves no key, made or not', async (which) => {
    for (const fail of [native.fail, native.failAfter]) {
      fail.set(`create ${which}`, 'USER_CANCELLED');
      await expect(keys.create(ID)).rejects.toThrow('USER_CANCELLED');
      expect(names()).toEqual([]);
      fail.clear();
    }
  });

  test('a pair that fails and can\'t be removed still says why it failed', async () => {
    native.fail.set('create os-authorize', 'KEY_CREATION_FAILED').set('delete os-identity', 'KEY_DELETION_FAILED');
    await expect(keys.create(ID)).rejects.toThrow('KEY_CREATION_FAILED');
    expect(native.log).toContain(`delete ${AUTHORIZE}`);
  });
});

test('the keys are noted, and that is saved, before the first one is made', async () => {
  let saved = () => {};
  noted = () => new Promise((resolve) => { saved = resolve; });
  const made = keys.create(ID);
  await new Promise(setImmediate);
  expect(native.log).toEqual([`note ${ID}`]);
  saved();
  await made;
  expect(names()).toHaveLength(2);
});

test('no key is made when they can\'t be noted', async () => {
  noted = async () => { throw new Error('full'); };
  await expect(keys.create(ID)).rejects.toThrow('full');
  expect(native.log).toEqual([`note ${ID}`]);
});

describe('the level', () => {
  test.each([
    ['strongbox', 'strongbox'], ['tee', 'trusted-environment'], ['secure-enclave', 'secure-enclave'], ['software', 'software'],
    ['unknown', 'software'], ['something new', 'software'], ['toString', 'software']
  ])('%s counts as %s', async (said, level) => {
    native.level = said;
    expect(await keys.create(ID)).toMatchObject({ level, authorize: { level } });
  });

  test.each([
    ['gives nothing', () => null],
    ['throws', () => { throw new Error('the key store is gone'); }]
  ])('is software when reading it %s, for that key alone', async (_, read) => {
    // Before the key is made, it isn't there.
    const once = (name: string) => () => (native.keys.has(name) ? read() : null);
    native.read['os-identity'] = once(IDENTITY);
    expect(await keys.create(ID)).toMatchObject({ level: 'software', authorize: { level: 'strongbox' } });
    await keys.remove(ID);
    native.read = { 'os-authorize': once(AUTHORIZE) };
    expect(await keys.create(ID)).toMatchObject({ level: 'strongbox', authorize: { level: 'software' } });
  });
});

describe('fixed vectors', () => {
  test.each(['sample', 'test'] as const)('a key and a signature of "%s" from the phone reach the computer unchanged', async (text) => {
    native.enrolled = 'none';
    native.publicKey = SPKI.toString('base64');
    native.signature = Buffer.from(SIGNED[text], 'hex').toString('base64');
    const data = new TextEncoder().encode(text);
    const set = await keys.create(ID);
    const sig = await keys.signIdentity(ID, data);
    expect(set.identity).toBe(SPKI.toString('base64url'));
    expect(Buffer.from(sig).toString('hex')).toBe(SIGNED[text]);
    expect(signedBy(set.identity, data, encodeBase64Url(sig))).toBe(true);
    expect(signedBy(set.identity, new TextEncoder().encode('other'), encodeBase64Url(sig))).toBe(false);
  });

  test.each([
    ['a bare point', Buffer.from(`04${POINT}`, 'hex').toString('base64')],
    ['a key with more after it', Buffer.concat([SPKI, Buffer.from([0])]).toString('base64')],
    ['nothing', ''],
    ['text that isn\'t base64', '%%%']
  ])('%s is no public key, and leaves no key behind', async (_, publicKey) => {
    native.publicKey = publicKey;
    await expect(keys.create(ID)).rejects.toThrow('BAD_PUBLIC_KEY');
    expect(names()).toEqual([]);
  });

  test('a signature that isn\'t DER is refused', async () => {
    await keys.create(ID);
    native.signature = Buffer.alloc(64, 1).toString('base64');
    await expect(keys.signIdentity(ID, HASH)).rejects.toThrow('BAD_SIGNATURE');
  });
});

test.each([0, 1, 2])('data of any length is signed as it is (%s over a multiple of three)', async (more) => {
  const { identity } = await keys.create(ID);
  const data = Uint8Array.from({ length: 255 + more }, (_, i) => 255 - i);
  expect(signedBy(identity, data, encodeBase64Url(await keys.signIdentity(ID, data)))).toBe(true);
});

test('signing without a key rejects, and no error says which pairing it was', async () => {
  const errors = [await keys.signIdentity(ID, HASH).catch((e) => e)];
  native.fail.set('delete os-identity', 'KEY_DELETION_FAILED');
  errors.push(await removeHardwareKeys(ID).catch((e) => e));
  native.fail.set('create os-identity', 'KEY_CREATION_FAILED');
  errors.push(await keys.create(ID).catch((e) => e));
  expect(errors.map((e) => e.message)).toEqual(['hardware keys: KEY_NOT_FOUND', 'hardware keys: KEY_DELETION_FAILED', 'hardware keys: KEY_CREATION_FAILED']);
  expect(errors.some((e) => 'cause' in e)).toBe(false);
});

describe('removing', () => {
  const OTHER = 'other_pairing_AAAAAAAA';

  test('deletes both keys of that pairing alone, and again without a complaint', async () => {
    await keys.create(ID);
    await keys.create(OTHER);
    await keys.remove(ID);
    expect(names()).toEqual([`os-identity-${OTHER}`, `os-authorize-${OTHER}`]);
    await removeHardwareKeys(ID);
    expect(names()).toHaveLength(2);
  });

  test.each(['os-identity', 'os-authorize'])('rejects when %s can\'t be deleted, deletes the other, and can be tried again', async (which) => {
    await keys.create(ID);
    native.fail.set(`delete ${which}`, 'KEY_DELETION_FAILED');
    await expect(removeHardwareKeys(ID)).rejects.toThrow('KEY_DELETION_FAILED');
    expect(names()).toEqual([`${which}-${ID}`]);
    native.fail.clear();
    await removeHardwareKeys(ID);
    expect(names()).toEqual([]);
  });

  test('on Android, a key store error that looks like a deletion is none, and can be tried again', async () => {
    await keys.create(ID);
    native.storeFails = true;
    const error = await removeHardwareKeys(ID).catch((e) => e);
    expect(error?.message).toBe('hardware keys: KEY_READ_FAILED');
    expect(names()).toHaveLength(2);
    native.storeFails = false;
    await removeHardwareKeys(ID);
    expect(names()).toEqual([]);
  });

  test.each(['os-identity', 'os-authorize'])('on Android, %s still being there after its deletion is a failure', async (which) => {
    await keys.create(ID);
    native.read[which] = () => ({ level: 'tee' });
    await expect(removeHardwareKeys(ID)).rejects.toThrow('KEY_DELETION_FAILED');
    expect(names()).toEqual([]);
  });
});
