/** All of `storage.test.ts` on Android, and what only Android's secure store does. */
import { Platform } from 'react-native';
import type { SavedPairing } from '../src/contract';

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

  test('at any moment of a new pairing leaves one of them whole, and the new one if it was said to be saved', async () => {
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
      expect(got).toEqual({ pairing: saved || id === B.pairingId ? B : A });
      expect([...phone.hardwareKeys]).toEqual([id]);
      expect([...phone.entries.keys()].filter((k) => k.startsWith('os-pairing-'))).toEqual([`os-pairing-${id}`]);
      seen.add(`${id} ${saved}`);
      if (enough) break;
    }
    expect(seen).toContain(`${A.pairingId} false`);
    expect(seen).toContain(`${B.pairingId} true`);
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
    Object.defineProperty(file, 'slice', { value: () => { throw new Error('read failed'); } });
    await expect(s.load()).rejects.toThrow('read failed');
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
    await expect(s.save(B)).rejects.toThrow('refused');
    await expect(s.noteKeys(B.pairingId)).rejects.toThrow('refused');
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
