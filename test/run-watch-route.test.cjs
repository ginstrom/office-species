'use strict';

/** POST /runs/watch on the loopback broker: who asks is the token, never the body. */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { IntegrationBroker } = loadTs('src/main/integrationBroker.ts');

async function broker(t, runs) {
  const b = new IntegrationBroker({ getRecord: () => undefined, getSecret: () => undefined, runs });
  await b.start();
  t.after(() => b.stop());
  const token = b.grant('pty-pig', []);
  const ask = async (body, { method = 'POST', as = token, path = '/runs/watch' } = {}) => {
    const r = await fetch(`${b.url()}${path}`, { method, headers: as ? { 'x-md-broker-token': as } : {}, ...(body === undefined ? {} : { body }) });
    return { status: r.status, body: await r.json() };
  };
  return { ask };
}

test('the token says who is asking, and the watcher’s answer is passed on', async (t) => {
  const calls = [];
  const { ask } = await broker(t, (...call) => { calls.push(call); return { status: 200, body: { watching: true } }; });
  assert.deepEqual(await ask(JSON.stringify({ workspace: 'w', n: 3, owner: 'frog' })), { status: 200, body: { watching: true } });
  assert.deepEqual(calls, [['pty-pig', { workspace: 'w', n: 3, owner: 'frog' }]]);
});

test('no token, another method, a bad body and a watcher that throws', async (t) => {
  const { ask } = await broker(t, () => { throw new Error('no'); });
  assert.equal((await ask('{}', { as: null })).status, 401);
  assert.equal((await ask('{}', { as: 'made-up' })).status, 401);
  assert.equal((await ask(undefined, { method: 'GET' })).status, 405);
  assert.equal((await ask('{')).status, 400);
  // Cut off, or told so, depending on which gets there first.
  assert.equal(await ask(JSON.stringify({ workspace: 'x'.repeat(100_000) })).then((r) => r.status, () => 413), 413);
  assert.equal((await ask('{}')).status, 500);
  assert.equal((await ask('{}', { path: '/runs' })).status, 404);
});

test('without a watcher there is no such route', async (t) => {
  const { ask } = await broker(t, undefined);
  assert.equal((await ask('{}')).status, 404);
});
