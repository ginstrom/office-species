'use strict';
// The phone's end of a command (src/shared/phoneClient/commands.ts): one for each tap, never sent again by itself,
// open ones asked about after a reconnect, and what was typed kept until the office has it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: settled } = require('node:timers/promises');
const loadTs = require('./load-ts.cjs');

const { PhoneCommands } = loadTs('src/shared/phoneClient/commands.ts');
const { readFromPhone } = loadTs('src/shared/phone/protocol.ts');

/** A connection made of plain data: what was sent, and what is saved. */
function phone({ saved = [], link = 'connected', tab } = {}) {
  const env = {
    now: 1_000_000, sent: [], saved: structuredClone(saved), state: { device: 'd1', key: 'key-1', link, can: ['command'], offset: 500 },
    listeners: new Set(), outcomes: new Set(), made: 0, refuseStorage: false, stalled: null
  };
  env.connection = {
    view: () => env.state,
    pairing: () => (env.state.device === null ? null : { deviceId: env.state.device, devicePublicKey: env.state.key }),
    subscribe: (cb) => { env.listeners.add(cb); return () => env.listeners.delete(cb); },
    onOutcome: (cb) => { env.outcomes.add(cb); return () => env.outcomes.delete(cb); },
    send(m) {
      if (env.state.link !== 'connected') return false;
      assert.deepEqual(readFromPhone(m), m, 'the office takes all of it');
      env.sent.push(structuredClone(m));
      return true;
    },
    kept: () => structuredClone(env.saved),
    async keepOpen(open) {
      if (env.refuseStorage) throw new Error('refused');
      const { device } = env.state;
      const asked = structuredClone(open);
      if (env.stalled) await env.stalled;
      // As the phone's own storage does: only if this device is still the one saved.
      if (env.state.device === device) env.saved = asked;
    }
  };
  env.set = (patch) => { env.state = { ...env.state, ...patch }; for (const cb of env.listeners) cb(); };
  env.hear = (id, stage, more = {}) => { for (const cb of env.outcomes) cb({ t: 'outcome', id, stage, ...more }); };
  env.commands = new PhoneCommands({ connection: env.connection, now: () => env.now, newId: () => `phone-command-${++env.made}`, tab });
  env.stages = () => env.commands.list().map((c) => c.stage);
  return env;
}

const tell = (text = 'Do it') => ({ a: 'tell-bear', text });
const pause = { a: 'pause', agent: 'pig', start: 's1' };

test('a tap sends once, dated by the office clock, and a second quick tap does nothing', async () => {
  const env = phone();
  assert.equal(env.commands.send(tell()), true);
  assert.equal(env.commands.send(tell()), false);
  await settled();
  assert.deepEqual(env.sent, [{ t: 'command', id: 'phone-command-1', expires: env.now + 500 + 25_000, do: tell() }]);
  assert.deepEqual(env.stages(), ['sending']);
  assert.equal(env.commands.busy(tell()), true);
  env.hear('phone-command-1', 'applied');
  assert.equal(env.commands.busy(tell()), false);
  assert.equal(env.commands.send(tell()), true);
});

test('the ID is saved before it is sent, without the text', async () => {
  const env = phone();
  const order = [];
  const keep = env.connection.keepOpen;
  env.connection.keepOpen = async (open) => { order.push('saved'); await keep(open); };
  const send = env.connection.send;
  env.connection.send = (m) => { order.push('sent'); return send(m); };
  env.commands.send(tell('secret words'));
  await settled();
  assert.deepEqual(order, ['saved', 'sent']);
  assert.deepEqual(env.saved.map((c) => [c.id, c.a, c.stage]), [['phone-command-1', 'tell-bear', 'sending']]);
  assert.doesNotMatch(JSON.stringify(env.saved), /secret words/);
});

test('a phone that can save nothing still sends', async () => {
  const env = phone();
  env.refuseStorage = true;
  env.commands.send(tell());
  await settled();
  assert.equal(env.sent.length, 1);
});

