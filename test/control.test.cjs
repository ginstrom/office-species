'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { ControlRegistry } = loadTs('src/main/control.ts');

test('auto-delivery pause is independent from tool pause and halt', () => {
  const control = new ControlRegistry();
  control.pauseAutoDelivery('dev1', true);

  assert.equal(control.isAutoDeliveryPaused('dev1'), true);
  assert.equal(control.snapshot('dev1').autoDeliveryPaused, true);
  assert.equal(control.snapshot('dev1').paused, false);
  assert.equal(control.snapshot('dev1').halted, false);

  control.resume('dev1');
  assert.equal(control.isAutoDeliveryPaused('dev1'), true, 'normal resume must not spend queued work');
  control.pauseAutoDelivery('dev1', false);
  assert.equal(control.isAutoDeliveryPaused('dev1'), false);
});

test('persisted delivery pauses replace stale in-memory state', () => {
  const control = new ControlRegistry();
  control.pauseAutoDelivery('old', true);
  control.replaceAutoDeliveryPauses(['dev2', 'dev3']);

  assert.equal(control.isAutoDeliveryPaused('old'), false);
  assert.equal(control.isAutoDeliveryPaused('dev2'), true);
  assert.equal(control.isAutoDeliveryPaused('dev3'), true);
});

test('steer queue is capped so a stalled agent cannot accumulate unbounded notes', () => {
  const control = new ControlRegistry();
  for (let i = 1; i <= 25; i++) control.steer('dev9', `note ${i}`);

  // Only the cap is retained, never all 25.
  assert.equal(control.snapshot('dev9').pendingSteers, 20);

  // FIFO + drop-oldest: the oldest notes are shed, so the survivors start at
  // note 6 and the newest (note 25) is the last one delivered.
  assert.equal(control.takeSteer('dev9'), 'note 6');
  let last = '';
  for (let i = 0; i < 19; i++) last = control.takeSteer('dev9'); // notes 7..25
  assert.equal(last, 'note 25');
  assert.equal(control.takeSteer('dev9'), undefined, 'queue fully drained');
});

test('whitespace-only steers are ignored and never fill the queue', () => {
  const control = new ControlRegistry();
  control.steer('dev9', '   ');
  control.steer('dev9', '');
  control.steer('dev9', 'real guidance');
  assert.equal(control.snapshot('dev9').pendingSteers, 1);
  assert.equal(control.takeSteer('dev9'), 'real guidance');
});

function heard(control) {
  const ids = [];
  const off = control.onChange((id) => ids.push(id));
  return { ids, off, take: () => ids.splice(0) };
}

test('every change an agent\'s controls go through is announced', () => {
  const control = new ControlRegistry();
  const { take } = heard(control);
  const steps = [
    ['pause', () => control.pause('a', true)],
    ['resume', () => control.resume('a')],
    ['gate', () => control.gateTool('a', 'Bash', true)],
    ['ungate', () => control.gateTool('a', 'Bash', false)],
    ['steer', () => control.steer('a', 'go left')],
    ['a hook taking the steer', () => control.takeSteer('a')],
    ['the steer coming back', () => control.returnSteer('a', 'go left')],
    ['withdrawing steers', () => control.clearSteers('a')],
    ['halt', () => control.halt('a')],
    ['unhalt', () => control.unhalt('a')],
    ['pausing delivery', () => control.pauseAutoDelivery('a', true)],
    ['replacing delivery pauses', () => control.replaceAutoDeliveryPauses([])]
  ];
  for (const [what, step] of steps) {
    step();
    assert.deepEqual(take(), ['a'], what);
  }
});

test('nothing is announced when nothing changed, or after unsubscribing', () => {
  const control = new ControlRegistry();
  const { ids, off } = heard(control);
  control.takeSteer('a');
  control.unhalt('a');
  control.clearSteers('a');
  control.steer('a', '  ');
  control.resume('a');
  assert.deepEqual(ids, []);
  off();
  control.pause('a', true);
  assert.deepEqual(ids, []);
});

test('a listener that throws never reaches the caller', (t) => {
  const control = new ControlRegistry();
  const logged = t.mock.method(console, 'error', () => {});
  control.onChange(() => { throw new Error('window gone'); });
  control.steer('a', 'go left');
  assert.equal(control.takeSteer('a'), 'go left');
  assert.equal(logged.mock.callCount(), 2);
});

test('a note tied to a check is dropped, and said to be, when the check fails as it would go out', () => {
  const control = new ControlRegistry();
  const dropped = [];
  control.onDropped((note) => dropped.push(note));
  let holds = true;
  const tied = control.steer('a', 'from a phone');
  tied.onlyWhile(() => holds);
  control.steer('a', 'from the desk');
  holds = false;
  assert.equal(control.takeSteer('a'), 'from the desk');
  assert.deepEqual(dropped, [tied.note]);
  assert.equal(control.snapshot('a').pendingSteers, 0);
});

test('a check that throws lets nothing out, and the hook still gets its answer', (t) => {
  t.mock.method(console, 'error', () => {});
  const control = new ControlRegistry();
  control.steer('a', 'from a phone').onlyWhile(() => { throw new Error('unreadable'); });
  assert.equal(control.takeNote('a'), undefined);
});

test('a tied note that comes back is still tied', () => {
  const control = new ControlRegistry();
  let holds = true;
  control.steer('a', 'from a phone').onlyWhile(() => holds);
  const out = control.takeNote('a');
  control.returnSteer('a', out.text, out.note);
  holds = false;
  assert.equal(control.takeNote('a'), undefined);
});

test('one note can be withdrawn while it is queued, and not once it is out', () => {
  const control = new ControlRegistry();
  const first = control.steer('a', 'one');
  const second = control.steer('a', 'two');
  assert.equal(second.withdraw(), true);
  assert.equal(control.takeSteer('a'), 'one');
  assert.equal(first.withdraw(), false);
  assert.equal(control.takeSteer('a'), undefined);
});

test('notes come back in the order they were queued, each once, however their replies failed', () => {
  const control = new ControlRegistry();
  for (const text of ['one', 'two', 'three']) control.steer('a', text);
  const [one, two] = [control.takeNote('a'), control.takeNote('a')];
  for (const n of [one, two, one, two]) control.returnSteer('a', n.text, n.note);
  assert.deepEqual([1, 2, 3, 4].map(() => control.takeSteer('a')), ['one', 'two', 'three', undefined]);
});

test('a note that may not go any more is dropped as it comes back, and one from the desk never is', () => {
  const control = new ControlRegistry();
  const dropped = [];
  control.onDropped((note) => dropped.push(note));
  let holds = true;
  const tied = control.steer('a', 'from a phone');
  tied.onlyWhile(() => holds);
  control.steer('a', 'from the desk');
  const [phone, desk] = [control.takeNote('a'), control.takeNote('a')];
  for (let i = 0; i < 20; i++) control.steer('a', `note ${i}`);
  holds = false;
  control.returnSteer('a', phone.text, phone.note);
  control.returnSteer('a', desk.text, desk.note);
  assert.deepEqual(dropped, [tied.note]);
  assert.equal(control.takeSteer('a'), 'from the desk');
});
