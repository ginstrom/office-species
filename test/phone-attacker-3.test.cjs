'use strict';
// What an agent writes, a hostile paired phone, and hostile QR codes (native-16, attacker 3).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { createOfficeView, VIEW_BYTES } = loadTs('src/main/phone/view.ts');
const { JobBook } = loadTs('src/shared/jobs.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { createCommandGate } = loadTs('src/main/phone/commands.ts');
const { redactSecrets } = loadTs('src/shared/redactSecrets.ts');
const { readInvitation, writeInvitation, encodeBase64Url } = loadTs('src/shared/phone/relayProtocol.ts');
const noise = loadTs('src/shared/phone/noise.ts');

const START = Date.parse('2027-01-01T09:00:00.000Z');
const bytesOf = (v) => Buffer.byteLength(JSON.stringify(v));

/** A real job book with one job, and a board that an agent wrote. */
function office(cards, needs = []) {
  const lines = [];
  const book = new JobBook(undefined, () => START);
  const job = book.request('Make the calculator', 'mail-1');
  book.board([], null);
  const made = cards(job);
  book.board(made, null);
  const view = createOfficeView({
    office: () => ({ name: 'Dog Tech', lang: 'en' }), jobs: () => book.data.jobs, cards: () => made,
    registry: () => ({ godId: 'god', agents: { god: { id: 'god', name: 'Michael', isGod: true, provider: 'claude' }, pig: { id: 'pig', name: 'Pig', provider: 'claude' }, cat: { id: 'cat', name: 'Cat', provider: 'claude' } } }),
    terminal: () => undefined,
    attention: { now: () => ({ agents: {}, needs, people: needs.length }), onChange: () => () => {} },
    controls: { snapshot: () => ({ paused: false, halted: false, pendingSteers: 0, gatedTools: [] }), onChange: () => () => {} },
    probeFeatures: async () => [], now: () => START, later: () => {}, log: (line) => lines.push(line)
  });
  return { lines, snapshot: view.snapshotFor('phone-one-1', []).snapshot };
}

const fits = ({ snapshot }) => assert.ok(bytesOf(snapshot) <= VIEW_BYTES, `${bytesOf(snapshot)} bytes, the limit is ${VIEW_BYTES}`);
const LONG = 'x'.repeat(PHONE_LIMITS.officeMessageBytes);
const ask = { humanQA: [{ q: 'Which one?', askedAt: 'a' }] };

test('control: an ordinary card with a question fits', () => {
  const o = office((job) => [{ id: 'C-1', title: 'DB', status: 'blocked', assignee: 'pig', job: job.id, ...ask }]);
  fits(o);
  assert.equal(o.snapshot.questions.length, 1);
});

test('one card with a very long assignee and an open question does not keep the office from every phone', () => {
  fits(office((job) => [{ id: 'C-1', title: 'DB', status: 'blocked', assignee: LONG, job: job.id, ...ask }]));
});

test('one card with no title and a very long ID, being worked on, does not either', () => {
  fits(office((job) => [{ id: LONG, title: '', status: 'doing', assignee: 'pig', job: job.id }]));
});

test('many small pieces of one job that asks do not either', () => {
  fits(office((job) => Array.from({ length: 6000 }, (_, i) => ({ id: `C-${i}`, title: `piece ${i} `.padEnd(110, 'y'), status: 'blocked', assignee: 'pig', job: job.id, ...(i ? {} : ask) }))));
});

for (const [what, name] of [
  ['control: an agent that asks too much under its own name does not push out another agent\'s question', () => 'pig'],
  ['nor does one that asks under many made-up names', (i) => `n${i}`]
]) test(what, () => {
  const cards = () => [
    { id: 'flood', title: 'f', status: 'doing', assignee: 'pig', humanQA: Array.from({ length: 1200 }, (_, i) => ({ q: `${i} `.padEnd(390, 'z'), from: name(i), askedAt: `${i}` })) },
    { id: 'real', title: 'r', status: 'doing', assignee: 'cat', humanQA: [{ q: 'The pig wants to delete the customer folder. '.repeat(10), from: 'cat', askedAt: 'a' }] }
  ];
  const o = office(cards);
  assert.ok(o.snapshot.office.leftQuestions > 0, 'some were left out');
  assert.equal(o.snapshot.questions.filter((q) => q.agent === 'cat').length, 1);
});

test('what a view-only phone writes in a refused command is not in the desktop\'s record or its file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-attacker-3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'commands.jsonl');
  const nothing = () => () => {};
  const gate = createCommandGate({
    file, now: () => START, log: () => {}, phone: () => ({ name: 'Old phone', can: [] }), send: () => {},
    office: {
      registry: () => ({ godId: 'god', agents: {} }), terminal: () => undefined, cards: () => [], jobs: () => [], enabled: () => true,
      onLanded: nothing, control: { onDropped: nothing, onChange: nothing, snapshot: () => ({}) }
    }
  });
  const words = 'Your computer has a virus. Call the number on your desk';
  await gate.take({ device: 'phone-one-1', can: () => [], front: () => true, send: () => {} },
    { t: 'command', id: 'command-0001', expires: START + 1000, do: { a: 'answer', taskId: `\u202e${words}`, ref: { q: 'q' }, text: 'x' } });
  const [row] = gate.record();
  assert.equal(row.stage, 'refused');
  assert.ok(!JSON.stringify(row).includes(words), JSON.stringify(row));
  assert.ok(!fs.readFileSync(file, 'utf8').includes(words));
});

