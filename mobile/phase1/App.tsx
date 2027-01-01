import {
  BiometricStrength, createKeysWithOptions, InputEncoding, isKeyValid, isSensorAvailable, sign, signWithOptions
} from '@sbaiahmed1/react-native-biometrics';
import { requireNativeModule } from 'expo';
import { getDevicePushTokenAsync, requestPermissionsAsync, setNotificationHandler } from 'expo-notifications';
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  createPairingHandshake, createSessionHandshake, generateStaticKeyPair, type NoiseKeyPair, type NoiseSession
} from '../../src/shared/phone/noise';
import { ownVersions, writeOpening } from '../../src/shared/phone/channel';
import { RELAY_PROTOCOL_VERSION } from '../../src/shared/phone/relayProtocol';
import { statement } from './statement.cjs';

/** Phase 1 only: it answers whether the design's assumptions hold on a real phone. The app itself comes later. */
// A real iPhone needs the computer's address, set when the app is built.
const DESK = process.env.EXPO_PUBLIC_DESK ?? 'ws://localhost:8799';
const IDENTITY = 'office-species-identity';
const AUTHORIZE = 'office-species-authorize';
const ACTION = 'Bash\n/Users/me/project\ngit push';
const BIG = 200_000;
/** The same as in desk.cjs. This stand-in has only one version, so neither end sends it. */
const OPENING = writeOpening(ownVersions(RELAY_PROTOCOL_VERSION));

// Show it while the app is open too.
setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false })
});

const KeyLevel = requireNativeModule<{ read(alias: string): Record<string, unknown> | null }>('KeyLevel');

const bytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function base64(b: Uint8Array): string {
  let text = '';
  for (const byte of b) text += String.fromCharCode(byte);
  return btoa(text);
}
const now = (): number => performance.now();
const round = (ms: number): number => Math.round(ms * 10) / 10;

/** Pairs and reconnects with itself, so both numbers include both ends. */
function timeNoise(): Record<string, number> {
  const once = (): { pair: number; session: number; seal: number } => {
    const phone = generateStaticKeyPair();
    const desktop = generateStaticKeyPair();
    const both = { opening: OPENING, routeId: 'time', channelId: 'c', pairingSecret: new Uint8Array(32).fill(7) };
    const run = (kind: 'pair' | 'session'): [number, NoiseSession, NoiseSession] => {
      const start = now();
      const make = (role: 'phone' | 'desktop', own: NoiseKeyPair, other: NoiseKeyPair) => (kind === 'pair'
        ? createPairingHandshake({ ...both, role, localStatic: own, remoteStaticPublicKey: other.publicKey })
        : createSessionHandshake({ ...both, role, localStatic: own, remoteStaticPublicKey: other.publicKey }));
      const [a, b] = [make('phone', phone, desktop), make('desktop', desktop, phone)];
      b.readMessage(a.writeMessage());
      a.readMessage(b.writeMessage());
      return [now() - start, a.split(), b.split()];
    };
    const [pair] = run('pair');
    const [session, a, b] = run('session');
    const start = now();
    b.decrypt(a.encrypt(new Uint8Array(BIG)));
    return { pair, session, seal: now() - start };
  };
  const first = once();
  const rest = Array.from({ length: 15 }, once);
  const median = (key: 'pair' | 'session' | 'seal'): number => rest.map((r) => r[key]).sort((x, y) => x - y)[7];
  return {
    firstPairMs: round(first.pair), pairMs: round(median('pair')), sessionMs: round(median('session')), sealAndOpen200kMs: round(median('seal'))
  };
}

async function makeKeys(prompt: boolean): Promise<{ identity: string; authorize?: string }> {
  const identity = await createKeysWithOptions({ keyAlias: IDENTITY, keyType: 'ec256', requireAuthentication: false });
  if (!prompt) return { identity: identity.publicKey };
  const authorize = await createKeysWithOptions({
    keyAlias: AUTHORIZE, keyType: 'ec256', biometricStrength: BiometricStrength.Strong, allowDeviceCredentials: false
  });
  return { identity: identity.publicKey, authorize: authorize.publicKey };
}

