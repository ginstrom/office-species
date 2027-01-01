import { Platform } from 'react-native';
import type { SavedPairing, SavedView } from '../../src/shared/phoneClient/storage';
import { createStorage } from '../src/storage';
import { change, deleteApp, newPhone, phone } from './fakes/phone';

/** For `storage.android.test.ts`, which runs this file too. */
export { createStorage };
export * from './fakes/phone';

jest.mock('expo-secure-store', () => jest.requireActual('./fakes/phone').secureStore);
jest.mock('expo-file-system', () => jest.requireActual('./fakes/phone').fileSystem);
jest.mock('../src/hardwareKeys', () => ({
  removeHardwareKeys: async (id: string) => {
    const fake = jest.requireActual('./fakes/phone');
    fake.change(`remove keys ${id}`, () => fake.phone.hardwareKeys.delete(id));
  }
}));

const OFFICE = 'Fixture Office 事務所';
export const pairing = (n: number, more: Partial<SavedPairing> = {}): SavedPairing => ({
  schemaVersion: 3, pairingId: `pairing-${n}_AAAAAAAAAAAA`, routeId: `route-${n}`, relayOrigin: 'https://relay.example', protocolVersion: 5,
  desktopPublicKey: 'desk', deviceId: 'the-same-device', channelId: 'channel', devicePublicKey: 'pub', deviceSecretKey: `secret-${n}`,
  renewalToken: 'renew', channelTicket: 'ticket', channelTicketExpiresAt: 9, pairedAt: n, name: 'Mac', mode: 'full', ...more
});
export const view = (at: number): SavedView => ({
  at, lang: 'ja', can: ['view'] as unknown as SavedView['can'],
  snapshot: {
    office: { name: OFFICE, lang: 'ja' }, people: 1, needs: [], questions: [], jobs: [], agents: [], controls: [],
    approvals: [{ id: 'a1', action: { secret: 'the contents' } }], features: { claude: null, codex: null }
  } as unknown as SavedView['snapshot']
});
export const shown = (at: number): SavedView => {
  const v = view(at);
  return { ...v, snapshot: { ...v.snapshot, approvals: [{ id: 'a1' }] as never } };
};
const A = pairing(1);
const B = pairing(2);
export const open = [{ id: 'c1', a: 'pause', slot: 's', at: 1, stage: 'sent' }] as unknown as Parameters<ReturnType<typeof createStorage>['keepOpen']>[1];

/** Everything the phone holds, to compare. */
const held = () => ({ entries: [...phone.entries], files: [...phone.files].map(([name, bytes]) => [name, [...bytes]] as const).sort(([a], [b]) => (a < b ? -1 : 1)), keys: [...phone.hardwareKeys] });
export const entry = (part: string) => [...phone.entries.keys()].filter((k) => k.includes(part));

/** Runs `act` once for each change it makes, dying there; then starts the app again and looks. */
export async function dyingAnywhere(
  before: () => Promise<void>, act: (s: ReturnType<typeof createStorage>) => Promise<unknown>,
  after: (s: ReturnType<typeof createStorage>) => Promise<void>
): Promise<number> {
  for (let steps = 0; ; steps++) {
    newPhone();
    await before();
    const s = createStorage();
    phone.steps = steps;
    await act(s).catch(() => undefined);
    const died = phone.steps < 0;
    phone.steps = Infinity;
    phone.did = [];
    await after(createStorage());
    if (!died) return steps;
  }
}

beforeEach(newPhone);

test('a new app has nothing, and gives back what is saved after a restart', async () => {
  const s = createStorage();
  expect(await s.load()).toBeNull();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  await s.keepOpen(A.pairingId, open);
  await s.savePrefs({ lang: 'en' });
  const again = createStorage();
  expect(await again.load()).toEqual({ pairing: A, view: shown(5), open });
  expect(await again.loadPrefs()).toEqual({ lang: 'en' });
});

test('every entry is for this device only, and unlocked', async () => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  await s.load();
  await s.forget();
  expect(new Set(phone.options.map((o) => JSON.stringify(o)))).toEqual(
    new Set([JSON.stringify({ keychainAccessible: 6, keychainService: 'office-species' })]));
});