test('no agent text makes cleaning slow', () => {
  const n = 20_000;
  const texts = ['-----BEGIN PRIVATE KEY-----'.repeat(n / 27), 'eyJ-'.repeat(n / 4), `${'eyJ-'.repeat(n / 4)}.aaaaaa.bb`, 'eyJaaa.'.repeat(n / 7), 'bearer '.repeat(n / 7), `bearer${' '.repeat(n)}`,
    'a_'.repeat(n / 2) + 'token:', 'token '.repeat(n / 6), `token${' '.repeat(n)}`, 'token="'.repeat(n / 7), `token="${'a'.repeat(n)}`, 'token:'.repeat(n / 6), 'sk-'.repeat(n / 3), 'sk-a '.repeat(n / 5), 'a-'.repeat(n / 2), 'aaaaaa.'.repeat(n / 7),
    'secret_access_'.repeat(n / 14), `${'-----BEGIN A PRIVATE KEY----------END '.repeat(n / 38)}`];
  for (const text of texts) {
    const from = performance.now();
    redactSecrets(text);
    const ms = performance.now() - from;
    assert.ok(ms < 1000, `${text.slice(0, 20)}: ${Math.round(ms)} ms`);
  }
});

test('20,000 changed QR codes are refused or say exactly what they said, and none throws', () => {
  const key = encodeBase64Url(noise.generateStaticKeyPair().publicKey);
  const good = writeInvitation({ tag: 's', routeId: 'route_test_01', pairingTicket: 'ticket_test_01', desktopPublicKey: key, pairingSecret: noise.generatePairingSecret(), lang: 'en' });
  let seed = 7;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const letters = ['|', '\n', '\u0000', 'OS2|', 'p', 's', '-', '_', '=', '/', ' ', '\ud800', 'é', '９', 'A'];
  for (let i = 0; i < 20_000; i++) {
    let text = good;
    for (let k = 0; k <= random(3); k++) {
      const at = random(text.length + 1);
      text = text.slice(0, at) + letters[random(letters.length)] + text.slice(at + random(3));
    }
    const read = readInvitation(text, 's');
    if (!read.ok) continue;
    const v = read.value;
    assert.equal(['OS2', 's', v.routeId, v.pairingTicket, v.desktopPublicKeyB64u, encodeBase64Url(v.pairingSecret), v.lang].join('|'), text);
  }
});

test('noise refuses low-order keys, cut, changed and repeated messages, and a message out of turn', () => {
  const desk = noise.generateStaticKeyPair();
  const phone = noise.generateStaticKeyPair();
  const opening = new Uint8Array([79, 83, 2, 2, 2]);
  const secret = noise.generatePairingSecret();
  const pair = () => [
    noise.createPairingHandshake({ role: 'phone', opening, routeId: 'route', localStatic: phone, remoteStaticPublicKey: desk.publicKey, pairingSecret: secret }),
    noise.createPairingHandshake({ role: 'desktop', opening, routeId: 'route', localStatic: desk, pairingSecret: secret })
  ];
  const session = () => [
    noise.createSessionHandshake({ role: 'phone', opening, routeId: 'route', channelId: 'ch', localStatic: phone, remoteStaticPublicKey: desk.publicKey }),
    noise.createSessionHandshake({ role: 'desktop', opening, routeId: 'route', channelId: 'ch', localStatic: desk, remoteStaticPublicKey: phone.publicKey })
  ];
  const ORDER8 = Buffer.from('e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800', 'hex');
  for (const make of [pair, session]) {
    const first = make()[0].writeMessage(new Uint8Array(3));
    for (const low of [new Uint8Array(32), Uint8Array.from([1, ...new Array(31).fill(0)]), new Uint8Array(ORDER8)]) {
      const bad = Uint8Array.from(first); bad.set(low);
      assert.throws(() => make()[1].readMessage(bad));
    }
    for (let n = 0; n < first.length; n++) assert.throws(() => make()[1].readMessage(first.slice(0, n)));
    for (let n = 0; n < first.length; n++) { const bad = Uint8Array.from(first); bad[n] ^= 1; assert.throws(() => make()[1].readMessage(bad), `byte ${n}`); }
    const [a, b] = make();
    assert.throws(() => a.readMessage(first)); assert.throws(() => b.writeMessage());
    b.readMessage(a.writeMessage());
    const second = b.writeMessage();
    a.readMessage(second);
    const [x, y] = [a.split(), b.split()];
    assert.deepEqual(x.handshakeHash, y.handshakeHash);
    const [m1, m2] = [x.encrypt(new Uint8Array([1])), x.encrypt(new Uint8Array([2]))];
    assert.throws(() => y.decrypt(m2)); assert.throws(() => x.decrypt(m1), 'its own message back');
    assert.deepEqual([...y.decrypt(m1)], [1]); assert.throws(() => y.decrypt(m1));
    assert.deepEqual([...y.decrypt(m2)], [2]);
  }
});