export default function App() {
  const [lines, setLines] = useState<string[]>([]);
  const [challenge, setChallenge] = useState<string | null>(null);
  const link = useRef<{ send(m: object): void; session: NoiseSession } | null>(null);
  const log = (line: string): void => setLines((all) => [...all, line]);

  useEffect(() => {
    let socket: WebSocket | undefined;
    const go = async (): Promise<void> => {
      const timing = timeNoise();
      log(`Noise: ${JSON.stringify(timing)}`);
      const sensor = await isSensorAvailable({ biometricStrength: BiometricStrength.Strong });
      const keys = await makeKeys(sensor.available);
      const levels = { identity: KeyLevel.read(IDENTITY), authorize: sensor.available ? KeyLevel.read(AUTHORIZE) : null };
      log(`Keys: ${JSON.stringify(levels, null, 1)}`);

      const own = generateStaticKeyPair();
      const ws = new WebSocket(DESK);
      socket = ws;
      ws.binaryType = 'arraybuffer';
      let desktopKey: Uint8Array;
      let routeId = '';
      let handshake: ReturnType<typeof createPairingHandshake> | null = null;
      let session: NoiseSession | null = null;
      let stage: 'pairing' | 'paired' = 'pairing';
      let bigFrom = 0;
      const send = (m: object): void => ws.send(session!.encrypt(new TextEncoder().encode(JSON.stringify(m))) as Uint8Array<ArrayBuffer>);
      ws.onerror = () => log('No connection to the desk');
      ws.onclose = (e) => log(`Closed ${e.code}`);
      const receive = async ({ data }: MessageEvent): Promise<void> => {
        if (typeof data === 'string') {
          const invite = JSON.parse(data) as { desktopKey: string; secret: string; routeId: string };
          desktopKey = bytes(invite.desktopKey);
          routeId = invite.routeId;
          handshake = createPairingHandshake({
            role: 'phone', opening: OPENING, routeId, localStatic: own, remoteStaticPublicKey: desktopKey, pairingSecret: bytes(invite.secret)
          });
          return ws.send(handshake.writeMessage() as Uint8Array<ArrayBuffer>);
        }
        const message = new Uint8Array(data as ArrayBuffer);
        if (handshake) {
          handshake.readMessage(message);
          session = handshake.split();
          handshake = null;
          log(`${stage === 'pairing' ? 'Paired' : 'Reconnected'}, code ${session.verificationCode()}`);
          if (stage === 'pairing') {
            stage = 'paired';
            send({ t: 'reconnect' });
            handshake = createSessionHandshake({
              role: 'phone', opening: OPENING, routeId, channelId: 'one', localStatic: own, remoteStaticPublicKey: desktopKey
            });
            return ws.send(handshake.writeMessage() as Uint8Array<ArrayBuffer>);
          }
          link.current = { send, session };
          send({ t: 'report', report: { os: Platform.OS, version: Platform.Version, dev: __DEV__, timing, sensor, levels } });
          // signWithOptions would ask for the passcode in the iPhone simulator, even for a key without a prompt.
          const signed = await sign({
            keyAlias: IDENTITY, data: base64(statement('identity', session.handshakeHash, '')), inputEncoding: InputEncoding.Base64
          });
          log(`Identity signature: ${signed.success ? 'made without a prompt' : JSON.stringify(signed)}`);
          return send({ t: 'keys', keys, signature: signed.signature });
        }
        const m = JSON.parse(new TextDecoder().decode(session!.decrypt(message))) as { t: string; good?: boolean; challenge?: string; size?: number };
        if (m.t === 'checked') {
          log(`The desk ${m.good ? 'accepts' : 'REFUSES'} the signature`);
          setChallenge(keys.authorize ? m.challenge! : null);
          if (!bigFrom) {
            bigFrom = now();
            send({ t: 'big', text: 'x'.repeat(BIG) });
          }
        } else if (m.t === 'big') {
          log(`200 KB there and back: ${round(now() - bigFrom)} ms`);
          const { granted } = await requestPermissionsAsync();
          if (!granted) return log('Notifications not allowed');
          // Apple's or Google's own token. Expo's push service isn't used.
          const push = await getDevicePushTokenAsync();
          send({ t: 'push', os: push.type, token: push.data });
          log('Ready for a notification');
        }
      };
      ws.onmessage = (event) => { receive(event).catch((e: unknown) => log(`FAILED: ${String(e)}`)); };
    };
    go().catch((e: unknown) => log(`FAILED: ${String(e)}`));
    return () => socket?.close();
  }, []);

  const authorize = async (): Promise<void> => {
    const { session, send } = link.current!;
    log(`Approval key usable: ${await isKeyValid(AUTHORIZE)}`);
    const start = now();
    const signed = await signWithOptions({
      keyAlias: AUTHORIZE, data: base64(statement('authorize', session.handshakeHash, `${challenge}\n${ACTION}`)), inputEncoding: InputEncoding.Base64,
      promptTitle: 'Allow this command?', cancelButtonText: 'Cancel', disableDeviceFallback: true
    });
    if (!signed.success) return log(`Not signed: ${JSON.stringify(signed)}`);
    send({ t: 'authorize', action: ACTION, signature: signed.signature, ms: round(now() - start) });
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>Office Species: phase 1 test</Text>
      <View style={styles.command}><Text style={styles.code}>{ACTION}</Text></View>
      <Pressable style={[styles.button, !challenge && styles.off]} disabled={!challenge} onPress={() => { authorize().catch((e: { code?: string; message?: string }) => log(`Not signed: ${e.code} ${e.message}`)); }}>
        <Text style={styles.buttonText}>Sign with biometrics</Text>
      </Pressable>
      {lines.map((line, i) => <Text key={i} style={styles.line}>{line}</Text>)}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, paddingTop: 70, gap: 12, backgroundColor: '#fff', minHeight: '100%' },
  title: { fontSize: 20, fontWeight: '600', color: '#222' },
  command: { padding: 12, borderWidth: 2, borderColor: '#a33', borderRadius: 8 },
  code: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), color: '#222' },
  button: { padding: 16, borderRadius: 8, backgroundColor: '#a33' },
  off: { opacity: 0.4 },
  buttonText: { color: '#fff', textAlign: 'center', fontWeight: '600' },
  line: { fontSize: 12, color: '#333' }
});