test('the last view is where no backup looks, and only the marker is elsewhere', async () => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  // Android's documents are in no backup either (`allowBackup` and secure store's rules): there the IDs are in a second place.
  expect([...phone.files.keys()].filter((f) => !f.startsWith('file:caches/'))).toEqual(
    ['file:documents/installed', ...(Platform.OS === 'android' ? ['file:documents/pairings'] : [])]);
  expect(phone.files.get('file:documents/installed')).toHaveLength(0);
});

test('no saved bytes have the office in them, nor an approval', async () => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  const saved = [...phone.entries.values(), ...[...phone.files.values()].map((b) => new TextDecoder().decode(b))].join('\n');
  for (const word of ['Fixture Office', '事務所', 'the contents', '"approvals"']) expect(saved).not.toContain(word);
  expect(JSON.stringify(await s.load())).not.toContain('the contents');
});

test('no two saved views look alike', async () => {
  const s = createStorage();
  await s.save(A);
  const file = () => [...phone.files].find(([name]) => name.startsWith('file:caches/'))![1];
  await s.keep(A.pairingId, view(5));
  const first = file();
  await s.keep(A.pairingId, view(5));
  expect(file()).not.toEqual(first);
});

test('dying while a pairing replaces another leaves one of them whole, and the next start ends the other', async () => {
  const seen = new Set<string>();
  const steps = await dyingAnywhere(async () => {
    const s = createStorage();
    await s.save(A);
    await s.keep(A.pairingId, view(5));
    await s.keepOpen(A.pairingId, open);
    await s.savePrefs({ lang: 'en', alertsOptIn: true });
    phone.hardwareKeys.add(A.pairingId);
  }, async (s) => {
    await s.noteKeys(B.pairingId);
    change('make keys', () => phone.hardwareKeys.add(B.pairingId));
    await s.save(B);
  }, async (s) => {
    const got = await s.load();
    const old = got?.pairing.pairingId === A.pairingId;
    expect(got).toEqual(old ? { pairing: A, view: shown(5), open } : { pairing: B });
    expect(await s.loadPrefs()).toEqual(old ? { lang: 'en', alertsOptIn: true } : { lang: 'en' });
    seen.add(got!.pairing.pairingId);
    const gone = old ? B : A;
    expect([...phone.entries.values()].join()).not.toContain(gone.pairingId);
    expect(entry(gone.pairingId)).toEqual([]);
    expect([...phone.files.keys()].filter((f) => f.includes(gone.pairingId))).toEqual([]);
    expect([...phone.hardwareKeys]).toEqual([(old ? A : B).pairingId]);
  });
  expect(seen.size).toBe(2);
  expect(steps).toBeGreaterThan(5);
});

test('dying in a save that nobody announced leaves nothing unlisted', async () => {
  await dyingAnywhere(() => createStorage().save(A), (s) => s.save(B), async (s) => {
    const id = (await s.load())?.pairing.pairingId;
    expect([A.pairingId, B.pairingId]).toContain(id);
    expect(entry('os-pairing-')).toEqual([`os-pairing-${id}`]);
  });
});

test('a save whose last write is refused, and everything after it, does not take the old one from who reads it', async () => {
  const s = createStorage();
  await s.save(A);
  await s.savePrefs({ lang: 'en', alertsOptIn: true });
  let lists = 0;
  phone.refuses = (what) => what === 'set os-pairings' && ++lists > 1;
  await expect(s.save(B)).rejects.toThrow('REFUSED');
  expect(await s.load()).toEqual({ pairing: A });
  expect(await s.loadPrefs()).toEqual({ lang: 'en', alertsOptIn: true });
  phone.refuses = null;
  expect(await s.forget(B.pairingId)).toBe(false);
  expect(await createStorage().load()).toEqual({ pairing: A });
  expect(await createStorage().loadPrefs()).toEqual({ lang: 'en', alertsOptIn: true });
  expect(entry(B.pairingId)).toEqual([]);
});

test('dying while a view is saved leaves the old or the new one', async () => {
  const seen = new Set<number>();
  await dyingAnywhere(async () => {
    const s = createStorage();
    await s.save(A);
    await s.keep(A.pairingId, view(5));
  }, (s) => s.keep(A.pairingId, view(6)), async (s) => {
    const got = await s.load();
    expect(got?.pairing).toEqual(A);
    expect([shown(5), shown(6)]).toContainEqual(got?.view);
    seen.add(got!.view!.at);
  });
  expect([...seen].sort()).toEqual([5, 6]);
});

