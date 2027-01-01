/** All of `storage.test.ts` on Android, and what only Android's secure store does. */
import { Platform } from 'react-native';
import type { SavedPairing } from '../../src/shared/phoneClient/storage';

Platform.OS = 'android';
// Brings the replaced Expo modules, and `beforeEach(newPhone)`. Importing storage first would give it the real ones.
const { change, createStorage, dyingAnywhere, entry, newPhone, open, pairing, phone, restart, shown, view } = jest.requireActual<typeof import('./storage.test')>('./storage.test');

const A = pairing(1);
const B = pairing(2);
type Storage = ReturnType<typeof createStorage>;
/** What another start finds, when there is room again. */
const restarted = (): Storage => {
  restart();
  phone.room = Infinity;
  return createStorage();
};

describe.each(['all', 'entries'] as const)('a full disk that refuses %s', (full) => {
  const calls: [string, (s: Storage) => Promise<unknown>, (s: Storage) => Promise<void>][] = [
    ['save', (s) => s.save(B), async (s) => expect(await s.load()).toEqual({ pairing: B })],
    ['keep', (s) => s.keep(A.pairingId, view(5)), async (s) => expect((await s.load())?.view).toEqual(shown(5))],
    ['spendTicket', (s) => s.spendTicket(A.pairingId), async (s) => expect((await s.load())?.pairing).not.toHaveProperty('channelTicket')],
    ['keepOpen', (s) => s.keepOpen(A.pairingId, open), async (s) => expect((await s.load())?.open).toEqual(open)],
    ['savePrefs', (s) => s.savePrefs({ lang: 'ja' }), async (s) => expect(await s.loadPrefs()).toEqual({ lang: 'ja', alertsOptIn: true })],
    ['forget', (s) => s.forget(), async (s) => expect(await s.load()).toBeNull()],
    ['noteKeys', async (s) => {
      await s.noteKeys(B.pairingId);
      change('make keys', () => phone.hardwareKeys.add(B.pairingId));
    }, async (s) => {
      expect(await s.load()).toEqual({ pairing: A });
      expect(phone.hardwareKeys.size).toBe(0);
    }]
  ];
  test.each(calls)('%s rejects, as often as it is tried, and is kept once there is room', async (_, call, kept) => {
    const s = createStorage();
    await s.save(A);
    await s.savePrefs({ lang: 'en', alertsOptIn: true });
    Object.assign(phone, { room: 0, full });
    await expect(call(s)).rejects.toThrow();
    await expect(call(s)).rejects.toThrow();
    phone.room = Infinity;
    await call(s);
    await kept(restarted());
  });

  test('at any moment of a new pairing leaves the new one whole if it was said to be saved, and else the old one', async () => {
    const seen = new Set<string>();
    for (let room = 0; ; room++) {
      newPhone();
      const s = createStorage();
      await s.save(A);
      phone.hardwareKeys.add(A.pairingId);
      Object.assign(phone, { room, full });
      const pair = async () => {
        await s.noteKeys(B.pairingId);
        change('make keys', () => phone.hardwareKeys.add(B.pairingId));
        await s.save(B);
        return true;
      };
      const saved = await pair().catch(() => pair()).catch(() => false);
      const enough = phone.room >= 0;
      const got: { pairing: SavedPairing } | null = await restarted().load();
      const id = got?.pairing.pairingId;
      expect(got).toEqual({ pairing: saved ? B : A });
      expect([...phone.hardwareKeys]).toEqual([id]);
      expect([...phone.entries.keys()].filter((k) => k.startsWith('os-pairing-'))).toEqual([`os-pairing-${id}`]);
      seen.add(`${id} ${saved}`);
      if (enough) break;
    }
    expect(seen).toContain(`${A.pairingId} false`);
    expect(seen).toContain(`${B.pairingId} true`);
  });
});

test.each((['all', 'entries'] as const).flatMap((full) => [undefined, B.pairingId].map((id) => [full, id] as const)))(
  'a key that appears after a forget is deleted at the next start, wherever the disk was full (%s, %s)', async (full, id) => {
    const seen = new Set<boolean>();
    for (let room = 0; ; room++) {
      newPhone();
      const s = createStorage();
      await s.noteKeys(B.pairingId);
      Object.assign(phone, { room, full });
      seen.add(await s.forget(id).catch(() => false));
      const enough = phone.room >= 0;
      phone.hardwareKeys.add(B.pairingId);
      expect(await restarted().load()).toBeNull();
      expect(phone.hardwareKeys.size).toBe(0);
      if (enough) break;
    }
    expect(seen.size).toBe(2);
  });