test('offline, or without the permission, nothing is sent or kept, and what was typed stays', async () => {
  for (const patch of [{ link: 'offline' }, { can: [] }]) {
    const env = phone();
    env.commands.write(tell(), { text: 'typed' });
    env.set(patch);
    assert.equal(env.commands.send(tell('typed')), false);
    env.set({ link: 'connected', can: ['command'] });
    await settled();
    assert.deepEqual([env.sent, env.saved, env.commands.list()], [[], [], []]);
    assert.equal(env.commands.draft(tell()).text, 'typed');
  }
});

test('what was typed goes once the office has it, and stays when it is refused', async () => {
  const env = phone();
  env.commands.write(tell(), { text: 'typed' });
  env.commands.send(tell('typed'));
  await settled();
  env.hear('phone-command-1', 'refused', { reason: 'expired' });
  assert.equal(env.commands.draft(tell()).text, 'typed');
  env.commands.send(tell('typed'));
  await settled();
  env.hear('phone-command-2', 'acknowledged');
  assert.equal(env.commands.draft(tell()).text, '');
});

test('what was written since the tap is not thrown away', async () => {
  const env = phone();
  env.commands.write(tell(), { text: 'first' });
  env.commands.send(tell('first'));
  env.commands.write(tell(), { text: 'second' });
  await settled();
  env.hear('phone-command-1', 'applied');
  assert.equal(env.commands.draft(tell()).text, 'second');
});

/** A browser tab's storage, which is still there when the page is loaded again. */
function tabStorage() {
  const kept = new Map();
  return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
}
const answer = { a: 'answer', taskId: 't1', ref: { q: 'Which?', labels: ['A', 'B'] } };

test('what was typed and picked is still there when the page is loaded again in the same tab', () => {
  const tab = tabStorage();
  const env = phone({ tab });
  env.commands.write(tell(), { text: 'typed' });
  env.commands.write(answer, { text: 'a note', chosen: [1] });
  const again = phone({ tab });
  assert.deepEqual(again.commands.draft(tell()), { text: 'typed', chosen: [] });
  assert.deepEqual(again.commands.draft(answer), { text: 'a note', chosen: [1] });
  again.commands.write(tell(), { text: '' });
  again.commands.write(answer, { text: '', chosen: [] });
  assert.equal(tab.kept.size, 0, 'nothing is left once the boxes are empty');
});

test('typed text goes from the tab once the office has it, also when that is heard after a reload', async () => {
  const tab = tabStorage();
  const env = phone({ tab });
  env.commands.write(tell(), { text: 'typed' });
  env.commands.send(tell('typed'));
  await settled();
  const again = phone({ tab, saved: env.saved });
  assert.equal(again.commands.draft(tell()).text, 'typed', 'not known to have arrived yet');
  again.hear('phone-command-1', 'applied');
  assert.equal(again.commands.draft(tell()).text, '', 'so it is not offered to be sent twice');
  assert.equal(tab.kept.size, 0);
});

test('what was written after the tap stays, also across a reload', async () => {
  const tab = tabStorage();
  const env = phone({ tab });
  env.commands.write(tell(), { text: 'first' });
  env.commands.send(tell('first'));
  env.commands.write(tell(), { text: 'second' });
  await settled();
  const again = phone({ tab, saved: env.saved });
  again.hear('phone-command-1', 'applied');
  assert.equal(again.commands.draft(tell()).text, 'second');
});

test('an approval puts nothing in the tab', async () => {
  const tab = tabStorage();
  const env = phone({ tab });
  env.set({ can: ['command', 'approve'] });
  const approve = { a: 'approve', approval: 'approval-0001', digest: 'DIGEST', decision: 'allow' };
  env.commands.write(approve, { text: 'never kept' });
  assert.equal(env.commands.send(approve), true);
  await settled();
  assert.equal(tab.kept.size, 0);
});

test('typed text goes with the phone it was typed on, and a damaged or refused store does no harm', () => {
  const tab = tabStorage();
  const env = phone({ tab });
  env.commands.write(tell(), { text: 'typed' });
  env.set({ device: null });
  assert.equal(tab.kept.size, 0, 'the phone was removed or forgotten');
  env.commands.write(tell(), { text: 'typed' });
  env.set({ device: 'd2' });
  assert.equal(phone({ tab }).commands.draft(tell()).text, '', 'another pairing\'s');
  for (const bad of ['not json', 'null', '{"pairedAs":"key-1 d1","drafts":[["tell",{"text":5,"chosen":[]}]]}', '{"pairedAs":"key-1 d1","drafts":{}}']) {
    tab.getItem = () => bad;
    assert.equal(phone({ tab }).commands.draft(tell()).text, '', bad);
  }
  const refuse = () => { throw new Error('refused'); };
  const without = phone({ tab: { getItem: refuse, setItem: refuse, removeItem: refuse } });
  without.commands.write(tell(), { text: 'typed' });
  assert.equal(without.commands.draft(tell()).text, 'typed');
});

