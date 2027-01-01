import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import WebSocket from 'ws';
import { startStandinRelay } from '../local/standin.mjs';

const { EXPECTED, sendAll } = createRequire(import.meta.url)('../../test/load-ts.cjs')('relay/test/frame-rate.ts');

test('the stand-in takes 240 frames a second from the desktop and 30 from a phone, and closes at one more, like the Worker', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 5, 12) });
  const relay = await startStandinRelay({ signingKey: 'stand-in-signing-key-of-at-least-32-characters' });
  t.after(() => relay.close());
  const sent = await sendAll({
    post: async (path, headers, body) => (await fetch(relay.relayOrigin + path, { method: 'POST', headers, body })).json(),
    open: async (path, { 'Sec-WebSocket-Protocol': protocols, ...headers }) => {
      const ws = new WebSocket(relay.relayOrigin.replace('http', 'ws') + path, protocols?.split(', ') ?? [], { headers });
      await once(ws, 'open');
      return ws;
    }
  });
  assert.deepEqual(sent, EXPECTED);
});
