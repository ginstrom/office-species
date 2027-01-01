// The app around the office's pages: everything from the first start to being connected, in both languages.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Linking } from 'react-native';
import type { Link, Pairing, PairingFailure, PhoneView } from '../../src/shared/phoneClient/connection';
import { writeInvitation } from '../../src/shared/phone/relayProtocol';
import App from '../App';
import { speak, startI18n } from '../src/i18n';
import { CodeEntry } from '../src/dev/entry';
import { liveOf } from './fakes/live';
import { fixtures, viewOf } from './fakes/source';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockAsk = jest.fn();
let mockCamera: Record<string, never> | Record<string, (e?: unknown) => void> | null = null;
jest.mock('expo-camera', () => ({
  Camera: { requestCameraPermissionsAsync: () => mockAsk() },
  CameraView: (props: never) => { mockCamera = props; return null; }
}));

const offices = fixtures();
type Code = 'en' | 'ja';
const texts = (code: Code) => require(`../../src/locales/${code}/app.json`).phone;
const CANCEL: string = require('../../src/locales/en/app.json').phone.app.cancel;
const CODES: Code[] = ['en', 'ja'];
const KEY = Buffer.alloc(32, 7).toString('base64url');
const codeText = (tag: 'p' | 's' | 'd' = 's') => writeInvitation({
  tag, routeId: Buffer.alloc(16, 1).toString('base64url'), pairingTicket: TICKET, desktopPublicKey: KEY, pairingSecret: new Uint8Array(32).fill(3), lang: 'en'
});
const TICKET = Buffer.alloc(32, 5).toString('base64url');
const unpaired = (more: Partial<PhoneView> = {}) => viewOf(null, { device: null, link: 'idle', name: '', ...more });

beforeEach(() => { startI18n(); mockAsk.mockReset().mockResolvedValue({ granted: true }); mockCamera = null; });