test('after a reconnect the open IDs are asked about, and no command is sent again', async () => {
  const env = phone();
  env.commands.send(tell());
  env.commands.send(pause);
  await settled();
  env.hear('phone-command-2', 'applied');
  env.set({ link: 'offline' });
  env.set({ link: 'connected' });
  assert.deepEqual(env.sent.slice(2), [{ t: 'ask', ids: ['phone-command-1'] }]);
  env.hear('phone-command-1', 'refused', { reason: 'never-arrived' });
  assert.deepEqual(env.stages(), ['refused', 'applied']);
  assert.deepEqual(env.saved, []);
  assert.equal(env.commands.busy(tell()), false);
});

test('a reopened app asks about what was open', async () => {
  const env = phone({ saved: [{ id: 'kept-command-1', a: 'stop', slot: 'stop pig', stage: 'acknowledged', at: 5 }], link: 'connecting' });
  assert.deepEqual(env.sent, []);
  env.set({ link: 'connected' });
  assert.deepEqual(env.sent, [{ t: 'ask', ids: ['kept-command-1'] }]);
  env.hear('kept-command-1', 'unknown');
  assert.deepEqual(env.stages(), ['unknown']);
});

test('a stop or a steer waits without holding the button, an answer and a go on hold it until done', async () => {
  const env = phone();
  const stop = { a: 'stop', agent: 'pig', start: 's1' };
  const goOn = { a: 'go-on', job: 'job-1', stoppedSeq: 3 };
  env.commands.send(stop);
  env.commands.send(goOn);
  await settled();
  env.hear('phone-command-1', 'acknowledged');
  env.hear('phone-command-2', 'acknowledged');
  assert.equal(env.commands.busy(stop), false);
  assert.equal(env.commands.busy(goOn), true);
  assert.equal(env.commands.latest(goOn).stage, 'acknowledged');
});

test('pause and resume are one switch, and each agent has its own', () => {
  const env = phone();
  env.commands.send(pause);
  assert.equal(env.commands.busy({ a: 'resume', agent: 'pig', start: 's1' }), true);
  assert.equal(env.commands.busy({ a: 'pause', agent: 'frog', start: 's2' }), false);
  assert.equal(env.commands.busy({ a: 'stop', agent: 'pig', start: 's1' }), false);
});

test('another pairing forgets what the last one sent', async () => {
  const env = phone();
  env.commands.write(tell(), { text: 'typed' });
  env.commands.send(pause);
  await settled();
  env.saved = [];
  env.set({ device: null, link: 'idle' });
  env.set({ device: 'd2', link: 'connected' });
  assert.deepEqual(env.commands.list(), []);
  assert.equal(env.commands.draft(tell()).text, '');
  assert.equal(env.sent.length, 1);
});

/** Saving takes until the returned function is called. */
function stall(env) {
  let go;
  env.stalled = new Promise((resolve) => { go = resolve; });
  return async () => { env.stalled = null; go(); await settled(); };
}
/** Paired with another computer, which names the device as it likes. The storage of the last pairing is emptied. */
function pairAgain(env, device) {
  env.saved = [];
  env.set({ device, key: 'key-2', link: 'connecting', can: [] });
  env.set({ link: 'connected', can: ['command', 'approve'] });
}
const approve = { a: 'approve', approval: 'approval-0001', digest: 'DIGEST', decision: 'allow' };