test('dying twice, the second time in the next save, still leaves a whole view', async () => {
  // First between the deletion of the old file and the move of the new one.
  for (let first = 0; first < 4; first++) {
    await dyingAnywhere(async () => {
      const s = createStorage();
      await s.save(A);
      await s.keep(A.pairingId, view(5));
      const dying = createStorage();
      phone.steps = first;
      await dying.keep(A.pairingId, view(6)).catch(() => undefined);
      phone.steps = Infinity;
    }, (s) => s.keep(A.pairingId, view(7)), async (s) => {
      expect([5, 6, 7]).toContain((await s.load())?.view?.at);
    });
  }
});

test('dying while a ticket is spent leaves the pairing with or without it', async () => {
  const { channelTicket: _, channelTicketExpiresAt: __, ...spent } = A;
  await dyingAnywhere(() => createStorage().save(A), (s) => s.spendTicket(A.pairingId), async (s) => {
    expect([A, spent]).toContainEqual((await s.load())?.pairing);
  });
  expect((await createStorage().load())?.pairing).toEqual(spent);
});

test('dying while a pairing is forgotten leaves it whole or gone, and the next start ends it', async () => {
  await dyingAnywhere(async () => {
    const s = createStorage();
    await s.save(A);
    await s.keep(A.pairingId, view(5));
    await s.savePrefs({ lang: 'en', alertsOptIn: true });
    phone.hardwareKeys.add(A.pairingId);
  }, (s) => s.forget(), async (s) => {
    const got = await s.load();
    expect(await s.loadPrefs()).toEqual(got ? { lang: 'en', alertsOptIn: true } : { lang: 'en' });
    if (!got) expect([...phone.entries.values()].join()).not.toContain(A.pairingId);
    if (got) expect(got).toEqual({ pairing: A, view: shown(5) });
    else {
      expect(entry(A.pairingId)).toEqual([]);
      expect([...phone.files.keys()]).toEqual(['file:documents/installed']);
      expect(phone.hardwareKeys.size).toBe(0);
    }
  });
});

test.each([
  ['missing', () => phone.entries.delete(entry('os-view-key-')[0])],
  ['wrong', () => phone.entries.set(entry('os-view-key-')[0], 'ab'.repeat(32))],
  ['not a key', () => phone.entries.set(entry('os-view-key-')[0], 'x')],
  ['unreadable', () => { phone.unreadable = 'os-view-key-'; }]
])('a view key that is %s gives no view and keeps the pairing', async (_, spoil) => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  spoil();
  const before = held();
  expect(await createStorage().load()).toEqual({ pairing: A });
  expect(held()).toEqual(before);
});

test('after a lost view key, the next view is saved under a new one', async () => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  phone.entries.delete(entry('os-view-key-')[0]);
  await s.keep(A.pairingId, view(6));
  expect((await createStorage().load())?.view).toEqual(shown(6));
});

test('a changed or foreign view file gives no view', async () => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  const [name, bytes] = [...phone.files].find(([n]) => n.startsWith('file:caches/'))!;
  const key = phone.entries.get(entry('os-view-key-')[0])!;
  phone.files.set(name, bytes.map((b, i) => (i === 40 ? b ^ 1 : b)));
  expect(await createStorage().load()).toEqual({ pairing: A });
  // A's file under B's name, with A's key.
  await s.save(B);
  phone.entries.set(`os-view-key-${B.pairingId}`, key);
  phone.files.set(name.replace(A.pairingId, B.pairingId), bytes);
  expect(await createStorage().load()).toEqual({ pairing: B });
});

