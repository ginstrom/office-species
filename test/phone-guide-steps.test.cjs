'use strict';
/** Which screen of the phone setup comes next (components/phone/guideSteps.ts). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const G = loadTs('src/renderer/src/components/phone/guideSteps.ts');
const { iosTrust } = loadTs('src/shared/phone/trust-ios.ts');
const { androidTrust } = loadTs('src/shared/phone/trust-android.ts');
const { PICTURES } = loadTs('src/shared/phone/pictures.ts');

const NB = { state: 'connected', address: '100.99.1.2' };
const off = { on: false, vpn: false, phones: [], waiting: null, signals: [] };
const on = { ...off, on: true, vpn: true, address: '100.99.1.2' };
const own = { ...on, own: { name: 'office.example' } };
const paired = (s) => ({ ...s, phones: [{ id: 'p' }] });

/** Every screen from the first to the last, as somebody who only goes on sees them. */
function walk(kind, netbird, how) {
  const seen = ['phone'];
  let guide = { step: 'phone', kind };
  let state = off;
  while (guide.step !== 'done') {
    const step = G.after(guide, state, netbird);
    guide = { ...guide, step, ...(step === 'permissions' ? { phone: 'p' } : {}) };
    if (step === 'permissions') state = paired(state);
    seen.push(step);
    if (step === 'network') state = how;
    assert.ok(seen.length < 12, 'it goes round');
  }
  return seen;
}

test('the whole way, with NetBird, on Wi-Fi and with your own certificate', () => {
  for (const kind of ['ios', 'android']) {
    assert.deepEqual(walk(kind, NB, on), ['phone', 'network', 'certificate', 'pair', 'permissions', 'alerts', 'limit', 'done']);
    assert.deepEqual(walk(kind, { state: 'missing' }, { ...on, vpn: false, address: '192.168.1.2' }), ['phone', 'network', 'certificate', 'pair', 'permissions', 'alerts', 'done']);
    assert.deepEqual(walk(kind, NB, own), ['phone', 'network', 'pair', 'permissions', 'alerts', 'limit', 'done']);
  }
});

test('the numbers go up by one, and the count stays', () => {
  const seen = [['phone', off], ['network', off], ['certificate', on], ['pair', on], ['permissions', paired(on)], ['alerts', paired(on)], ['limit', paired(on)], ['done', paired(on)]];
  assert.deepEqual(seen.map(([step, state]) => G.progress(step, state, NB)), seen.map((_, i) => ({ step: i + 1, count: 8 })));
  assert.deepEqual(G.progress('done', paired({ ...on, address: '10.8.0.2' }), NB), { step: 7, count: 7 });
});

test('a second phone skips the network', () => {
  assert.equal(G.after({ step: 'phone', kind: 'ios' }, paired(on), NB), 'certificate');
  assert.equal(G.after({ step: 'phone', kind: 'ios' }, paired(own), NB), 'pair');
});

test('the rule in NetBird is offered only for NetBird\'s own address', () => {
  assert.equal(G.after({ step: 'alerts', kind: 'ios', phone: 'p' }, { ...paired(on), address: '10.8.0.2' }, NB), 'done');
  assert.equal(G.after({ step: 'alerts', kind: 'ios', phone: 'p' }, paired(on), null), 'done');
});

test('coming back: what is true wins over what was saved', () => {
  const at = (step, state, phone) => G.placeOf({ step, kind: 'ios', ...(phone ? { phone } : {}) }, state).step;
  assert.equal(G.placeOf(null, on).step, 'phone');
  assert.equal(G.placeOf({ step: 'pair' }, on).step, 'phone', 'no phone was chosen');
  for (const step of ['certificate', 'pair', 'permissions', 'alerts', 'limit', 'done']) assert.equal(at(step, off, 'p'), 'network', step);
  for (const step of ['permissions', 'alerts', 'limit', 'done']) {
    assert.equal(at(step, on, 'p'), 'certificate', step);
    assert.equal(at(step, own, 'p'), 'pair', step);
    assert.equal(at(step, paired(on), 'other'), 'certificate', step);
    assert.equal(at(step, paired(on), 'p'), step);
  }
  assert.equal(at('network', off), 'network');
  assert.equal(at('network', on), 'certificate', 'it waits for a network it has');
  assert.equal(at('certificate', on), 'certificate');
  assert.equal(at('certificate', own), 'pair');
  assert.equal(at('pair', on), 'pair');
});

test('the settings file may hold anything', () => {
  for (const bad of [undefined, null, 'pair', 7, {}, { step: 'elsewhere' }, []]) assert.equal(G.readGuide(bad), null);
  assert.deepEqual(G.readGuide({ step: 'pair', kind: 'windows', phone: 3, code: '1234' }), { step: 'pair' });
});

test('back never goes behind a paired phone', () => {
  const back = (step, state = paired(on)) => G.before({ step, kind: 'ios', phone: 'p' }, state, NB);
  assert.equal(back('phone'), null);
  assert.equal(back('certificate', on), 'phone');
  assert.equal(back('pair', on), 'certificate');
  assert.equal(back('pair', own), 'phone');
  assert.equal(back('permissions'), null);
  assert.equal(back('done'), 'limit');
});

test('an iPhone never sees Android\'s parts, nor the other way round', () => {
  assert.deepEqual(G.partsFor('ios', true), ['scan', 'download', 'install', 'trust', 'check']);
  assert.deepEqual(G.partsFor('android', true), ['scan', 'download', 'install', 'check']);
  assert.deepEqual(G.partsFor('ios', false), ['file', 'install', 'trust', 'check']);
  for (const [kind, trust] of [['ios', iosTrust], ['android', androidTrust]]) {
    for (const part of G.partsFor(kind, true)) {
      const id = G.stepOf(kind, part);
      if (id) assert.ok(trust.steps.includes(id), `${id} is not one of ${kind}'s steps`);
    }
    for (const id of Object.keys(PICTURES).filter((k) => k.startsWith(kind))) assert.ok(trust.steps.includes(id), id);
  }
});

test('the phone takes the parts further, and never back', () => {
  const part = (at, ...signals) => G.shownPart('ios', true, at, signals);
  assert.equal(part('scan'), 'scan');
  assert.equal(part('scan', 'page'), 'download');
  assert.equal(part('scan', 'page', 'file'), 'install');
  assert.equal(part('trust', 'page', 'file'), 'trust');
  assert.equal(part('check', 'page'), 'check');
});

test('help comes when the phone doesn\'t get here, or doesn\'t trust the certificate', () => {
  assert.equal(G.troubleAt('scan', [], 59_000, null), null);
  assert.equal(G.troubleAt('scan', [], 60_000, null), 'not-opened');
  assert.equal(G.troubleAt('install', ['page', 'file'], 600_000, null), null);
  assert.equal(G.troubleAt('check', [], 60_000, null), 'not-opened');
  assert.equal(G.troubleAt('check', ['reached'], 60_000, 9_000), null);
  assert.equal(G.troubleAt('check', ['reached'], 11_000, 10_000), 'not-trusted');
  assert.equal(G.troubleAt('check', ['reached', 'trusted'], 99_000, 99_000), null);
});

test('the ports are the ones the app really uses', () => {
  assert.equal(G.portsOf('https://100.99.1.2:47825', 47821), '47825, 47821');
  assert.equal(G.portsOf(undefined, 47821), '47821');
});