describe('a new pairing whose last write fails', () => {
  const COPY = 'file:documents/pairings';
  /** The disk is full from the write that makes B the current one. What `refused` names fails after that, if it can. */
  const failLast = (full: 'all' | 'entries', refused?: string) => {
    let failed = false;
    phone.full = full;
    phone.refuses = (what) => {
      // The second list is written first, so it says which write this is.
      const last = what === 'set os-pairings' && new TextDecoder().decode(phone.files.get(COPY)).includes(`"current":"${B.pairingId}"`);
      if (last && !failed) {
        phone.room = 0;
        failed = true;
        return false;
      }
      return failed && refused !== undefined && what.startsWith(refused);
    };
  };
  const before = async () => {
    const s = createStorage();
    await s.save(A);
    await s.keep(A.pairingId, view(5));
    await s.keepOpen(A.pairingId, open);
    await s.savePrefs({ alertsOptIn: true });
    phone.hardwareKeys.add(A.pairingId);
    await s.noteKeys(B.pairingId);
    phone.hardwareKeys.add(B.pairingId);
    return s;
  };
  const whole = { pairing: A, view: shown(5), open };
  /** The alerts agreed to for the old one are still on. */
  const alerting = async (s: Storage) => expect((await s.loadPrefs()).alertsOptIn).toBe(true);
  const calls: [string, (s: Storage) => Promise<unknown>][] = [
    ['load', (s) => s.load()],
    ['forget of the new one', async (s) => expect(await s.forget(B.pairingId)).toBe(false)],
    ['savePrefs', (s) => s.savePrefs({ lang: 'ja' })],
    ['noteKeys', (s) => s.noteKeys(pairing(3).pairingId)],
    ['keep of the new one', (s) => s.keep(B.pairingId, view(6))]
  ];
  const disks = ['all', 'entries'] as const;
  const again = () => Object.assign(phone, { refuses: null, room: Infinity });

  test.each(disks.flatMap((full) => calls.map(([name, call]) => [full, name, call] as const)))(
    'rejects and keeps the old one (the disk refuses %s, then %s)', async (full, _, call) => {
      const s = await before();
      failLast(full);
      await expect(s.save(B)).rejects.toThrow('ERR_DELETE');
      phone.hardwareKeys.delete(B.pairingId); // the attempt removes its own
      expect(await s.load()).toEqual(whole);
      again();
      await call(s);
      expect(await s.load()).toEqual(whole);
      expect(await restarted().load()).toEqual(whole);
      await alerting(createStorage());
      expect([...phone.hardwareKeys]).toEqual([A.pairingId]);
      expect(entry('os-pairing-')).toEqual([`os-pairing-${A.pairingId}`]);
    });

  test.each(disks)('keeps the old one when the app is closed with the disk still full (%s)', async (full) => {
    const s = await before();
    failLast(full);
    await expect(s.save(B)).rejects.toThrow('ERR_DELETE');
    await s.forget(B.pairingId);
    expect(await restarted().load()).toEqual(whole);
    await alerting(createStorage());
    expect([...phone.hardwareKeys]).toEqual([A.pairingId]);
  });

  test.each(['set os-pairings', `delete ${COPY}`].flatMap((refused) => calls.map(([name, call]) => [refused, name, call] as const)))(
    'keeps the old one when "%s" fails too, then %s', async (refused, _, call) => {
      const s = await before();
      failLast('entries', refused);
      await expect(s.save(B)).rejects.toThrow('ERR_DELETE');
      // Not put back yet: nothing is done on top of it.
      phone.room = Infinity;
      await expect(call(s)).rejects.toThrow('REFUSED');
      await expect(s.forget(B.pairingId)).rejects.toThrow('REFUSED');
      again();
      await call(s);
      expect(await s.load()).toEqual(whole);
      expect(await restarted().load()).toEqual(whole);
      await alerting(createStorage());
      expect([...phone.hardwareKeys]).toEqual([A.pairingId]);
    });

  test.each(disks)('never leaves a second list that ends the old one (the disk refuses %s)', async (full) => {
    const s = await before();
    failLast(full);
    await expect(s.save(B)).rejects.toThrow('ERR_DELETE');
    phone.undecryptable.add('os-pairings');
    again();
    const got = await restarted().load();
    // On a disk that refuses everything there is no second list: nothing is known, and nothing deleted.
    expect(got).toEqual(full === 'all' ? null : whole);
    expect(entry(A.pairingId)).toHaveLength(3);
    expect(phone.hardwareKeys.has(A.pairingId)).toBe(true);
  });

  test.each(disks)('dying at any moment of it, or of putting the old one back, keeps the old one (the disk refuses %s)', async (full) => {
    const steps = await dyingAnywhere(async () => { await before(); }, (s) => {
      // This start ended the attempt above.
      phone.hardwareKeys.add(B.pairingId);
      failLast(full);
      return s.save(B);
    }, async () => {
      phone.refuses = null;
      expect(await restarted().load()).toEqual(whole);
      await alerting(createStorage());
      expect(entry(B.pairingId)).toEqual([]);
      expect(phone.hardwareKeys.has(A.pairingId)).toBe(true);
    });
    expect(steps).toBeGreaterThan(10);
  });

  test('the same pairing can be saved afterwards', async () => {
    const s = await before();
    failLast('all');
    await expect(s.save(B)).rejects.toThrow('ERR_DELETE');
    again();
    await s.save(B);
    expect(await restarted().load()).toEqual({ pairing: B });
    expect([...phone.hardwareKeys]).toEqual([B.pairingId]);
  });
});

