'use strict';
// The app is killed in the middle of two jobs, and started again.
//
//   npm run build && node tools/demo-stopped.cjs [ja|en]
//
// Fails if anybody goes on before you say so, or is told twice. This script
// plays the agents (demo-office.cjs). The pictures go in out/stopped.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');

const code = process.argv[2] ?? 'ja';
const text = words(code);
const OUT = path.join(ROOT, 'out', 'stopped', code);
const L = code === 'ja'
  ? { login: 'ログインページの不具合を直して', form: 'ログインフォームを直す', notes: 'リリースノートを書いて', draft: '下書きを作る' }
  : { login: 'Fix the login page', form: 'Fix the login form', notes: 'Write the release notes', draft: 'Draft the notes' };

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const setup = { code, out: OUT, seconds: 60, config: { autoUpdate: false } };
  let o;
  try {
    o = await office(setup);
    for (const [words, to, subject, job] of [[L.login, 'pig', L.form, 'job-1'], [L.notes, 'frog', L.draft, 'job-2']]) {
      await o.hook('god', 'UserPromptSubmit', { prompt: words });
      o.mail('god', { to, act: 'request', subject, job });
      await o.reaches(job, 'assigned');
      await o.hook('god', 'Stop');
    }
    await o.wake('pig');
    await o.reaches('job-1', 'taken');
    await o.hook('pig', 'PostToolUse', { tool_name: 'Bash', tool_input: {}, tool_response: '' });
    const home = o.at();
    await o.close(true); // killed, as in a crash

    // demo-office starts the pig and the frog itself, so ask main who it would wake.
    o = await office({ ...setup, home });
    assert.deepEqual(o.jobs().map((j) => j.stopped), [['pig'], ['frog']]);
    const wakes = (id) => o.run(`window.cth.hiveWakeText('${id}')`);
    const inbox = (id) => fs.readdirSync(path.join(o.root, 'agents', id, 'inbox')).filter((f) => f.endsWith('.json')).length;
    assert.equal(inbox('frog'), 1, 'the frog still has its mail');
    assert.equal(await wakes('frog'), null, 'and it would have woken it');
    await o.until('the notice', () => o.run("!!document.querySelector('[data-stopped-notice]')"));
    await sleep(500); await o.shot('notice');
    await o.press(text.jobs.stopped.see);
    await o.until('both jobs', () => o.run("document.querySelectorAll('[data-stopped]').length === 2"));
    await sleep(500); await o.shot('jobs');

    const goOn = (job) => o.run(`document.querySelector('[data-stopped="${job}"] button').click()`);
    await goOn('job-1');
    await o.until('the pig to be told', async () => inbox('pig') === 1);
    assert.match(await wakes('pig'), /Bash/);
    assert.equal(await wakes('frog'), null, 'the other job still waits');
    await goOn('job-2');
    await o.until('the frog to be let go', () => wakes('frog'));
    await sleep(1000);
    assert.deepEqual([inbox('pig'), inbox('frog')], [1, 1], 'somebody was told twice');
    assert.equal(await o.run("document.querySelectorAll('[data-stopped], [data-stopped-notice]').length"), 0);
    await o.shot('going-on');
    assert.deepEqual(o.kinds('job-1'), ['requested', 'assigned', 'taken', 'stopped', 'continued']);
    assert.deepEqual(o.errors, []);
    console.log(`Cut off and going on (${code}). Pictures: ${OUT}`);
  } catch (error) {
    await o?.shot('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${o?.log().slice(-1500)}`);
    process.exitCode = 1;
  }
  await o?.close();
  process.exit();
})();
