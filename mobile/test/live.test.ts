// The one connection: what it is made of, and what it does when the app goes behind and comes back.
import type { Link, PhoneView } from '../../src/shared/phoneClient/connection';
import { fixtures, viewOf } from './fakes/source';
import { liveOf } from './fakes/live';
import { followApp, steady } from '../src/follow';
import { openOffice } from '../src/live';

const mockDeps: { socket: (url: string, protocols: string[]) => unknown; fetch: typeof fetch; relayOrigin: string; kind: string }[] = [];
jest.mock('../../src/shared/phoneClient/connection', () => ({ PhoneConnection: class { constructor(deps: never) { mockDeps.push(deps); } } }));
jest.mock('../src/storage', () => ({ createStorage: () => 'the storage' }));
jest.mock('../src/hardwareKeys', () => ({ createHardwareKeys: (storage: string) => `keys over ${storage}` }));
const mockFetch = jest.fn();
jest.mock('react-native/Libraries/Network/fetch', () => ({ fetch: (...args: unknown[]) => mockFetch(...args) }));

const office = fixtures().en.snapshot;
const settle = () => new Promise<void>((done) => queueMicrotask(done));
/** AppState, moved by hand. */
function phone(currentState = 'active') {
  let cb: (state: string) => void = () => undefined;
  return { currentState, addEventListener: (_: string, listener: never) => { cb = listener; return { remove: () => undefined }; }, go: (state: string) => cb(state) };
}

test('it has the real storage and keys, the relay of this app, and asks for tickets without cookies', () => {
  openOffice({ tag: 's', relayOrigin: 'https://relay.example' });
  const [deps] = mockDeps;
  expect(deps).toMatchObject({ storage: 'the storage', keys: 'keys over the storage', relayOrigin: 'https://relay.example', kind: 'ios' });
  void deps.fetch('https://relay.example/v1/tickets', { method: 'POST', credentials: 'include' });
  expect(mockFetch).toHaveBeenCalledWith('https://relay.example/v1/tickets', { method: 'POST', credentials: 'omit' });
  const made = jest.fn();
  const own = globalThis.WebSocket;
  globalThis.WebSocket = class { constructor(...args: unknown[]) { made(...args); } } as never;
  try { deps.socket('wss://relay.example/x', ['a', 'b']); } finally { globalThis.WebSocket = own; }
  expect(made).toHaveBeenCalledWith('wss://relay.example/x', ['a', 'b']);
});

test('behind other apps the socket is closed, and coming back connects again', () => {
  const live = liveOf(viewOf(office));
  const app = phone();
  followApp(live, app as never);
  // A system dialog or the control centre isn't leaving.
  app.go('inactive');
  expect(live.calls).toEqual([]);
  app.go('background');
  expect(live.calls).toEqual(['front false', 'offline']);
  app.go('active');
  expect(live.calls).toEqual(['front false', 'offline', 'front true']);
});

test('a connection that comes up behind is closed too, and one in front is left alone', async () => {
  const live = liveOf(viewOf(office, { link: 'offline' }));
  const app = phone();
  followApp(live, app as never);
  live.change({ link: 'connecting' });
  await settle();
  expect(live.calls).toEqual([]);
  app.go('background');
  live.calls.length = 0;
  live.change({ link: 'connecting' });
  await settle();
  expect(live.calls).toEqual(['offline']);
});

describe('a connection that drops', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const start = (more: Partial<PhoneView> = {}) => {
    const live = liveOf(viewOf(office, more));
    const shown = steady(live);
    const links: Link[] = [];
    shown.subscribe(() => { const { link } = shown.view(); if (links.at(-1) !== link) links.push(link); });
    return { live, shown, links };
  };

  test('is said only after three seconds', () => {
    const { live, shown, links } = start();
    live.change({ link: 'relay-unavailable' });
    jest.advanceTimersByTime(1500);
    live.change({ link: 'connecting' });
    jest.advanceTimersByTime(1499);
    expect(shown.view().link).toBe('connected');
    jest.advanceTimersByTime(2);
    expect(shown.view().link).toBe('connecting');
    expect(links).toEqual(['connected', 'connecting']);
  });

  test('and is back in time is never said', () => {
    const { live, links } = start();
    live.change({ link: 'connecting' });
    jest.advanceTimersByTime(2000);
    live.change({ link: 'connected' });
    jest.advanceTimersByTime(10_000);
    expect(links).toEqual(['connected']);
  });

  test.each(['refused', 'replaced', 'closed', 'removed'] as const)('with %s is said at once', (link) => {
    const { live, shown } = start();
    live.change({ link });
    expect(shown.view().link).toBe(link);
  });

  test('is said at once when an end is too old, another computer is meant, or it never was connected', () => {
    const old = start();
    old.live.change({ link: 'desktop-unavailable', update: 'app' });
    expect(old.shown.view().link).toBe('desktop-unavailable');
    const other = start();
    other.live.change({ link: 'connecting', snapshot: null });
    expect(other.shown.view().link).toBe('connecting');
    expect(start({ link: 'offline' }).shown.view().link).toBe('offline');
  });

  test('a paired phone that has not begun to connect says "connecting"', () => {
    expect(start({ link: 'idle' }).shown.view().link).toBe('connecting');
    expect(start({ link: 'idle', device: null }).shown.view().link).toBe('idle');
  });

  test('the view is the same object until something changes', () => {
    const { live, shown } = start();
    live.change({ link: 'connecting' });
    expect(shown.view()).toBe(shown.view());
  });
});