describe('the app was deleted and installed again', () => {
  const leftovers = async () => {
    const s = createStorage();
    await s.save(A);
    await s.keep(A.pairingId, view(5));
    await s.savePrefs({ lang: 'en' });
    await s.noteKeys(B.pairingId); // its keys were made, and the pairing never ended
    phone.hardwareKeys.add(A.pairingId).add(B.pairingId);
    deleteApp();
    phone.did = [];
  };

  test('everything old is cleared before the first call does anything', async () => {
    await leftovers();
    const C = pairing(3);
    await createStorage().save(C);
    const marked = phone.did.indexOf('create file:documents/installed');
    const firstNew = phone.did.findIndex((d) => d.startsWith('set '));
    expect(phone.did.slice(0, marked).some((d) => d === `remove keys ${A.pairingId}`)).toBe(true);
    expect(phone.did.slice(0, marked).some((d) => d === `remove keys ${B.pairingId}`)).toBe(true);
    expect(firstNew).toBeGreaterThan(marked);
    expect(phone.hardwareKeys.size).toBe(0);
    expect(await createStorage().load()).toEqual({ pairing: C });
    expect(await createStorage().loadPrefs()).toEqual({});
  });

  test('dying during the clearing is finished at the next start', async () => {
    const steps = await dyingAnywhere(leftovers, (s) => s.load(), async (s) => {
      expect(await s.load()).toBeNull();
      expect(phone.entries.size).toBe(0);
      expect(phone.hardwareKeys.size).toBe(0);
      expect([...phone.files.keys()]).toEqual(['file:documents/installed']);
    });
    expect(steps).toBeGreaterThan(5);
  });

  test('a key that will not go is tried again, and until then nothing is saved', async () => {
    await leftovers();
    phone.refuses = `remove keys ${B.pairingId}`;
    const s = createStorage();
    await expect(s.load()).rejects.toThrow();
    await expect(s.save(pairing(3))).rejects.toThrow();
    phone.refuses = null;
    expect(await s.load()).toBeNull();
    expect(phone.hardwareKeys.size).toBe(0);
  });

  test('on a locked phone nothing is cleared or marked', async () => {
    await leftovers();
    phone.locked = true;
    const before = held();
    await expect(createStorage().load()).rejects.toThrow();
    expect(held()).toEqual(before);
  });
});

test('a marker that could not be made refuses the save, or the next start would clear it', async () => {
  phone.createsNothing = true;
  await expect(createStorage().save(A)).rejects.toThrow('NO_MARKER');
  expect(phone.entries.size).toBe(0);
});

describe('a failed read', () => {
  const calls: [string, (s: ReturnType<typeof createStorage>) => Promise<unknown>][] = [
    ['load', (s) => s.load()],
    ['save', (s) => s.save(B)],
    ['keep', (s) => s.keep(A.pairingId, view(6))],
    ['spendTicket', (s) => s.spendTicket(A.pairingId)],
    ['keepOpen', (s) => s.keepOpen(A.pairingId, [])],
    ['forget', (s) => s.forget()],
    ['forget of one', (s) => s.forget(A.pairingId)],
    ['savePrefs', (s) => s.savePrefs({ lang: 'ja' })],
    ['noteKeys', (s) => s.noteKeys(B.pairingId)]
  ];
  const causes: [string, () => void][] = [
    ['a locked phone', () => { phone.locked = true; }],
    ['a Keychain that fails', () => { phone.unreadable = 'os-'; }],
    ['files that fail', () => { phone.unreadable = 'file:documents'; }]
  ];
  test.each(causes.flatMap(([why, fail]) => calls.map(([name, call]) => [why, name, fail, call] as const)))(
    '%s: %s rejects and changes nothing', async (_, __, fail, call) => {
      const s = createStorage();
      await s.save(A);
      await s.keep(A.pairingId, view(5));
      await s.savePrefs({ lang: 'en', alertsOptIn: true });
      phone.hardwareKeys.add(A.pairingId);
      const before = held();
      fail();
      const again = createStorage();
      await expect(call(again)).rejects.toThrow();
      expect(held()).toEqual(before);
      // The same app, when the phone can be read again.
      Object.assign(phone, { locked: false, unreadable: null });
      expect(await again.load()).toEqual({ pairing: A, view: shown(5) });
    });

  test.each(['os-pairings', 'os-pairing-', 'os-open-'])('of %s alone is not "no pairing"', async (name) => {
    const s = createStorage();
    await s.save(A);
    phone.unreadable = name;
    const before = held();
    await expect(s.load()).rejects.toThrow();
    expect(held()).toEqual(before);
  });

  test('of the view key makes no new one', async () => {
    const s = createStorage();
    await s.save(A);
    await s.keep(A.pairingId, view(5));
    phone.unreadable = 'os-view-key-';
    const before = held();
    await expect(s.keep(A.pairingId, view(6))).rejects.toThrow();
    expect(held()).toEqual(before);
  });
});

