'use strict';
// When the office makes a sound, and when it doesn't (design, section 5).

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { Audit, soundOf, moodOf, trackFor, MoodKeeper, CUES } = loadTs('src/shared/sound.ts');
const { mayTalk } = loadTs('src/shared/speech.ts');
const { SoundPlayer } = loadTs('src/renderer/src/sound/player.ts');

function office(tracks = ['work-1', 'work-2', 'idle-1']) {
  const heard = [];
  const o = { heard, clock: 0 };
  o.player = new SoundPlayer({
    tracks,
    music: (t) => heard.push(`music ${t}`),
    hold: (h) => heard.push(h ? 'hold' : 'go on'),
    effect: (c) => heard.push(c),
    volumes: (music, effects) => { o.volumes = [music, effects]; },
    hush: () => heard.push('hush')
  }, () => o.clock);
  o.took = () => heard.splice(0);
  return o;
}
const ON = { on: true };

test('nothing plays until someone has said yes', () => {
  const o = office();
  for (const settings of [undefined, {}, { on: false }, { on: 'yes' }, { music: 1, effects: 1 }]) {
    o.player.settings(settings);
    o.player.office('work');
    for (const cue of Object.keys(CUES)) o.player.cue(cue);
  }
  assert.deepEqual(o.heard, []);
});

test('settings from the file are checked, and gaps are filled', () => {
  assert.deepEqual(soundOf(null), { asked: false, on: false, master: 1, music: 0.4, effects: 0.7, musicMuted: false, effectsMuted: false, chatter: 'sometimes' });
  assert.deepEqual(soundOf({ on: false, master: -1, music: 7, effects: NaN, musicMuted: 'yes', effectsMuted: true, chatter: 'loud' }), { asked: true, on: false, master: 0, music: 1, effects: 0.7, musicMuted: false, effectsMuted: true, chatter: 'sometimes' });
});

test('one mute stops everything at once, and unmuting carries on', () => {
  const o = office();
  o.player.settings(ON);
  o.player.office('work');
  assert.deepEqual(o.took(), ['music work-1', 'go on']);
  o.player.settings({ on: false });
  o.player.cue('approval.asked');
  assert.deepEqual(o.took(), ['hush', 'hold']);
  o.player.settings(ON);
  assert.deepEqual(o.took(), ['go on']);
});

test('music and effects are turned down separately', () => {
  const o = office();
  o.player.settings({ on: true, music: 0, effects: 0.5 });
  o.player.office('work');
  o.player.cue('finish');
  assert.deepEqual(o.took(), ['finish']);
  o.player.settings({ on: true, music: 0.5, effects: 0 });
  o.player.cue('report');
  assert.deepEqual(o.took(), ['music work-1', 'go on']);
});

test('settings from before there was a master volume sound the same', () => {
  const o = office();
  o.player.settings({ on: true, music: 0.3, effects: 0.6 });
  assert.deepEqual(o.volumes, [0.3, 0.6]);
});

test('the master volume scales the other two, and at nothing there is silence', () => {
  const o = office();
  o.player.settings({ on: true, master: 0.5, music: 0.5, effects: 1 });
  o.player.office('work');
  assert.deepEqual(o.volumes, [0.25, 0.5]);
  o.took();
  o.player.settings({ on: true, master: 0, music: 0.5, effects: 1 });
  o.player.cue('finish');
  assert.deepEqual(o.took(), ['hold']);
});

test('music and effects are muted separately, and keep their volumes', () => {
  const o = office();
  const sound = { on: true, music: 0.5, effects: 0.6 };
  o.player.settings(sound);
  o.player.office('work');
  o.took();
  o.player.settings({ ...sound, musicMuted: true });
  o.player.cue('finish');
  assert.deepEqual(o.took(), ['hold', 'finish']);
  assert.deepEqual(o.volumes, [0, 0.6]);
  o.player.settings({ ...sound, effectsMuted: true });
  o.player.cue('report');
  assert.deepEqual(o.took(), ['go on']);
  assert.deepEqual(o.volumes, [0.5, 0]);
  assert.deepEqual([soundOf({ ...sound, effectsMuted: true }).effects, mayTalk(soundOf({ ...sound, effectsMuted: true }), { hidden: false, microphone: false })], [0.6, false]);
});

test('with the window hidden, only the sounds that call for someone play', () => {
  const o = office();
  o.player.settings(ON);
  o.player.office('work');
  o.took();
  o.player.surroundings({ hidden: true });
  for (const cue of Object.keys(CUES)) o.player.cue(cue);
  assert.deepEqual(o.took(), ['hold', 'approval.asked', 'failure']);
  o.player.surroundings({ hidden: false });
  assert.deepEqual(o.took(), ['go on']);
});

