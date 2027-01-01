/** Tickets that are no tickets: the phone uses none of them, keeps its pairing and goes on trying. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { PAIRED, START, answer, phone, settled } = require('./phone-parts.cjs');

const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');

const MALFORMED = {
  'two words': 'two words', 'a comma': 'ticket_a,ticket_b', 'a letter that is not ASCII': 'ticket_ü_0001', 'a line break': 'ticket_01\n',
  nothing: '', 'too short': 'ticket1', 'too long': 'x'.repeat(513)
};
const expiresAt = START + 3_600_000;

/** A phone whose connection has just ended. `before` may change what it meets when it tries again. */
async function triesAgain(t, before) {
  const p = await phone(t);
  const desk = await p.connected();
  await before(p);
  const sockets = p.sockets.length;
  desk.socket.onclose({ code: 1006 });
  await p.clock.advance(0);
  await p.clock.advance(PHONE_LIMITS.relayFirstWaitMaxMs);
  return { p, sockets };
}

async function connectsNext(p) {
  await p.clock.advance(PHONE_LIMITS.relayBackoffMaxMs);
  await p.connected();
}

for (const [what, ticket] of Object.entries(MALFORMED)) {
  test(`the relay gives a malformed ticket (${what}): the phone keeps its pairing and tries again`, async (t) => {
    let honest;
    let pairing;
    const { p, sockets } = await triesAgain(t, (p) => {
      honest = p.fetch;
      pairing = structuredClone(p.storage.pairing());
      p.fetch = async () => answer({ ticket, expiresAt });
    });
    assert.equal(p.view().link, 'relay-unavailable');
    assert.equal(p.sockets.length, sockets, 'it isn\'t used');
    assert.equal(p.clock.running(), 1, 'only the next try is waited for');
    assert.deepEqual(p.storage.pairing(), pairing);

    p.fetch = honest;
    await connectsNext(p);
  });

  test(`a pairing that comes with a malformed ticket (${what}) is saved without it, and a new ticket is asked for`, async (t) => {
    const p = await phone(t, { paired: false });
    const desk = await p.pair();
    await desk.say({ ...PAIRED, phoneTicket: ticket });
    await settled();
    assert.equal(p.view().pairing, null);
    assert.equal(p.storage.pairing().deviceId, PAIRED.deviceId);
    assert.equal('channelTicket' in p.storage.pairing(), false);
    assert.equal('channelTicketExpiresAt' in p.storage.pairing(), false);
    assert.equal(p.view().link, 'connecting');
    assert.deepEqual(p.sockets.at(-1).protocols.slice(1), ['ticket.ticket_test_02']);
  });
}

test('a malformed ticket that was saved earlier isn\'t used: a new one is asked for', async (t) => {
  const { p } = await triesAgain(t, (p) => p.storage.save({ ...p.storage.pairing(), channelTicket: 'two words', channelTicketExpiresAt: expiresAt }));
  assert.deepEqual(p.sockets.at(-1).protocols.slice(1), ['ticket.ticket_test_02']);
  await p.connected();
});

test('a socket that can\'t be made is a lost connection: the phone tries again', async (t) => {
  let pairing;
  const { p } = await triesAgain(t, (p) => { p.noSocket = true; pairing = structuredClone(p.storage.pairing()); });
  assert.equal(p.view().link, 'relay-unavailable');
  assert.equal(p.clock.running(), 1, 'only the next try is waited for');
  assert.deepEqual(p.storage.pairing(), pairing);

  p.noSocket = false;
  await connectsNext(p);
});
