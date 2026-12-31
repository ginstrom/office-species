'use strict';
// What Settings → スマホ and the title bar's phone button decide by themselves (components/settings/phoneSteps.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { addressChoice, shownStep, showsCode, STEP_AFTER_DECLINE, problemOf, staleProblem, glanceOf, buttonOf, opensList, canTest } = loadTs('src/renderer/src/components/settings/phoneSteps.ts');

const phone = { id: 'p' };
const onOwn = { address: '10.0.0.2', own: { name: 'office.example' }, phones: [phone] };
const onPlain = { address: '10.0.0.2', phones: [phone] };
/** The form as it opens: the current certificate's name is filled in, and no files. */
const form = (state, over = {}) => ({ address: state.address, name: state.own?.name ?? '', chainFile: '', keyFile: '', drop: false, ...over });

test('using the address again keeps your own certificate and every phone', () => {
  const got = addressChoice(onOwn, form(onOwn));
  assert.deepEqual(got, { own: undefined, half: false, changes: false, removes: false });
});

test('your certificate goes only when it is dropped, and that warns', () => {
  const got = addressChoice(onOwn, form(onOwn, { drop: true }));
  assert.deepEqual(got, { own: null, half: false, changes: true, removes: true });
});

test('a half filled certificate is refused', () => {
  for (const over of [{ chainFile: '/c' }, { keyFile: '/k' }, { name: 'other.example' }, { name: '' , chainFile: '/c', keyFile: '/k' }]) {
    assert.equal(addressChoice(onOwn, form(onOwn, over)).half, true, JSON.stringify(over));
  }
  assert.equal(addressChoice(onPlain, form(onPlain, { name: 'office.example' })).half, true);
  assert.equal(addressChoice(onPlain, form(onPlain)).half, false);
});

test('the name phones use decides whether they have to pair again', () => {
  const full = (name) => ({ name, chainFile: '/c', keyFile: '/k' });
  // Your own certificate: another address under the same name changes nothing for a phone.
  assert.equal(addressChoice(onOwn, form(onOwn, { address: '10.0.0.3' })).changes, false);
  assert.deepEqual(addressChoice(onOwn, form(onOwn, full('office.example'))), { own: full('office.example'), half: false, changes: false, removes: false });
  assert.equal(addressChoice(onOwn, form(onOwn, full('new.example'))).removes, true);
  assert.equal(addressChoice(onPlain, form(onPlain, { address: '10.0.0.3' })).removes, true);
  assert.equal(addressChoice(onPlain, form(onPlain, full(' new.example '))).own.name, 'new.example');
  assert.equal(addressChoice({ ...onPlain, phones: [] }, form(onPlain, { address: '10.0.0.3' })).removes, false);
  assert.equal(addressChoice({ phones: [] }, form({ address: '10.0.0.3' })).changes, false);
});

test('a code is kept only while step 3 or 4 shows, and a cancel goes back to step 3', () => {
  assert.equal(shownStep('address', { request: 'r' }), 'confirm');
  assert.equal(shownStep('trust', null), 'trust');
  assert.deepEqual(['address', 'trust', 'pair', 'confirm', null].map(showsCode), [false, false, true, true, false]);
  assert.equal(STEP_AFTER_DECLINE, 'pair');
});

test('a problem is there to show whether or not the switch is on', () => {
  assert.equal(problemOf('not-saved', { error: undefined }), 'not-saved');
  assert.equal(problemOf(null, { error: 'damaged' }), 'damaged');
  assert.equal(problemOf(null, {}), null);
});

test('an answered problem goes when the state that had it no longer does', () => {
  assert.equal(staleProblem('not-saved', 'not-saved', undefined), null);
  assert.equal(staleProblem('not-saved', 'not-saved', 'not-saved'), 'not-saved');
  // One the state never carried stays until the person does something else.
  assert.equal(staleProblem('certificate', undefined, undefined), 'certificate');
  assert.equal(staleProblem(null, 'damaged', undefined), null);
});

const glance = (over = {}) => ({ floor: false, on: true, problem: false, phones: 0, connected: 0, ...over });

test('the phone button says how things are, a problem first', () => {
  assert.deepEqual(buttonOf(glance()), { mark: 'none', label: 'phoneButton.connect' });
  assert.deepEqual(buttonOf(glance({ phones: 2 })), { mark: 'paired', label: 'phoneButton.phones' });
  assert.deepEqual(buttonOf(glance({ phones: 2, connected: 1 })), { mark: 'connected', label: 'phoneButton.connected', count: 1 });
  assert.deepEqual(buttonOf(glance({ phones: 1, connected: 1, problem: true })), { mark: 'problem', label: 'phoneButton.problem' });
});

test('the state the windows are told gives the button the same', () => {
  const state = { floor: false, on: true, phones: [{ connected: true }, { connected: false }] };
  assert.deepEqual(glanceOf(state), glance({ phones: 2, connected: 1 }));
  assert.equal(glanceOf({ ...state, error: 'port' }).problem, true);
});

test('the button lists the phones, and with none paired and no problem opens the settings', () => {
  assert.equal(opensList({ phones: [] }), false);
  assert.equal(opensList({ phones: [phone] }), true);
  assert.equal(opensList({ phones: [], error: 'damaged' }), true);
});

test('a test alert is offered for a phone that has alerts on, while phone access is on', () => {
  const on = { alerts: { kinds: ['decision'], stopped: false } };
  assert.equal(canTest(on, true), true);
  assert.equal(canTest(on, false), false);
  assert.equal(canTest({ alerts: { kinds: [], stopped: false } }, true), false);
  assert.equal(canTest({ alerts: { kinds: ['decision'], stopped: true } }, true), false);
});
