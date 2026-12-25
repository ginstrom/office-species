'use strict';
// The bear, the pig, two desks and the copier, in the real app with no live agent.
//
//   npm run build && node tools/demo-corner.cjs          in Japanese
//   node tools/demo-corner.cjs en                        in English
//   node tools/demo-corner.cjs ja --still                with motion reduced
//   node tools/demo-corner.cjs ja --chatter              wait for a mutter (a minute or so)
//   node tools/demo-corner.cjs ja --listen               out loud
//
// Fails if a picture doesn't show, a line that's on screen isn't the one spoken, or the copier jams with nothing wrong. The
// pictures go in out/corner: look at them, since a test can't tell if it's funny.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office, notices } = require('./demo-office.cjs');

const options = process.argv.slice(2);
const code = options.find((o) => !o.startsWith('--')) ?? 'ja';
const still = options.includes('--still');
const chatter = options.includes('--chatter');
const listen = options.includes('--listen');
const text = words(code);
const OUT = path.join(ROOT, 'out', 'corner', still ? `${code}-still` : chatter ? `${code}-chatter` : code);
const LINES = code === 'ja'
  ? { job: 'TPS報告書の表紙を直して', piece: '表紙を付け直す', done: '付け直しました', all: '新しい表紙になりました' }
  : { job: 'Fix the cover sheet on the TPS reports', piece: 'Redo the cover sheet', done: 'Redone', all: 'The reports have the new cover sheet' };

