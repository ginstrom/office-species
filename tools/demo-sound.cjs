'use strict';
// Every sound in the real app, with no live agent, and every time there should be none.
//
//   npm run build && node tools/demo-sound.cjs          in Japanese
//   node tools/demo-sound.cjs en                        in English
//   node tools/demo-sound.cjs ja --listen               out loud, with time to hear each one
//
// It writes down what the window plays, by watching Web Audio. Fails if setup
// lets you past without asking about sound, if anything plays before you've
// answered, or if a cue is missing, extra, or heard when it shouldn't be. The
// pictures go in out/sound.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, launch, sleep, words } = require('./app-driver.cjs');
const { office, notices } = require('./demo-office.cjs');
const loadTs = require('../test/load-ts.cjs');

const { CUES } = loadTs('src/shared/sound.ts');
const options = process.argv.slice(2);
const code = options.find((o) => !o.startsWith('--')) ?? 'ja';
const listen = options.includes('--listen');
const text = words(code);
const OUT = path.join(ROOT, 'out', 'sound', code);
const BANK = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/sfx/office.json'), 'utf8')).spritemap;
const TRACKS = fs.existsSync(path.join(ROOT, 'assets/music')) ? fs.readdirSync(path.join(ROOT, 'assets/music')).filter((f) => /\.(opus|ogg|mp3)$/.test(f)) : [];
const LINES = code === 'ja'
  ? { job: 'ログインフォームを直して', piece: 'ログインフォームを直す', done: '直しました', ask: 'どちらの色にしますか？', answer: '青で' }
  : { job: 'Fix the login form', piece: 'Fix the login form', done: 'Fixed', ask: 'Which color should it be?', answer: 'Blue' };

