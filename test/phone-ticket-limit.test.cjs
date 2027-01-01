'use strict';
// The phone asks the relay for a ticket before each connection. A relay that never answers mustn't hold it up for good.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { START, answer, phone, settled } = require('./phone-parts.cjs');

const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');

const LIMIT = 15_000;
const ticket = { ticket: 'ticket_test_03', expiresAt: START + 3_600_000 };

/** How a relay can leave the phone waiting. `late` is what it says after all. */
const SILENT = {
  'no answer at all': () => {
    let resolve;
    return { response: new Promise((done) => { resolve = done; }), late: (status) => resolve(answer(ticket, status)) };
  },
  'headers, and a body that never ends': () => {
    let body;
    const stream = new ReadableStream({ start(controller) { body = controller; } });
    body.enqueue(new TextEncoder().encode('{"ticket":'));
    return {
      response: Promise.resolve(new Response(stream, { status: 200 })),
      late: () => {
        body.enqueue(new TextEncoder().encode(JSON.stringify(ticket).slice('{"ticket":'.length)));
        body.close();
      }
    };
  }
};

/** A phone that lost its connection, and has just asked for a ticket that doesn't come. */
async function waiting(t, silent) {
  const p = await phone(t);
  const desk = await p.connected();
  const honest = p.fetch;
  const asked = [];
  p.fetch = (url, init) => {
    const request = { ...silent(), signal: init.signal };
    asked.push(request);
    return request.response;
  };
  desk.socket.onclose({ code: 1006 });
  await p.clock.advance(0);
  await p.clock.advance(PHONE_LIMITS.relayFirstWaitMaxMs);
  assert.equal(asked.length, 1);
  return { p, asked, honest, sockets: p.sockets.length };
}

for (const [what, silent] of Object.entries(SILENT)) {
  test(`${what}: the request ends after 15 seconds, and the phone tries again`, async (t) => {
    const { p, asked, honest, sockets } = await waiting(t, silent);
    const before = structuredClone(p.storage.pairing());
    await p.clock.advance(LIMIT - 1);
    assert.equal(asked[0].signal?.aborted, false, 'not before 15 seconds');
    assert.equal(p.view().link, 'connecting');

    await p.clock.advance(1);
    assert.equal(asked[0].signal.aborted, true);
    assert.equal(p.view().link, 'relay-unavailable');
    assert.deepEqual(p.storage.pairing(), before);
    assert.equal(p.clock.running(), 1, 'only the next try is waited for');

    p.fetch = honest;
    await p.clock.advance(PHONE_LIMITS.relayBackoffMaxMs);
    assert.equal(p.sockets.length, sockets + 1);
    await p.connected();
  });

  test(`${what}: what comes after the 15 seconds does nothing`, async (t) => {
    for (const status of [200, 404]) {
      const { p, asked, sockets } = await waiting(t, silent);
      await p.clock.advance(LIMIT);
      const view = p.view();
      asked[0].late(status);
      await settled();
      assert.equal(p.view(), view);
      assert.equal(p.sockets.length, sockets);
      assert.equal(p.clock.running(), 1);
    }
  });

  test(`${what}: nothing of the request is left when the connection ends first`, async (t) => {
    const { p, asked, sockets } = await waiting(t, silent);
    p.connection.stop();
    assert.equal(asked[0].signal?.aborted, true);
    assert.equal(p.clock.running(), 0);
    asked[0].late(200);
    await settled();
    await p.clock.advance(LIMIT);
    assert.equal(p.sockets.length, sockets);
    assert.equal(asked.length, 1);
  });
}

test('a request that was given up leaves the next one alone', async (t) => {
  const { p, asked } = await waiting(t, SILENT['no answer at all']);
  p.connection.offline();
  p.connection.online();
  await settled();
  assert.equal(asked.length, 2);
  asked[0].late(200);
  await settled();
  assert.deepEqual(asked.map((a) => a.signal?.aborted), [true, false]);
  await p.clock.advance(LIMIT);
  assert.equal(asked[1].signal.aborted, true, 'its 15 seconds still count');
  assert.equal(p.view().link, 'relay-unavailable');
});

test('a ticket that comes in time leaves no limit behind', async (t) => {
  const p = await phone(t);
  const running = p.clock.running();
  await p.connected();
  assert.equal(running, 1, 'the handshake\'s own');
});