test('no error says which entry or pairing it was about, whatever fails', async () => {
  const C = pairing(3);
  const errors: { code?: unknown; message: string; stack?: string }[] = [];
  const everything = async () => {
    const s = createStorage();
    const tried = [
      () => s.load(), () => s.noteKeys(A.pairingId), () => s.save(A), () => s.keep(A.pairingId, view(5)), () => s.keepOpen(A.pairingId, open),
      () => s.savePrefs({ lang: 'en', alertsOptIn: true }), () => s.loadPrefs(), () => s.spendTicket(A.pairingId), () => s.keep(A.pairingId, view(6)),
      () => s.load(), () => s.save(B), () => s.forget(C.pairingId), () => s.forget(B.pairingId), () => s.forget()
    ];
    for (const call of tried) await call().catch((e) => errors.push(e));
  };
  await everything();
  expect(errors).toEqual([]);
  const changes = new Set(phone.did);
  expect([...changes].join()).toContain(`remove keys ${A.pairingId}`);
  const causes = [
    ...[...changes].map((what) => () => { phone.refuses = what; }),
    ...['os-pairings', 'os-pairing-', 'os-open-', 'os-view-key-', 'os-prefs', 'file:'].map((name) => () => { phone.unreadable = name; }),
    () => { phone.locked = true; },
    () => { phone.room = 0; }
  ];
  for (const fail of causes) {
    newPhone();
    await createStorage().load();
    fail();
    await everything();
  }
  expect(new Set(errors.map((e) => e.code))).toContain('REFUSED');
  for (const e of errors) {
    const { stack, ...rest } = e;
    expect(e.message).toBe(`storage: ${String(e.code)}`);
    expect(rest).toEqual({ code: e.code });
    expect('cause' in e).toBe(false);
    expect(stack).not.toMatch(/AAAAAAAA|os-(pair|open|view|prefs|noth)|file:(doc|cach)|went wrong/);
  }
});

test('an error that is no library\'s keeps none of its words', async () => {
  const s = createStorage();
  await s.save(A);
  const circular: Record<string, unknown> = {};
  circular[A.pairingId] = circular;
  const error = await s.savePrefs(circular).catch((e) => e);
  expect(error.message).toBe('storage: UNKNOWN');
  expect(error.stack).not.toContain(A.pairingId);
});

test('a record this app cannot read is no pairing, and stays', async () => {
  const s = createStorage();
  await s.save(A);
  for (const bad of ['{', 'null', JSON.stringify({ ...A, schemaVersion: 2 }), JSON.stringify({ ...A, mode: 'all' }), JSON.stringify({ ...A, pairingId: 'other' })]) {
    phone.entries.set(`os-pairing-${A.pairingId}`, bad);
    expect(await createStorage().load()).toBeNull();
    expect(phone.entries.get(`os-pairing-${A.pairingId}`)).toBe(bad);
  }
});

test('a second computer with the same device ID touches nothing of the first', async () => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  const before = held();
  expect(B.deviceId).toBe(A.deviceId);
  await s.keep(B.pairingId, view(6));
  await s.spendTicket(B.pairingId);
  await s.keepOpen(B.pairingId, open);
  expect(await s.forget(B.pairingId)).toBe(false);
  expect(held()).toEqual(before);
  expect(await s.forget(A.pairingId)).toBe(true);
  expect(await s.load()).toBeNull();
});

test('forgetting says so when something could not be deleted, and the next try ends it', async () => {
  const s = createStorage();
  await s.save(A);
  phone.hardwareKeys.add(A.pairingId);
  phone.refuses = 'remove keys';
  await expect(s.forget()).rejects.toThrow();
  phone.refuses = null;
  expect(await s.forget()).toBe(true);
  expect(phone.hardwareKeys.size).toBe(0);
  expect(entry(A.pairingId)).toEqual([]);
});

test.each(['remove keys', 'delete file:', 'delete os-open-', 'delete os-view-key-'])('a failed "%s" leaves no session key, nor anything else that could go', async (what) => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  await s.keepOpen(A.pairingId, open);
  phone.hardwareKeys.add(A.pairingId);
  phone.refuses = what;
  phone.did = [];
  await expect(s.forget()).rejects.toThrow('REFUSED');
  // Not what Android deletes to write: `os-nothing`, which is never there, and the second list before its new one.
  expect(phone.did.find((d) => /^(delete|remove)/.test(d) && !/ os-nothing$| file:documents/.test(d))).toBe(`delete os-pairing-${A.pairingId}`);
  expect(JSON.stringify([...phone.entries])).not.toContain(A.deviceSecretKey);
  const left = entry('os-open-').length + entry('os-view-key-').length + phone.hardwareKeys.size + [...phone.files.keys()].filter((f) => f.includes('last-view')).length;
  expect(left).toBe(1);
  phone.refuses = null;
  expect(await createStorage().load()).toBeNull();
  expect([...phone.entries.values()].join()).not.toContain(A.pairingId);
  expect(phone.hardwareKeys.size).toBe(0);
});