test('everything stops while the microphone is on, the approval chime too', () => {
  const o = office();
  o.player.settings(ON);
  o.player.office('work');
  o.took();
  o.player.surroundings({ microphone: true });
  o.player.cue('approval.asked');
  assert.deepEqual(o.took(), ['hush', 'hold']);
  o.player.surroundings({ microphone: false });
  assert.deepEqual(o.took(), ['go on']);
});

test('three finishing together make one sound, and a later one makes its own', () => {
  const o = office();
  o.player.settings(ON);
  for (let i = 0; i < 3; i++) { o.player.cue('finish'); o.clock += 100; }
  o.clock += 5000;
  o.player.cue('finish');
  assert.deepEqual(o.took(), ['finish', 'finish']);
});

test('a cue nobody heard doesn’t use up the next one', () => {
  const o = office();
  o.player.settings({ on: false });
  o.player.cue('finish');
  o.player.settings(ON);
  o.player.cue('finish');
  assert.deepEqual(o.took(), ['finish']);
});

test('the mood follows the office', () => {
  const at = (working, hour = 14, auditing = false) => moodOf({ working, hour, auditing });
  assert.deepEqual([at(0), at(1), at(3), at(4)], ['idle', 'work', 'work', 'busy']);
  assert.deepEqual([at(1, 23), at(9, 2), at(1, 5), at(0, 23)], ['overtime', 'overtime', 'work', 'idle']);
  assert.equal(at(6, 23, true), 'audit');
});

test('a mood has to last before the music changes', () => {
  const keeper = new MoodKeeper();
  assert.equal(keeper.see('work', 0), 'work');
  // Up and down all afternoon.
  for (let t = 1000; t < 600_000; t += 10_000) assert.equal(keeper.see(t % 20_000 < 10_000 ? 'busy' : 'work', t), 'work');
  keeper.see('busy', 700_000);
  assert.equal(keeper.see('busy', 744_000), 'work');
  assert.equal(keeper.see('busy', 745_000), 'busy');
});

test('the breaker reports on every beat, and a stop is news once', () => {
  const audit = new Audit();
  assert.deepEqual(['constrained', 'stopped', 'stopped', 'stopped'].map((l) => audit.see('pig', l)), [false, true, false, false]);
  assert.equal(audit.see('frog', 'stopped'), true);
  audit.see('pig', 'healthy');
  assert.equal(audit.on, true);
  audit.see('frog', 'healthy');
  assert.equal(audit.on, false);
  assert.equal(audit.see('pig', 'stopped'), true);
});

test('ordinary work has its tracks in rotation', () => {
  const o = office();
  o.player.settings(ON);
  o.player.office('work');
  o.player.ended();
  o.player.ended();
  assert.deepEqual(o.took().filter((x) => x.startsWith('music')), ['music work-1', 'music work-2', 'music work-1']);
});

test('the only track there is starts again when it ends', () => {
  const o = office(['work-1']);
  o.player.settings(ON);
  o.player.office('work');
  o.player.ended();
  assert.deepEqual(o.took().filter((x) => x.startsWith('music')), ['music work-1', 'music work-1']);
});

test('a mood with no tracks of its own leaves the ordinary one playing', () => {
  const o = office();
  o.player.settings(ON);
  o.player.office('work');
  o.player.office('audit');
  o.clock += 3_000;
  o.player.office('audit');
  assert.deepEqual(o.took(), ['music work-1', 'go on']);
  o.player.ended();
  assert.deepEqual(o.took(), ['music work-2']);
});

test('a missing track is no trouble', () => {
  assert.equal(trackFor(['work-1'], 'audit', null), 'work-1');
  assert.equal(trackFor([], 'work', null), null);
  const o = office([]);
  o.player.settings(ON);
  o.player.office('work');
  o.player.surroundings({ hidden: true });
  o.player.surroundings({ hidden: false });
  o.player.cue('finish');
  assert.deepEqual(o.took(), ['finish']);
});

test('a track chosen while muted starts once the sound is on', () => {
  const o = office();
  o.player.settings({ on: false });
  o.player.office('work');
  assert.deepEqual(o.took(), []);
  o.player.settings(ON);
  assert.deepEqual(o.took(), ['music work-1', 'go on']);
});

test('every cue has its effect, and every effect a cue', () => {
  const bank = require('../assets/sfx/office.json').spritemap;
  const effects = new Set(Object.keys(bank).map((m) => m.replace(/^office\.(.*)#\d+$/, '$1')));
  // say.pig and the like are the noises somebody makes when a line has no recording. Nobody goes without.
  const { SPECIES, CONSULTANTS } = loadTs('src/shared/species.ts');
  const noises = [...SPECIES, ...CONSULTANTS].map((id) => `say.${id.replace('-', '')}`);
  assert.deepEqual([...effects].sort(), [...Object.keys(CUES), ...noises].sort());
});