/** What is on the page, for a person: no key of a text, no code, and never nothing. */
function page(): string {
  const all: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') all.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') walk((node as { children?: unknown }).children);
  };
  walk(screen.toJSON());
  const text = all.join(' ');
  expect(text.trim()).not.toBe('');
  expect(text).not.toMatch(/phone\.[a-z]|\{\{|undefined|\[object|not-ours|other-relay|invalid-qr|KEY_|Error/);
  return text;
}
async function open(view: PhoneView, code: Code = 'en', entry = false) {
  await speak(code);
  const office = liveOf(view);
  await render(<App office={office} tag="s" Entry={entry ? CodeEntry : undefined} />);
  return office;
}
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
async function scan(data: string, code: Code = 'en') {
  await press(texts(code).app.pairing.scan);
  await act(async () => { mockCamera!.onBarcodeScanned({ data } as never); });
}

describe.each(CODES)('in %s', (code) => {
  const t = texts(code);
  const p = t.app.pairing;

  test('the first screen says what the app is, where the code is and where to get the desktop app', async () => {
    await open(unpaired(), code);
    for (const text of [p.about, p.how, p.getApp.split('{{')[0]]) expect(page()).toContain(text);
    expect(mockAsk).not.toHaveBeenCalled();
  });

  test('before the storage is read, and when it cannot be, nobody is offered to pair', async () => {
    const office = await open(unpaired({ ready: false }), code);
    expect(page()).toContain(p.opening);
    expect(screen.queryByRole('button')).toBeNull();
    await act(() => office.change({ storage: 'unreadable' }));
    expect(page()).toContain(p.locked);
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a refused camera is explained, with a way to the settings', async () => {
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    mockAsk.mockResolvedValue({ granted: false });
    await open(unpaired(), code);
    await press(p.scan);
    expect(page()).toContain(p.cameraOff);
    await press(p.openSettings);
    expect(settings).toHaveBeenCalled();
    mockAsk.mockResolvedValue({ granted: true });
    await press(p.again);
    expect(mockCamera).not.toBeNull();
    await act(async () => { mockCamera!.onMountError(); });
    expect(page()).toContain(p.cameraBroken);
  });

  test.each([
    ['not-ours', 'https://example.com'], ['newer', codeText().replace('OS2', 'OS3')], ['older', codeText().replace('OS2', 'OS1')],
    ['other-relay', codeText('p')], ['broken', 'OS2|s|x']
  ])('a code that is %s has its own words', async (why, data) => {
    const office = await open(unpaired(), code);
    await scan(data, code);
    expect(page()).toContain(p.code[why]);
    expect(office.calls).toEqual([]);
    await press(t.app.pairing.close);
    expect(page()).toContain(p.about);
  });

  test.each<[string, Pairing, string]>([
    ['connect', { step: 'confirm-connect' }, p.connectBody],
    ['replace', { step: 'confirm-replace', currentName: 'Phone' }, offices[code].snapshot.office.name],
    ['connecting', { step: 'connecting' }, t.pair.connecting],
    ['check', { step: 'check', check: '123456' }, p.check]
  ])('the step %s has words and can be cancelled', async (step, pairing, words) => {
    const office = await open(step === 'replace' ? viewOf(offices[code].snapshot, { pairing }) : unpaired({ pairing }), code);
    expect(page()).toContain(words);
    await press(require(`../../src/locales/${code}/app.json`).phone.app.cancel);
    expect(office.calls).toEqual(['cancel']);
  });

  test.each<PairingFailure>(['code', 'invalid-qr', 'auth', 'full', 'declined', 'lost', 'storage', 'relay'])('a pairing that ended with %s says why', async (why) => {
    const office = await open(unpaired({ pairing: { step: 'failed', why } }), code);
    expect(page()).toContain(p.failed[why]);
    expect(page()).not.toContain(p.failedOld);
    await press(p.close);
    expect(office.calls).toEqual(['cancel']);
  });

  test.each([['app', t.app.oldApp], ['computer', t.link.outdated]] as const)('a pairing that failed because the %s is too old says that, and nothing about the code', async (update, words) => {
    await open(unpaired({ pairing: { step: 'failed', why: 'code', update } }), code);
    expect(page()).toContain(words);
    expect(page()).not.toContain(p.failed.code);
  });

  test.each<Link>(['idle', 'connecting', 'connected', 'offline', 'desktop-unavailable', 'relay-unavailable', 'quota-exceeded', 'refused', 'closed', 'replaced'])('a paired phone whose link is %s has words, with and without an office to show', async (link) => {
    const closed = link === 'closed' ? { why: 'sleep' as const, at: 0 } : null;
    const office = await open(viewOf(offices[code].snapshot, { link, closed }), code);
    const words = link === 'closed' ? t.link.sleep.split('{{time}}').pop() : link === 'offline' ? t.link.lastContact.split('{{')[0] : t.link[link === 'idle' ? 'connecting' : link];
    expect(page()).toContain(words);
    await act(() => office.change({ snapshot: null, lang: code }));
    page();
  });

  test.each(['app', 'computer'] as const)('an old %s is said', async (update) => {
    await open(viewOf(offices[code].snapshot, { link: 'desktop-unavailable', update }), code);
    expect(page()).toContain(update === 'app' ? t.app.oldApp : t.link.outdated);
  });

  test('a removed phone says so, and can be paired again; what was not deleted is said and tried again', async () => {
    const office = await open(unpaired({ link: 'removed' }), code);
    expect(page()).toContain(p.removed);
    expect(page()).not.toContain(p.leftovers);
    await act(() => office.change({ storage: 'kept' }));
    expect(page()).toContain(p.leftovers);
    await press(p.deleteAgain);
    expect(office.calls).toEqual(['forget']);
    await press(p.scan);
    expect(mockCamera).not.toBeNull();
  });
});

test('the camera is asked for at the press, takes QR codes only, and only the first is used', async () => {
  const office = await open(unpaired());
  await press(texts('en').app.pairing.scan);
  expect(mockAsk).toHaveBeenCalledTimes(1);
  expect(mockCamera).toMatchObject({ barcodeScannerSettings: { barcodeTypes: ['qr'] } });
  const read = mockCamera!.onBarcodeScanned;
  mockCamera = null;
  await act(async () => { read({ data: codeText() } as never); read({ data: 'another' } as never); });
  expect(office.calls).toEqual(['stage']);
  expect(office.staged[0]).toMatchObject({ desktopPublicKeyB64u: KEY });
  // The camera isn't drawn again.
  expect(mockCamera).toBeNull();
  expect(page()).toContain(texts('en').app.pairing.about);
});

test('nothing is sent before the person agrees', async () => {
  const office = await open(unpaired({ pairing: { step: 'confirm-connect' } }));
  expect(office.calls).toEqual([]);
  await press('Connect');
  expect(office.calls).toEqual(['connect']);
});

test('the digits are in two groups, are read one at a time, and the phone has no yes', async () => {
  await open(unpaired({ pairing: { step: 'check', check: '012345' } }));
  expect(screen.getByText('012')).toBeTruthy();
  expect(screen.getByText('345')).toBeTruthy();
  expect(screen.getByLabelText('The numbers are 0, 1, 2, 3, 4, 5')).toBeTruthy();
  expect(screen.getAllByRole('button')).toHaveLength(1);
});

test('with the largest text, nothing holds it back, and every page can be scrolled', async () => {
  const office = await open(unpaired());
  const steps: Partial<PhoneView>[] = [{}, { pairing: { step: 'confirm-connect' } }, { pairing: { step: 'check', check: '123456' } },
    { pairing: { step: 'failed', why: 'code' } }, { pairing: null, link: 'removed', storage: 'kept' }, { ready: false, storage: 'unreadable' }];
  for (const step of steps) {
    await act(() => office.change(step));
    expect(screen.getByTestId('sheet')).toBeTruthy();
    const tree = JSON.stringify(screen.toJSON());
    expect(tree).toContain('RCTScrollView');
    expect(tree).not.toMatch(/"(numberOfLines|maxFontSizeMultiplier|height)":\d|"allowFontScaling":false/);
  }
});

test('the camera keeps room to aim with the largest text, and what is around it scrolls', async () => {
  await open(unpaired());
  await press(texts('en').app.pairing.scan);
  expect(screen.getByTestId('scanner')).toBeTruthy();
  expect(JSON.stringify(screen.toJSON())).toContain('RCTScrollView');
  expect((mockCamera as unknown as { style: object }).style).toMatchObject({ flex: 1, minHeight: 280 });
});

test('a phone paired without a fingerprint or face is told what that means, once', async () => {
  const office = await open(unpaired({ pairing: { step: 'check', check: '123456' } }));
  await act(() => office.change({ ...viewOf(offices.en.snapshot), mode: 'limited', pairing: null }));
  expect(page()).toContain(texts('en').app.mode.limited);
  await press(texts('en').app.pairing.goOn);
  expect(page()).toContain('● Connected');
});

test.each(['full', 'view-only'] as const)('a phone with the mode %s goes straight to the office, and so does one that was limited before', async (mode) => {
  const office = await open(unpaired({ pairing: { step: 'check', check: '123456' } }));
  await act(() => office.change({ ...viewOf(offices.en.snapshot), mode, pairing: null }));
  expect(page()).toContain('● Connected');
  await act(() => office.change({ mode: 'limited', pairing: { step: 'connecting' } }));
  await press(CANCEL);
  await act(() => office.change({ pairing: null }));
  expect(page()).toContain('● Connected');
});

test('a connected phone can scan another code from the settings, and keeps its office when that fails', async () => {
  const office = await open(viewOf(offices.en.snapshot));
  await press('Settings');
  await press(texts('en').app.pairing.another);
  await act(async () => { mockCamera!.onBarcodeScanned({ data: codeText() } as never); });
  expect(office.calls).toEqual(['stage']);
  await act(() => office.change({ pairing: { step: 'failed', why: 'full' } }));
  expect(page()).toContain(texts('en').app.pairing.failedOld);
});

test('a refused phone can scan again, and one that is open elsewhere can be opened here', async () => {
  const office = await open(viewOf(offices.en.snapshot, { link: 'refused' }));
  await press(texts('en').app.pairing.scan);
  expect(mockCamera).not.toBeNull();
  await press(CANCEL);
  await act(() => office.change({ link: 'replaced' }));
  await press('Open here');
  expect(office.calls).toEqual(['front true']);
});

test('the text of a code can be typed in only where the build has the entry for it', async () => {
  const office = await open(unpaired(), 'en', true);
  await fireEvent.changeText(screen.getByTestId('code-text'), ` ${codeText()}\n`);
  await press('Use this text');
  expect(office.calls).toEqual(['stage']);
  await screen.unmount();
  await open(unpaired());
  expect(screen.queryByTestId('code-text')).toBeNull();
  await press(texts('en').app.pairing.scan);
  expect(screen.queryByTestId('code-text')).toBeNull();
});

test('in a build with the entry, a paired phone can replace its computer without a camera', async () => {
  const office = await open(viewOf(offices.en.snapshot), 'en', true);
  const give = async (text: string) => {
    await fireEvent.changeText(screen.getByTestId('code-text'), text);
    await press('Use this text');
  };
  // The office opens on its first page each time.
  const again = async () => { await press('Settings'); await press(texts('en').app.pairing.another); };
  await again();
  await give('not a code');
  expect(page()).toContain(texts('en').app.pairing.code['not-ours']);
  await give(codeText());
  expect(office.calls).toEqual(['stage']);

  // No camera at all, and a camera that isn't allowed.
  await again();
  await act(async () => { mockCamera!.onMountError(); });
  await give(codeText());
  mockAsk.mockResolvedValue({ granted: false });
  await again();
  await give(codeText());
  expect(office.calls).toEqual(['stage', 'stage', 'stage']);
});

describe('what the second review found', () => {
  const t = () => texts('en').app;

  test('what the paired computer says later doesn\'t change why a pairing failed', async () => {
    const office = await open(viewOf(offices.en.snapshot, { pairing: { step: 'failed', why: 'code', update: 'app' } }));
    await act(() => office.change({ update: null }));
    expect(page()).toContain(t().oldApp);
    await act(() => office.change({ pairing: { step: 'failed', why: 'declined' }, update: 'computer' }));
    expect(page()).toContain(t().pairing.failed.declined);
  });

  test('a limited phone that was removed and comes back whole isn\'t told that it is limited', async () => {
    const office = await open(unpaired({ pairing: { step: 'connecting' } }));
    await act(() => office.change({ ...viewOf(offices.en.snapshot), mode: 'limited', pairing: null }));
    expect(page()).toContain(t().mode.limited);
    await act(() => office.change({ ...unpaired(), link: 'removed' }));
    await act(() => office.change({ pairing: { step: 'connecting' } }));
    await act(() => office.change({ ...viewOf(offices.en.snapshot), mode: 'full', pairing: null }));
    expect(page()).not.toContain(t().mode.limited);
  });

  test('the scanner is announced', async () => {
    const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await open(unpaired());
    await press(t().pairing.scan);
    expect(said).toHaveBeenLastCalledWith(t().pairing.cameraAsk);
    said.mockRestore();
  });

  test('without an office the app speaks the phone\'s language again', async () => {
    const office = await open(viewOf(offices.ja.snapshot), 'ja');
    await act(() => office.change(unpaired()));
    expect(page()).toContain(t().pairing.about);
  });
});

test('on Android the clock can be read on every page around the office', async () => {
  const { Platform, StatusBar } = jest.requireActual('react-native');
  const was = Platform.OS;
  Platform.OS = 'android';
  const set = jest.spyOn(StatusBar, 'setBarStyle');
  const pushed = jest.spyOn(StatusBar, 'pushStackEntry');
  try {
    await open(unpaired());
    const styles = [...set.mock.calls.map(([style]) => style), ...pushed.mock.calls.map(([props]) => (props as { barStyle?: string }).barStyle)];
    expect(styles).toContain('dark-content');
  } finally {
    Platform.OS = was;
    set.mockRestore();
    pushed.mockRestore();
  }
});