for (const [what, device] of [['another device ID', 'd2'], ['the same device ID', 'd1']]) {
  for (const command of [tell(), approve]) {
    test(`${command.a}: a computer paired while the command was being saved never gets it, with ${what}`, async () => {
      const env = phone();
      env.set({ can: ['command', 'approve'] });
      const saved = stall(env);
      assert.equal(env.commands.send(command), true);
      pairAgain(env, device);
      await saved();
      assert.deepEqual(env.sent, [], 'neither sent nor asked about');
      assert.deepEqual(env.commands.list(), []);
      assert.deepEqual(env.saved, []);
      assert.equal(env.commands.busy(command), false);
      env.set({ link: 'offline' });
      env.set({ link: 'connected' });
      assert.deepEqual(env.sent, []);
    });
  }

  test(`a computer paired later is not asked about older commands, nor shown them or what was typed, with ${what}`, async () => {
    const tab = tabStorage();
    const env = phone({ tab });
    env.commands.send(pause);
    env.commands.write(tell(), { text: 'typed' });
    await settled();
    env.sent.length = 0;
    pairAgain(env, device);
    await settled();
    assert.deepEqual([env.sent, env.commands.list(), env.saved], [[], [], []]);
    assert.equal(env.commands.draft(tell()).text, '');
    assert.equal(tab.kept.size, 0);
  });
}

test('an outcome still being saved while another computer is paired leaves nothing for it', async () => {
  const env = phone();
  env.commands.send(tell());
  env.commands.send(pause);
  await settled();
  const saved = stall(env);
  env.hear('phone-command-1', 'applied');
  pairAgain(env, 'd1');
  await saved();
  assert.deepEqual(env.saved, []);
});

test('a pairing made in another tab, told of by nothing but the connection, does not get the command either', async () => {
  const env = phone();
  const saved = stall(env);
  env.commands.send(tell());
  // The late write is read back as the new pairing's own.
  env.state = { ...env.state, key: 'key-2' };
  env.connection.kept = () => [{ id: 'phone-command-1', a: 'tell-bear', slot: 'tell', stage: 'sending', at: env.now }];
  await saved();
  assert.deepEqual([env.sent, env.commands.list(), env.saved], [[], [], []]);
});

test('a pick does not carry to options rewritten since', () => {
  const env = phone();
  const answer = (...labels) => ({ a: 'answer', taskId: 't', ref: { q: 'Which?', askedAt: 'then', labels } });
  env.commands.write(answer('Keep the data', 'Wait'), { chosen: [0] });
  assert.deepEqual(env.commands.draft(answer('Delete the data', 'Wait')).chosen, []);
  assert.deepEqual(env.commands.draft(answer('Keep the data', 'Wait')).chosen, [0]);
});

test('disconnect after sending marks open command checking, reconciles via ask on reconnect without resubmitting, and requires review on unknown', async () => {
  const env = phone();
  const ans = { a: 'answer', taskId: 't1', ref: { q: 'Which?', askedAt: 'then', labels: ['A', 'B'] }, text: 'A', chosen: [0] };
  assert.equal(env.commands.send(ans, 'need-1'), true);
  await settled();
  assert.equal(env.sent.length, 1);
  assert.equal(env.commands.latest(ans).checking, undefined);

  // Connection drops (PhoneConnection clears can to [] and link to 'offline')
  env.set({ link: 'offline', can: [] });
  assert.equal(env.commands.latest(ans).checking, true);
  assert.equal(env.commands.busy(ans), true);

  // Reconnects: sends `ask` (never resubmits `command`), still checking until outcome arrives
  env.set({ link: 'connected', can: ['command'] });
  assert.deepEqual(env.sent.slice(1), [{ t: 'ask', ids: ['phone-command-1'] }]);
  assert.equal(env.commands.latest(ans).checking, true);

  // Outcome is `unknown`: checking clears, button stays blocked for human review
  env.hear('phone-command-1', 'unknown');
  assert.equal(env.commands.latest(ans).checking, undefined);
  assert.equal(env.commands.latest(ans).stage, 'unknown');
  assert.equal(env.commands.busy(ans), true);
  assert.equal(env.commands.send(ans, 'need-1'), false);
  // Kept across reload until reviewed
  assert.equal(env.saved.some((c) => c.id === 'phone-command-1' && c.stage === 'unknown'), true);

  // Human reviews: button unblocks and open storage clears
  env.commands.review('phone-command-1');
  await settled();
  assert.equal(env.commands.busy(ans), false);
  assert.deepEqual(env.saved, []);
});
