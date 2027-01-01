import { env, SELF } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { EXPECTED, askAll } from './way-in';

it('the Worker lets a phone in on its ticket alone, whatever Origin or Cookie it carries, and logs neither', async () => {
  const log = vi.spyOn(console, 'log');
  const { answers, cors, secrets } = await askAll(async (path, init) => {
    const res = await SELF.fetch(`https://relay.example.test${path}`, init);
    if (res.webSocket) {
      res.webSocket.accept();
      res.webSocket.close(1000);
    }
    return { status: res.status, body: res.webSocket ? '' : await res.text(), headers: res.headers };
  }, env.TICKET_SIGNING_KEY);
  expect(answers).toEqual(EXPECTED);
  expect(cors).toEqual([]);
  const logged = JSON.stringify(log.mock.calls);
  expect(logged).toContain('ws_connect_rejected');
  expect(secrets.filter((secret) => logged.includes(secret))).toEqual([]);
});
