/** All of `storage.test.ts` on Android, and what only Android's secure store does. */
import { Platform } from 'react-native';
import type { SavedPairing } from '../src/contract';

Platform.OS = 'android';
// Brings the replaced Expo modules, and `beforeEach(newPhone)`. Importing storage first would give it the real ones.
const { change, createStorage, newPhone, open, pairing, phone, restart, shown, view } = jest.requireActual<typeof import('./storage.test')>('./storage.test');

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
