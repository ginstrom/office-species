import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import { startStandinRelay } from '../local/standin.mjs';

const { EXPECTED, askAll } = createRequire(import.meta.url)('../../test/load-ts.cjs')('relay/test/way-in.ts');

test('the stand-in lets a phone in on its ticket alone, whatever Origin or Cookie it carries, like the Worker', async (t) => {
  const signingKey = 'stand-in-signing-key-of-at-least-32-characters';
  const logs = [];
  const relay = await startStandinRelay({ signingKey, onLog: (line) => logs.push(line) });
  t.after(() => relay.close());
  // fetch can't ask for an upgrade, nor send a Cookie everywhere.
  const ask = (path, { method, headers, body }) => new Promise((resolve, reject) => {
    const req = http.request(relay.relayOrigin + path, { method, headers, agent: false });
    req.on('error', reject);
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode, body: '', headers: new Headers(res.headers) });
    });
    req.on('response', async (res) => {
      let text = '';
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, body: text, headers: new Headers(res.headers) });
    });
    req.end(body);
  });
  const { answers, cors, secrets } = await askAll(ask, signingKey);
  assert.deepEqual(answers, EXPECTED);
  assert.deepEqual(cors, []);
  const logged = JSON.stringify(logs);
  assert.ok(logged.includes('ws_connect_rejected'));
  assert.deepEqual(secrets.filter((secret) => logged.includes(secret)), []);
});
