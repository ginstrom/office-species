'use strict';
// Who says what aloud, and when nobody does (design, section 5, "Chatter").

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { Floor, Rotation, nextMutter, takesOf } = loadTs('src/shared/speech.ts');
const { soundOf } = loadTs('src/shared/sound.ts');
const { SoundPlayer } = loadTs('src/renderer/src/sound/player.ts');
const { linesOf, voiceJobs } = require('../tools/voice-lines.cjs');

const HERE = { hidden: false, microphone: false };
const sound = (more = {}) => soundOf({ on: true, ...more });
const MINUTE = 60_000;

test('one animal speaks at a time, with a gap after', () => {
  const floor = new Floor();
  const often = sound({ chatter: 'often' });
  assert.equal(floor.ask('work', often, HERE, 0), true);
  assert.equal(floor.ask('work', often, HERE, 60 * MINUTE), false, 'someone is still talking');
  floor.lasts(2000, 0);
  assert.equal(floor.ask('work', often, HERE, 3000), false);
  assert.equal(floor.ask('work', often, HERE, 6000), true);
  // One with no voice and no noises yet doesn't keep the others waiting.
  floor.lasts(0, 6000);
  assert.equal(floor.ask('work', often, HERE, 6001), true);
});

test('nobody speaks when it is muted, switched off, out of sight or the microphone is on', () => {
  for (const [settings, around] of [
    [undefined, HERE], [{ on: false }, HERE], [{ on: true, chatter: 'off' }, HERE], [{ on: true, effects: 0 }, HERE],
    [{ on: true }, { hidden: true, microphone: false }], [{ on: true }, { hidden: false, microphone: true }]
  ]) assert.equal(new Floor().ask('work', soundOf(settings), around, 0), false, JSON.stringify([settings, around]));
});

test('the bear does not say it every time, and "often" is oftener', () => {
  const said = (chatter) => {
    const floor = new Floor();
    let n = 0;
    for (let now = 0; now < 60 * MINUTE; now += MINUTE) if (floor.ask('please', sound({ chatter }), HERE, now)) { n++; floor.lasts(1500, now); }
    return n;
  };
  assert.equal(said('sometimes'), 8);
  assert.equal(said('often'), 30);
});

test('handing out three jobs at once, he says it once, at the last desk', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said = [];
  const player = new SoundPlayer({ tracks: [], music() {}, hold() {}, effect() {}, volumes() {}, hush() {}, say: ({ text }, lasts) => { said.push(text); lasts(1000); } }, () => 0);
  player.settings({ on: true });
  for (const text of ['one', 'two', 'three']) { player.speak({ species: 'bear', text, takes: [] }, 'please'); t.mock.timers.tick(500); }
  t.mock.timers.tick(5000);
  assert.deepEqual(said, ['three']);
});

test('a line is not repeated until the others have had a turn', () => {
  const turns = new Rotation();
  const lines = ['a', 'b', 'c'];
  const heard = Array.from({ length: 30 }, (_, i) => turns.next('pig.desk', lines, (i * 0.37) % 1));
  for (let i = 0; i < 30; i += 3) assert.deepEqual(heard.slice(i, i + 3).sort(), lines);
  assert.ok(heard.every((l, i) => l !== heard[i + 1]));
  assert.equal(turns.next('pig.desk', ['only'], 0.5), 'only');
  assert.equal(turns.next('frog.desk', [], 0.5), undefined);
});

test('mutters are minutes apart, and off is never', () => {
  assert.equal(nextMutter('off', 0.5), null);
  assert.ok(nextMutter('sometimes', 0) >= 4 * MINUTE && nextMutter('often', 1) <= 2 * MINUTE);
});

test('the bear says his line at least six ways', () => {
  const { work } = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/locales/ja/flavor.json'), 'utf8'));
  assert.ok(takesOf(work.bear.handout[0]).length >= 6);
  assert.match(work.bear.handout[0].text, /助かるんだよねえ$/);
});

test('a recording goes stale when its line, reading, voice or clip changes', () => {
  const registry = (more = {}) => ({ adapter_version: 1, settings: { lufs: -20 }, voices: { ja_pig: { engine: 'e', model: 'm' } }, clips: { ja_pig: ['x'] }, ...more });
  const jobs = (line, r = registry()) => voiceJobs('ja', { chatter: { pig: { desk: [line, 'not recorded'] } } }, r);
  const line = { id: 'pig.desk.1', text: '席', spoken: 'せき' };
  const [{ hash }] = jobs(line).file.jobs;
  assert.equal(jobs({ ...line }).file.jobs[0].hash, hash);
  for (const other of [jobs({ ...line, spoken: 'せきい' }), jobs({ ...line, emotion: 'sad' }), jobs(line, registry({ clips: { ja_pig: ['y'] } })), jobs(line, registry({ voices: { ja_pig: { engine: 'e', model: 'n' } } }))]) {
    assert.notEqual(other.file.jobs[0].hash, hash);
  }
  assert.match(jobs({ id: 'pig.desk.1', text: '席' }).errors[0], /kana/);
  assert.deepEqual(voiceJobs('en', { chatter: { pig: { desk: [line] } } }, registry()).file.jobs, [], 'a language with no voices records nothing');
});

test('nothing spoken sounds like a status report, outside of real work', () => {
  for (const code of ['ja', 'en']) {
    const { chatter } = JSON.parse(fs.readFileSync(path.join(__dirname, `../src/locales/${code}/flavor.json`), 'utf8'));
    for (const [who, places] of Object.entries(chatter)) for (const [place, lines] of Object.entries(places)) for (const l of lines) {
      // Jam lines are said only while a failure is on screen.
      if (place !== 'jam') assert.doesNotMatch(l.text ?? l, /終わりました|できました|完了|失敗|壊れ|エラー|\b(done|finished|failed|broken|broke|error|crashed)\b/i, `${code} ${who}.${place}`);
    }
    assert.ok(linesOf({ chatter }).every(({ line }) => line.text));
  }
});
