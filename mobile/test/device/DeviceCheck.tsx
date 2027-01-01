import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import { BiometricStrength, InputEncoding, isSensorAvailable, signWithOptions } from '@sbaiahmed1/react-native-biometrics';
import { requireNativeModule } from 'expo';
import { getRandomBytes } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { keysText, modeOf, statement } from '../../../src/shared/phone/phoneKeys';
import { encodeBase64Url } from '../../../src/shared/phone/relayProtocol';
import type { SavedView } from '../../../src/shared/phoneClient/storage';
import { createHardwareKeys } from '../../src/hardwareKeys';
import { createStorage } from '../../src/storage';

/**
 * The screen for native-12's simulator and emulator runs: the real storage and keys behind plain buttons. The app
 * never imports it. How to run it is in docs/implementation-plans/native-phone/12-app-foundation.md.
 *
 * It can also be worked without a finger: it does what the file `n12-do` in the cache folder says (names of buttons,
 * and `use:<id>` to ask about the keys of an earlier pairing) and deletes the file. What it logs is also added to
 * `n12-log` beside it, since a release build on iOS has no console.
 */
// Before src/i18n.ts is loaded, which adds PluralRules where there is none.
const ownRules = typeof (Intl as { PluralRules?: unknown }).PluralRules;
const storage = createStorage();
const keys = createHardwareKeys(storage);
const level = requireNativeModule<{ read(alias: string): unknown }>('KeyLevel');
const hash = new Uint8Array(64).fill(7);
let id = '';

export default function App() {
  const [lines, setLines] = useState<string[]>([]);
  const say = (what: string, v: unknown) => {
    const line = `${what} ${JSON.stringify(v)}`;
    console.log(`N12 ${line}`);
    try {
      const log = new File(Paths.cache, 'n12-log');
      log.write(`${log.exists ? log.textSync() : ''}N12 ${line}\n`);
    } catch { /* A full disk: it is on the screen. */ }
    setLines((l) => [...l, line]);
  };
  const run = (what: string, f: () => Promise<unknown>) => () => f().then((v) => say(what, v ?? 'ok'), (e: Error) => say(`${what} REJECTED`, e.message));
  const signed = async (text: string) => ({ text, sig: encodeBase64Url(await keys.signIdentity(id, statement('pair', hash, text))) });
  const read = () => ({ identity: level.read(`os-identity-${id}`), authorize: level.read(`os-authorize-${id}`) });
  const load = run('load', async () => { const at = await storage.load(); id = at?.pairing.pairingId ?? id; return { id: at?.pairing.pairingId ?? null, view: at?.view?.at ?? null, ...read() }; });
  const buttons: Record<string, () => Promise<void>> = {
    load,
    create: run('create', async () => {
      id = encodeBase64Url(getRandomBytes(16));
      const set = await keys.create(id);
      return { id, mode: modeOf(set), ...set, ...(await signed(keysText(set))) };
    }),
    again: run('again', () => keys.create(id)),
    save: run('save', () => storage.save({
      schemaVersion: 3, pairingId: id, routeId: 'r', relayOrigin: 'https://relay.invalid', protocolVersion: 5, desktopPublicKey: 'd', deviceId: 'd',
      channelId: 'c', devicePublicKey: 'p', deviceSecretKey: 's', renewalToken: 't', pairedAt: 1, name: 'stand-in', mode: 'limited'
    })),
    view: run('view', () => storage.keep(id, {
      at: 5, lang: 'ja', can: [], snapshot: { office: { name: 'Fixture', lang: 'ja' }, people: 1, needs: [], questions: [], jobs: [], agents: [], controls: [], approvals: [], features: {} }
    } as unknown as SavedView)),
    prefs: run('prefs', () => storage.savePrefs({ lang: 'ja' })),
    note: run('note', () => storage.noteKeys(encodeBase64Url(getRandomBytes(16)))),
    sign: run('sign', () => signed('hello')),
    prompt: run('prompt', () => signWithOptions({
      keyAlias: `os-authorize-${id}`, data: 'aGVsbG8=', inputEncoding: InputEncoding.Base64, promptTitle: 'Sign', biometricStrength: BiometricStrength.Strong, disableDeviceFallback: true
    })),
    sensor: run('sensor', () => isSensorAvailable({ biometricStrength: BiometricStrength.Strong })),
    remove: run('remove', async () => { await keys.remove(id); return read(); }),
    forget: run('forget', async () => ({ forgot: await storage.forget(), ...read() })),
    intl: run('intl', async () => ({
      ownRules,
      rules: ['ja', 'en', 'ru'].map((lang) => [0, 1, 2, 5].map((n) => new Intl.PluralRules(lang).select(n)).join()),
      date: new Intl.DateTimeFormat('ja', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Tokyo' }).format(0),
      parts: new Intl.DateTimeFormat('ja', { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'Asia/Tokyo' }).format(0)
    }))
  };
  useEffect(() => {
    void load();
    const told = new File(Paths.cache, 'n12-do');
    const timer = setInterval(() => {
      if (!told.exists) return;
      const names = told.textSync().split(/\s+/).filter(Boolean);
      told.delete();
      void (async () => {
        for (const name of names) {
          if (name.startsWith('use:')) { id = name.slice(4); say('use', read()); }
          else if (buttons[name]) await buttons[name]();
          else say('unknown', name);
        }
      })();
    }, 300);
    return () => clearInterval(timer);
  }, []);
  return (
    <ScrollView contentContainerStyle={{ padding: 60 }}>
      {Object.entries(buttons).map(([name, press]) => <Pressable key={name} accessibilityLabel={name} onPress={() => void press()} style={{ padding: 8 }}><Text>{name}</Text></Pressable>)}
      {lines.map((line, i) => <Text key={i} selectable>{line}</Text>)}
    </ScrollView>
  );
}