test('one that cannot be deleted does not stop the next, and is tried again at every start', async () => {
  const s = createStorage();
  await s.save(A);
  const [C, D] = [pairing(3), pairing(4)];
  for (const { pairingId } of [B, C, D]) {
    await s.noteKeys(pairingId);
    phone.hardwareKeys.add(pairingId);
  }
  phone.refuses = `remove keys ${B.pairingId}`;
  for (let start = 0; start < 2; start++) {
    expect(await createStorage().load()).toEqual({ pairing: A });
    expect([...phone.hardwareKeys]).toEqual([B.pairingId]);
  }
  phone.refuses = null;
  await createStorage().load();
  expect(phone.hardwareKeys.size).toBe(0);
});

test('after a reinstall too, one that cannot be deleted does not keep the others', async () => {
  const s = createStorage();
  await s.noteKeys(B.pairingId);
  await s.save(A);
  await s.noteKeys(B.pairingId);
  phone.hardwareKeys.add(A.pairingId).add(B.pairingId);
  deleteApp();
  phone.refuses = `remove keys ${A.pairingId}`;
  await expect(createStorage().load()).rejects.toThrow('REFUSED');
  expect(entry('os-pairing-')).toEqual([]);
  expect([...phone.hardwareKeys]).toEqual([A.pairingId]);
  phone.refuses = null;
  expect(await createStorage().load()).toBeNull();
  expect(phone.hardwareKeys.size).toBe(0);
});

test.each([['no', false], ['another', true]])('forgetting one that is not listed erases it, with %s pairing saved', async (_, other) => {
  const s = createStorage();
  await s.save(A);
  await s.keep(A.pairingId, view(5));
  await s.keepOpen(A.pairingId, open);
  const lost = [...phone.entries].filter(([k]) => k.includes(A.pairingId));
  const file = [...phone.files].find(([k]) => k.includes(A.pairingId))!;
  await s.forget();
  if (other) await s.save(B);
  const before = held();
  const lose = () => {
    lost.forEach(([k, v]) => phone.entries.set(k, v));
    phone.files.set(...file);
    phone.hardwareKeys.add(A.pairingId);
  };
  lose();
  expect(await s.forget(A.pairingId)).toBe(!other);
  expect(held()).toEqual(before);
  // Stuck, it is listed, and the next start goes on with it.
  lose();
  phone.refuses = 'remove keys';
  await expect(s.forget(A.pairingId)).rejects.toThrow('REFUSED');
  phone.refuses = null;
  expect(await createStorage().load()).toEqual(other ? { pairing: B } : null);
  expect(held()).toEqual(before);
});

test('a new or forgotten pairing ends the alerts and keeps the language', async () => {
  const s = createStorage();
  await s.save(A);
  await s.savePrefs({ lang: 'en' });
  await s.savePrefs({ alertsOptIn: true });
  expect(await s.loadPrefs()).toEqual({ lang: 'en', alertsOptIn: true });
  await s.save(B);
  expect(await s.loadPrefs()).toEqual({ lang: 'en' });
  expect(phone.entries.get('os-prefs')).toBe('{"lang":"en"}');
  await s.savePrefs({ alertsOptIn: true });
  await s.forget();
  expect(await s.loadPrefs()).toEqual({ lang: 'en' });
  expect(phone.entries.get('os-prefs')).toBe('{"lang":"en"}');
});

test('alerts that could not be ended are not the new pairing\'s, and no change of language makes them so', async () => {
  const s = createStorage();
  await s.save(A);
  await s.savePrefs({ lang: 'en', alertsOptIn: true });
  phone.refuses = 'set os-prefs';
  await s.save(B);
  expect(await s.loadPrefs()).toEqual({ lang: 'en' });
  phone.refuses = null;
  await s.savePrefs({ lang: 'ja' });
  expect(await s.loadPrefs()).toEqual({ lang: 'ja' });
  await s.savePrefs({ alertsOptIn: true });
  expect(await createStorage().loadPrefs()).toEqual({ lang: 'ja', alertsOptIn: true });
});