/** Where in the effects file each animal's few notes are, for a line with no recording. */
const NOTES = Object.entries(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/sfx/office.json'), 'utf8')).spritemap).filter(([name]) => name.startsWith('office.say.')).map(([, s]) => s.start);
/** Note which recordings are asked for, by name, and how often somebody spoke in notes. */
const EAR = `(() => { window.spoken = []; window.notes = 0; const start = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function (when, from, length) { if (${JSON.stringify(NOTES)}.some((n) => Math.abs(n - from) < 0.001)) window.notes++; return start.call(this, when, from, length); }; const real = window.fetch; window.fetch = (url, ...more) => { const m = String(url).match(/([^/]+-\\d+)-.{8}\\.opus$/); if (m) window.spoken.push(m[1]); return real(url, ...more); }; })()`;
const flavor = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8'));
const lineOf = (take) => [flavor.chatter, flavor.work].flatMap((p) => Object.values(p).flatMap((s) => Object.values(s).flat())).find((l) => take.startsWith(`${l.id}-`));

/** Leave them at their desks until one of them says something. */
async function mutter(o) {
  await sleep(4000);
  // The shortest wait there is, instead of a random one.
  await o.run(`(async () => { const real = Math.random; const sound = { on: true, effects: ${listen ? 0.7 : 0.01} }; await window.cth.updateConfig({ sound: { ...sound, chatter: 'off' } }); await new Promise((r) => setTimeout(r, 1500)); Math.random = () => 0; await window.cth.updateConfig({ sound: { ...sound, chatter: 'often' } }); await new Promise((r) => setTimeout(r, 1500)); Math.random = real; window.spoken.length = 0; })()`);
  const [take] = await o.until('somebody to mutter', async () => { const said = await o.run('window.spoken'); return said.length && said; });
  await sleep(500);
  await o.shot('mutter');
  assert.match(take, /\.(desk|any)\./);
  console.log(`  ${take}: ${lineOf(take).text}`);
}

async function play(o) {
  const pictured = () => o.run("!!document.querySelector('.cth-cutin canvas[height=\"34\"]')");
  /** The cut-in, a few moments into it. */
  const act = async (name, ...at) => {
    await o.until(`${name}'s picture`, pictured);
    let t = 0;
    for (const [i, ms] of at.entries()) { await sleep(ms - t); t = ms; await o.shot(at.length > 1 ? `${name}-${i + 1}` : name); }
    await o.until(`${name} to end`, async () => !(await pictured()));
    if (name === 'pig-finishes') { await sleep(1200); await o.shot('copier-prints'); }
    // Nobody speaks right after somebody else, and the bear starts late and takes his time.
    await sleep(name === 'bear-hands-out' ? 9000 : 5000);
  };
  await sleep(3000);
  await o.shot('desks');
  await o.hook('god', 'UserPromptSubmit', { prompt: LINES.job });
  o.mail('god', { to: 'pig', act: 'request', subject: LINES.piece, job: 'job-1' });
  await o.reaches('job-1', 'assigned');
  await act('bear-hands-out', 700);
  await o.wake('pig');
  await o.reaches('job-1', 'taken');
  await act('pig-stamps', 250, 1500);
  await o.hook('pig', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'cover.md' } });
  await sleep(9000);
  await o.shot('pig-at-his-desk');
  o.mail('pig', { to: 'god', act: 'done', subject: LINES.done });
  await o.reaches('job-1', 'finished');
  await act('pig-finishes', 900);
  o.mail('god', { to: 'human', act: 'done', job: 'job-1', subject: LINES.all });
  await o.reaches('job-1', 'delivered');
  await act('bear-delivers', 900);

  const cutIns = await o.run('window.lines');
  await sleep(6000);
  fs.writeFileSync(o.at('notice.json'), JSON.stringify(['hive:degraded', { agentId: 'pig', name: 'pig', reason: 'demo', message: 'demo' }]));
  await o.until('the notice', () => o.run("!!document.querySelector('[role=alert]')"));
  await sleep(1200);
  await o.shot('copier-jams');
  await o.run(`document.querySelector('[role=alert] button[aria-label=${JSON.stringify(text.toast.dismiss)}]').click()`);
  await sleep(1000);
  await o.shot('copier-mended');
  const spoken = await o.run('window.spoken');
  for (const take of spoken) console.log(`  ${take}: ${lineOf(take).text}`);
  const voiced = fs.existsSync(path.join(ROOT, 'src/locales', code, 'voice'));
  if (!voiced) assert.deepEqual(spoken, []);
  else {
    // What's said at a cut-in is what's written there, in order. One can be missing
    // for each bit of small talk, because somebody in the break room had the floor.
    // Some small talk has no recording, and is only a few notes.
    const smallTalk = await o.run('window.notes') + spoken.filter((s) => /\.(any|desk|coffee|table|basement)\./.test(s)).length;
    console.log(`  small talk: ${smallTalk}`);
    const said = spoken.map(lineOf).filter((l) => /\.(please|handout|pickup|finish|deliver)/.test(l.id)).map((l) => l.text);
    assert.ok(said.length >= cutIns.length - smallTalk, `said ${said.length} of ${cutIns.length} lines, with ${smallTalk} of small talk`);
    let from = 0;
    for (const text of said) { from = cutIns.indexOf(text, from) + 1; assert.ok(from > 0, `said, and not on screen: ${text}`); }
    // The same goes for the jam.
    if (!smallTalk) assert.match(spoken.at(-1), /\.jam\./);
  }
  assert.deepEqual(o.errors, []);
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let o;
  try {
    o = await office({ code, out: OUT, still, seconds: chatter ? 300 : 100, watch: notices, workers: ['pig'], config: { sound: { on: true, chatter: 'often', effects: listen ? 0.7 : 0.01, music: 0.4 } },
      onPage: `${EAR}; window.lines = []; { const seen = new WeakSet(); new MutationObserver(() => { for (const e of document.querySelectorAll('.cth-cutin-line')) if (!seen.has(e)) { seen.add(e); window.lines.push(e.textContent); } }).observe(document.body, { childList: true, subtree: true }); }` });
    await (chatter ? mutter : play)(o);
    console.log(`The corner (${path.basename(OUT)}). Pictures: ${OUT}`);
  } catch (error) {
    await o?.shot?.('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${(o?.log() ?? error.log ?? '').slice(-3000)}`);
    process.exitCode = 1;
  }
  await o?.close();
  process.exit();
})();
