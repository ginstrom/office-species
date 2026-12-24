'use strict';
// The bear, the pig, two desks and the copier, in the real app with no live agent.
//
//   npm run build && node tools/demo-corner.cjs          in Japanese
//   node tools/demo-corner.cjs en                        in English
//   node tools/demo-corner.cjs ja --still                with motion reduced
//
// Fails if a picture doesn't show, or the copier jams with nothing wrong. The
// pictures go in out/corner: look at them, since a test can't tell if it's funny.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office, notices } = require('./demo-office.cjs');

const options = process.argv.slice(2);
const code = options.find((o) => !o.startsWith('--')) ?? 'ja';
const still = options.includes('--still');
const text = words(code);
const OUT = path.join(ROOT, 'out', 'corner', still ? `${code}-still` : code);
const LINES = code === 'ja'
  ? { job: 'TPS報告書の表紙を直して', piece: '表紙を付け直す', done: '付け直しました', all: '新しい表紙になりました' }
  : { job: 'Fix the cover sheet on the TPS reports', piece: 'Redo the cover sheet', done: 'Redone', all: 'The reports have the new cover sheet' };

async function play(o) {
  const pictured = () => o.run("!!document.querySelector('.cth-cutin canvas[height=\"34\"]')");
  /** The cut-in, a few moments into it. */
  const act = async (name, ...at) => {
    await o.until(`${name}'s picture`, pictured);
    let t = 0;
    for (const [i, ms] of at.entries()) { await sleep(ms - t); t = ms; await o.shot(at.length > 1 ? `${name}-${i + 1}` : name); }
    await o.until(`${name} to end`, async () => !(await pictured()));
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

  await sleep(2000);
  fs.writeFileSync(o.at('notice.json'), JSON.stringify(['hive:degraded', { agentId: 'pig', name: 'pig', reason: 'demo', message: 'demo' }]));
  await o.until('the notice', () => o.run("!!document.querySelector('[role=alert]')"));
  await sleep(1200);
  await o.shot('copier-jams');
  await o.run(`document.querySelector('[role=alert] button[aria-label=${JSON.stringify(text.toast.dismiss)}]').click()`);
  await sleep(1000);
  await o.shot('copier-mended');
  assert.deepEqual(o.errors, []);
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let o;
  try {
    o = await office({ code, out: OUT, still, watch: notices });
    await play(o);
    console.log(`The corner (${path.basename(OUT)}). Pictures: ${OUT}`);
  } catch (error) {
    await o?.shot?.('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${(o?.log() ?? error.log ?? '').slice(-3000)}`);
    process.exitCode = 1;
  }
  await o?.close();
  process.exit();
})();
