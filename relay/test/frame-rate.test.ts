import { SELF } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { EXPECTED, sendAll, type Socket } from './frame-rate';

afterEach(() => { vi.useRealTimers(); });

it('the Worker takes 240 frames a second from the desktop and 30 from a phone, and closes at one more', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2027, 0, 5, 12) });
  const at = (path: string) => `https://relay.example.test${path}`;
  const sent = await sendAll({
    post: async (path, headers, body) => (await SELF.fetch(at(path), { method: 'POST', headers, body })).json(),
    open: async (path, headers) => {
      const { webSocket } = await SELF.fetch(at(path), { headers: { Upgrade: 'websocket', ...headers } });
      webSocket!.accept();
      return webSocket as unknown as Socket;
    }
  });
  expect(sent).toEqual(EXPECTED);
});