/** Note what plays, and how loud, without changing it. */
const EAR = `(() => {
  if (window.heard) return;
  window.heard = []; window.contexts = 0; window.sounding = new Set();
  const Real = window.AudioContext;
  window.AudioContext = class extends Real { constructor(...a) { super(...a); window.contexts++; } };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when, from, length) { window.heard.push({ from, length }); return start.call(this, when, from, length); };
  const play = HTMLMediaElement.prototype.play, pause = HTMLMediaElement.prototype.pause;
  HTMLMediaElement.prototype.play = function () { window.heard.push({ music: this.src.split('/').pop() }); window.sounding.add(this); return play.call(this); };
  HTMLMediaElement.prototype.pause = function () { window.sounding.delete(this); return pause.call(this); };
  // A file the page isn't allowed to read still "plays", as silence. So measure what comes out.
  const tap = Real.prototype.createMediaElementSource;
  Real.prototype.createMediaElementSource = function (audio) {
    const source = tap.call(this, audio), meter = this.createAnalyser();
    source.connect(meter);
    window.deck = { audio, peak: () => { const a = new Float32Array(meter.fftSize); meter.getFloatTimeDomainData(a); return Math.max(...a.map(Math.abs)); } };
    return source;
  };
})()`;
const cueAt = ({ from }) => Object.entries(BANK).find(([, s]) => Math.abs(s.start - from) < 0.001)?.[0].replace(/^office\.(.*)#\d+$/, '$1') ?? `? at ${from}`;

/** A fresh install. It has to ask, with no answer filled in. */
async function firstRun() {
  const ui = await launch({ config: () => ({ language: code }), seconds: 40 });
  try {
    await ui.until('the first screen', () => ui.run(`document.body.textContent.includes(${JSON.stringify(text.sound.ask)})`));
    await ui.run(EAR);
    const next = () => ui.run(`(() => { const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === ${JSON.stringify(text.common.next)}); return b ? !b.disabled : null; })()`);
    await ui.run(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(text.onboarding.persona.technicalTitle)})).click()`);
    await sleep(300);
    assert.equal(await next(), false, 'setup went on without asking about sound');
    await ui.picture(path.join(OUT, '01-setup-asks.png'));
    assert.ok(await ui.press(text.sound.yes));
    await sleep(500);
    assert.equal(await next(), true);
    assert.deepEqual(await ui.run('[window.contexts, window.heard]'), [0, []], 'it made a sound before setup was over');
    assert.deepEqual(ui.errors, []);
  } finally { await ui.close(); }
}

async function cues() {
  const o = await office({ code, out: OUT, seconds: 180, watch: notices, onPage: EAR, config: { sound: { on: true, chatter: 'off', music: listen ? 0.4 : 0.01, effects: listen ? 0.7 : 0.01 } } });
  const triggered = new Set();
  const heard = async () => (await o.run('window.heard.splice(0)')).filter((h) => h.from !== undefined).map(cueAt);
  /** Do something, and hear exactly this. Clicks on the way don't count, unless asked for. */
  const hears = async (what, wanted, act, { clicks = false, wait = 1200 } = {}) => {
    await sleep(listen ? 2500 : 300);
    await heard();
    await act();
    // The first sound opens the audio device and decodes the file, which a slow
    // machine takes a while over. So wait for what's due, then for any extras.
    const got = [];
    const listenFor = async () => got.push(...(await heard()).filter((c) => clicks || c !== 'click'));
    for (const end = Date.now() + 10_000; got.length < wanted.length && Date.now() < end; await sleep(100)) await listenFor();
    await sleep(wait);
    await listenFor();
    assert.deepEqual(got, wanted, what);
    wanted.forEach((c) => triggered.add(c));
    console.log(`  ${what}: ${wanted.join(', ') || 'silence'}`);
  };
  const notice = (channel, payload) => fs.writeFileSync(o.at('notice.json'), JSON.stringify([channel, payload]));
  const failure = (n) => notice('hive:degraded', { agentId: 'pig', name: 'pig', reason: 'demo', message: `demo ${n}` });
  const mute = () => o.run(`document.querySelector('[data-sound]').click()`);
  const sound = (state) => o.until(`the sound to be ${state}`, () => o.run(`document.querySelector('[data-sound]').dataset.sound === '${state}'`));
  try {
    // The music began before EAR was in. Off and on again, and it's heard starting.
    await mute(); await sound('off'); await mute(); await sound('on');
    await sleep(3000);
    await o.shot('floor');
    await hears('a tab', ['click'], () => o.press(text.commandCenter.tabs.jobs), { clicks: true, wait: 400 });

    await o.hook('god', 'UserPromptSubmit', { prompt: LINES.job });
    await hears('the bear hands out work', [], async () => {
      o.mail('god', { to: 'pig', act: 'request', subject: LINES.piece, job: 'job-1' });
      await o.reaches('job-1', 'assigned');
    });
    await hears('the pig takes it', ['pickup'], async () => { await o.wake('pig'); await o.reaches('job-1', 'taken'); });
    await hears('the pig finishes, and says so twice', ['finish'], async () => {
      for (let i = 0; i < 2; i++) o.mail('pig', { to: 'god', act: 'done', subject: LINES.done });
      await o.reaches('job-1', 'finished');
    }, { wait: 2500 });
    await o.shot('finished');
    await hears('the bear files the report, and it\'s a triumph', ['report', 'victory'], async () => { o.mail('god', { to: 'human', act: 'done', job: 'job-1', subject: LINES.done }); await o.reaches('job-1', 'delivered'); });

    // A question for the person, and the answer.
    await o.hook('god', 'UserPromptSubmit', { prompt: LINES.ask });
    const board = path.join(o.root, 'tasks.json');
    await hears('a question for you', ['approval.asked'], async () => {
      const now = new Date().toISOString();
      const file = fs.existsSync(board) ? JSON.parse(fs.readFileSync(board, 'utf8')) : { tasks: [] };
      file.tasks.push({ id: 'demo-ask', title: LINES.piece, status: 'blocked', assignee: 'pig', job: 'job-2', createdAt: now, updatedAt: now, humanQA: [{ q: LINES.ask, askedAt: now, from: 'pig' }] });
      fs.writeFileSync(board, JSON.stringify(file));
      await o.reaches('job-2', 'question');
    });
    await o.press(text.commandCenter.tabs.human);
    const box = `[...document.querySelectorAll('textarea')].find((e) => e.offsetParent && e.placeholder === ${JSON.stringify(text.askMe.answerPlaceholder ?? '')})`;
    await o.shot('asked');
    await hears('your answer', ['approval.given'], async () => {
      await o.until('the answer box', () => o.run(`!!(${box})`));
      await o.run(`(() => { const b = ${box}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(b, ${JSON.stringify(LINES.answer)}); b.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(200);
      assert.ok(await o.press(text.askMe.respond), 'no button to answer with');
    });

    await hears('somebody is hired', ['hired'], async () => {
      fs.mkdirSync(path.join(o.root, 'spawn-requests'), { recursive: true });
      fs.writeFileSync(path.join(o.root, 'spawn-requests', 'demo.json'), JSON.stringify({ objective: LINES.piece, name: 'Temp', character: 'pig', command: 'claude', cwd: o.at('office'), isolate: false }));
      await o.until('the temp', () => o.run('window.cth.listWorkers().then((w) => w.live.length === 1)'));
    }, { wait: 2500 });
    await hears('an engine fails', ['failure'], () => failure(1));
    await o.shot('failed-engine');
    const stopped = (agentId) => notice('control:breakerState', { agentId, level: 'stopped', reason: 'demo', ts: Date.now() });
    await hears('the budget runs out', ['budget'], () => stopped('pig'));
    assert.deepEqual([...triggered].sort(), Object.keys(CUES).sort(), 'a cue was never triggered');

    // Out of sight, only what calls for someone.
    const playing = () => o.run('window.sounding.size');
    if (TRACKS.length) assert.equal(await playing(), 1, 'no music');
    // Skip to the end of each track, and hear the next. The first began before EAR
    // could measure it, so its turn comes last, once round.
    const work = TRACKS.map((f) => path.parse(f).name).filter((t) => t.startsWith('work-')).sort();
    const NAME = `[...window.sounding].at(-1)?.src.match(/([a-z]+-\\d+)[^/]*$/)?.[1]`;
    for (const _ of work) {
      const last = work.indexOf(await o.run(NAME));
      assert.notEqual(last, -1, 'ordinary work has other music on');
      const next = work[(last + 1) % work.length];
      await o.run('(() => { const a = [...window.sounding].at(-1); window.deck = null; a.currentTime = a.duration - 0.5; })()');
      await o.until(`${next} to be heard`, () => o.run(`${NAME} === '${next}' && window.deck?.peak() > 0.01`));
      await sleep(3000); // the old one is let go once it has faded
      assert.equal(await playing(), 1, 'two tracks at once');
      console.log(`  the track ends: ${next}`);
    }
    fs.writeFileSync(o.at('minimised'), '');
    await sleep(1500);
    if (TRACKS.length) assert.equal(await playing(), 0, 'the music played to nobody');
    await sleep(3000);
    await hears('the budget runs out, out of sight', [], () => stopped('frog'));
    await hears('an engine fails out of sight', ['failure'], () => failure(2));
    fs.rmSync(o.at('minimised'));
    await sleep(1500);
    if (TRACKS.length) assert.equal(await playing(), 1, 'the music never came back');

    await mute(); await sound('off');
    await o.shot('muted');
    if (TRACKS.length) assert.equal(await playing(), 0, 'the mute left the music on');
    await sleep(4000);
    await hears('muted', [], () => failure(3), { clicks: true });
    await mute(); await sound('on');
    assert.equal(JSON.parse(fs.readFileSync(o.at('user', 'data', 'config.json'), 'utf8')).sound.effects, listen ? 0.7 : 0.01, 'the mute lost the volumes');
    if (!TRACKS.length) assert.equal(await playing(), 0);

    // The settings: a mute and a slider each for everything, the effects and the music.
    const saved = () => JSON.parse(fs.readFileSync(o.at('user', 'data', 'config.json'), 'utf8')).sound;
    const row = (of) => `document.querySelector('[data-volume=${of}]')`;
    const muteRow = async (of, muted) => {
      await o.run(`${row(of)}.querySelector('button').click()`);
      await o.until(`${of} to be ${muted ? 'muted' : 'heard'}`, () => o.run(`${row(of)}.querySelector('button').dataset.muted === '${muted}'`));
    };
    const slide = (of, to) => o.run(`(() => { const e = ${row(of)}.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '${to}'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const before = saved();
    await o.run(`window.dispatchEvent(new CustomEvent('cth:open-settings'))`);
    await o.until('the sound settings', () => o.run(`!!${row('master')}`));
    await o.run(`${row('effects')}.scrollIntoView({ block: 'center' })`);
    await muteRow('music', true);
    await sleep(500);
    if (TRACKS.length) assert.equal(await playing(), 0, 'the music mute left it on');
    await o.shot('music-muted');
    await hears('a click with the music muted', ['click'], () => muteRow('music', false), { clicks: true, wait: 400 });
    await sleep(500);
    if (TRACKS.length) assert.equal(await playing(), 1, 'the music never came back from its mute');
    await muteRow('effects', true);
    // The last failure that was heard is long past, so only the mute can stop this one.
    await hears('effects muted', [], () => failure(4), { clicks: true });
    await muteRow('effects', false);
    await muteRow('master', true); await sound('off');
    await o.shot('all-muted');
    await mute(); await sound('on');
    assert.equal(await o.run(`${row('master')}.querySelector('button').dataset.muted`), 'false', 'the title bar and the settings disagree');
    assert.deepEqual([saved().music, saved().effects], [before.music, before.effects], 'a mute lost a volume');
    // A slider and a mute, one straight after the other: neither undoes the other.
    await slide('master', 50);
    await muteRow('music', true);
    await o.until('both to be saved', async () => saved().master === 0.5 && saved().musicMuted === true);
    await slide('music', 0);
    await o.until('moving the slider to unmute it', async () => saved().music === 0 && saved().musicMuted === false);
    await o.shot('settings');
    console.log('  the settings: every mute and slider');
    assert.deepEqual(o.errors, []);
    assert.ok(!/\[sound\]/.test(o.log()), 'a sound failed to load');
  } catch (error) {
    await o.shot('failed').catch(() => {});
    throw Object.assign(error, { log: o.log });
  } finally { await o.close(); }
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  try {
    await Promise.all([firstRun(), cues()]);
    console.log(`Every cue was heard (${code}${TRACKS.length ? '' : ', with no music files'}). Pictures: ${OUT}`);
  } catch (error) {
    console.error(`${error.stack}\n--- app log ---\n${(error.log?.() ?? '').slice(-3000)}`);
    process.exitCode = 1;
  }
  process.exit();
})();