describe('a list of pairings that Android cannot decrypt', () => {
  const COPY = 'file:documents/pairings';
  const lose = () => phone.undecryptable.add('os-pairings');
  const whole = async () => {
    const s = createStorage();
    await s.save(A);
    await s.keep(A.pairingId, view(5));
    await s.keepOpen(A.pairingId, open);
    phone.hardwareKeys.add(A.pairingId);
    return s;
  };
  const nothingOf = (id: string) => {
    expect(entry(id)).toEqual([]);
    expect([...phone.files.keys()].filter((f) => f.includes(id))).toEqual([]);
    expect(phone.hardwareKeys.has(id)).toBe(false);
  };

  test('is no "no pairing", now or after a restart, and is made again', async () => {
    const s = await whole();
    lose();
    expect(await s.load()).toEqual({ pairing: A, view: shown(5), open });
    expect(phone.entries.has('os-pairings')).toBe(false);
    expect(await restarted().load()).toEqual({ pairing: A, view: shown(5), open });
    // The first place again, so the second can go.
    phone.files.delete(COPY);
    expect(await restarted().load()).toEqual({ pairing: A, view: shown(5), open });
    expect(phone.files.has(COPY)).toBe(true);
    expect([...phone.hardwareKeys]).toEqual([A.pairingId]);
  });

  test('keeps only IDs in the second place, and nothing when there are none', async () => {
    const s = await whole();
    expect(JSON.parse(new TextDecoder().decode(phone.files.get(COPY)))).toEqual({ current: A.pairingId, ids: [A.pairingId] });
    await s.forget();
    expect([...phone.files.keys()]).toEqual(['file:documents/installed']);
  });

  test.each([
    ['forget of one', async (s: Storage) => { expect(await s.forget(A.pairingId)).toBe(true); }],
    ['forget', async (s: Storage) => { expect(await s.forget()).toBe(true); }],
    ['a new pairing', async (s: Storage) => { await s.save(B); }]
  ])('%s still erases the old one', async (_, act) => {
    const s = await whole();
    lose();
    await act(s);
    nothingOf(A.pairingId);
  });

  test('a pairing lost with it, every entry, still has its keys erased by the next', async () => {
    await whole();
    for (const name of phone.entries.keys()) phone.undecryptable.add(name);
    const s = restarted();
    expect(await s.load()).toBeNull();
    await s.save(B);
    nothingOf(A.pairingId);
    expect(await restarted().load()).toEqual({ pairing: B });
  });

  test('with no second place either, nothing is deleted until it is named', async () => {
    await whole();
    lose();
    phone.files.delete(COPY);
    const s = restarted();
    expect(await s.load()).toBeNull();
    expect(entry(A.pairingId)).toHaveLength(3);
    expect([...phone.hardwareKeys]).toEqual([A.pairingId]);
    await s.save(B);
    expect(entry(A.pairingId)).toHaveLength(3);
    expect(await s.forget(A.pairingId)).toBe(false);
    nothingOf(A.pairingId);
    expect(await s.load()).toEqual({ pairing: B });
  });

  test('a second place that cannot be read is not "no pairing"', async () => {
    const s = await whole();
    phone.entries.delete('os-pairings');
    const file = phone.files.get(COPY)!;
    Object.defineProperty(file, 'slice', { value: () => { throw Object.assign(new Error(`no '${COPY}'`), { code: 'READ_FAILED' }); } });
    await expect(s.load()).rejects.toThrow('READ_FAILED');
  });

  test('after dying at any moment of a new pairing leaves one of them whole', async () => {
    const seen = new Set<string>();
    await dyingAnywhere(async () => { await whole(); }, async (s) => {
      await s.noteKeys(B.pairingId);
      change('make keys', () => phone.hardwareKeys.add(B.pairingId));
      await s.save(B);
    }, async () => {
      lose();
      const got = await restarted().load();
      const old = got?.pairing.pairingId === A.pairingId;
      expect(got).toEqual(old ? { pairing: A, view: shown(5), open } : { pairing: B });
      nothingOf((old ? B : A).pairingId);
      expect([...phone.hardwareKeys]).toEqual([(old ? A : B).pairingId]);
      seen.add(got!.pairing.pairingId);
    });
    expect(seen.size).toBe(2);
  });

  test.each([false, true])('dying in a forget, or in the start after it, never makes a later loss end a working pairing (start dies: %s)', async (startDies) => {
    await dyingAnywhere(async () => {
      const s = await whole();
      if (!startDies) return;
      // Died after the second place was written: it says that A is forgotten, and the list doesn't.
      phone.files.set(COPY, new TextEncoder().encode(JSON.stringify({ current: null, ids: [A.pairingId] })));
      void s;
    }, (s) => (startDies ? s.load() : s.forget()), async (s) => {
      const first = await s.load();
      if (startDies) expect(first).not.toBeNull();
      lose();
      expect(await restarted().load()).toEqual(first);
      if (!first) nothingOf(A.pairingId);
    });
  });

  test('dying while it is made again loses nothing', async () => {
    await dyingAnywhere(async () => {
      await whole();
      lose();
    }, (s) => s.load(), async (s) => expect(await s.load()).toEqual({ pairing: A, view: shown(5), open }));
  });

  test('on a full disk the pairing is still there', async () => {
    const s = await whole();
    phone.entries.delete('os-pairings');
    phone.disk.delete('os-pairings');
    phone.room = 0;
    expect(await s.load()).toEqual({ pairing: A, view: shown(5), open });
    expect(await createStorage().load()).toEqual({ pairing: A, view: shown(5), open });
    expect(await restarted().load()).toEqual({ pairing: A, view: shown(5), open });
  });

  test('a second place that cannot be written refuses a new pairing before anything changes, and no forgetting', async () => {
    const s = await whole();
    const before = JSON.stringify([[...phone.entries], [...phone.files.keys()]]);
    phone.refuses = `write ${COPY}`;
    await expect(s.save(B)).rejects.toThrow('REFUSED');
    await expect(s.noteKeys(B.pairingId)).rejects.toThrow('REFUSED');
    expect(JSON.stringify([[...phone.entries], [...phone.files.keys()]])).toBe(before);
    await s.forget();
    nothingOf(A.pairingId);
  });

  test('a wrong second place that cannot be put right on a full disk ends nothing', async () => {
    await whole();
    phone.files.set(COPY, new TextEncoder().encode(JSON.stringify({ current: null, ids: [A.pairingId] })));
    phone.room = 0;
    expect(await createStorage().load()).toEqual({ pairing: A, view: shown(5), open });
    lose();
    await restarted().load();
    expect(entry(A.pairingId)).toHaveLength(3);
    expect([...phone.hardwareKeys]).toEqual([A.pairingId]);
  });

  test('goes with everything else when the marker is gone', async () => {
    await whole();
    phone.files.delete('file:documents/installed');
    expect(await restarted().load()).toBeNull();
    nothingOf(A.pairingId);
    expect([...phone.files.keys()]).toEqual(['file:documents/installed']);
  });
});