test('calls made together run one after another', async () => {
  const s = createStorage();
  await Promise.all([s.save(A), s.keep(A.pairingId, view(5)), s.spendTicket(A.pairingId), s.save(B), s.keep(A.pairingId, view(6)), s.keep(B.pairingId, view(7))]);
  expect(await s.load()).toEqual({ pairing: B, view: shown(7) });
  expect(entry(A.pairingId)).toEqual([]);
});

test('keys being made for a pairing survive until the next start', async () => {
  const s = createStorage();
  await s.save(A);
  await s.noteKeys(B.pairingId);
  change('make', () => phone.hardwareKeys.add(B.pairingId));
  await s.load();
  expect(phone.hardwareKeys.has(B.pairingId)).toBe(true);
  expect(await createStorage().load()).toEqual({ pairing: A });
  expect(phone.hardwareKeys.size).toBe(0);
});

test('forgetting one while another is being paired keeps the keys of the other, until the next start', async () => {
  const s = createStorage();
  await s.save(A);
  phone.hardwareKeys.add(A.pairingId);
  await s.noteKeys(B.pairingId);
  phone.hardwareKeys.add(B.pairingId);
  expect(await s.forget(A.pairingId)).toBe(true);
  expect(entry(A.pairingId)).toEqual([]);
  expect([...phone.hardwareKeys]).toEqual([B.pairingId]);
  await s.save(B);
  expect(await createStorage().load()).toEqual({ pairing: B });
  expect([...phone.hardwareKeys]).toEqual([B.pairingId]);

  // Never saved: gone at the next start.
  const C = pairing(3);
  await s.noteKeys(C.pairingId);
  phone.hardwareKeys.add(C.pairingId);
  await s.forget(B.pairingId);
  expect([...phone.hardwareKeys]).toEqual([C.pairingId]);
  expect(await createStorage().load()).toBeNull();
  expect(phone.hardwareKeys.size).toBe(0);
});

test.each([['everything', undefined], ['the one being paired', B.pairingId]])('forgetting %s takes the keys being made too', async (_, id) => {
  const s = createStorage();
  await s.noteKeys(B.pairingId);
  phone.hardwareKeys.add(B.pairingId);
  expect(await s.forget(id)).toBe(true);
  expect(phone.hardwareKeys.size).toBe(0);
  // Another key may still come, so it stays listed until the next start.
  await createStorage().load();
  expect(phone.entries.get('os-pairings')).not.toContain(B.pairingId);
});

describe('a key that appears after its pairing was forgotten', () => {
  type Storage = ReturnType<typeof createStorage>;
  const late = () => phone.hardwareKeys.add(B.pairingId);
  const C = pairing(3);
  const calls: [string, (s: Storage) => Promise<unknown>][] = [
    ['forget', (s) => s.forget()],
    ['forget of it', (s) => s.forget(B.pairingId)],
    ['forget, twice', async (s) => { await s.forget(); await s.forget(); }],
    ['forget, and the next attempt forgotten too', async (s) => { await s.forget(); await s.noteKeys(C.pairingId); await s.forget(); }],
    ['forget, and another saved', async (s) => { await s.forget(); await s.noteKeys(C.pairingId); await s.save(C); }]
  ];
  test.each(calls)('is deleted at the next start (%s)', async (_, call) => {
    const s = createStorage();
    await s.noteKeys(B.pairingId);
    await call(s);
    late();
    const saved = await s.load();
    expect(await createStorage().load()).toEqual(saved);
    expect(phone.hardwareKeys.size).toBe(0);
    expect(phone.entries.get('os-pairings')).not.toContain(B.pairingId);
  });

  test.each(calls)('is deleted at the next start, wherever the app dies (%s)', async (_, call) => {
    await dyingAnywhere(() => createStorage().save(A), async (s) => {
      await s.noteKeys(B.pairingId);
      // Made while the calls go on, or after the last of them.
      try { await call(s); } finally { late(); }
    }, async (s) => {
      await s.load();
      expect([...phone.hardwareKeys]).toEqual([]);
    });
  });

  test('is not looked for once the pairing was saved and forgotten', async () => {
    const s = createStorage();
    await s.noteKeys(B.pairingId);
    await s.save(B);
    await s.forget();
    expect(phone.entries.get('os-pairings')).not.toContain(B.pairingId);
  });
});
