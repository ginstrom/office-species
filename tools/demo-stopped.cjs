'use strict';
// The app is killed in the middle of three jobs, and started again.
//
//   npm run build && node tools/demo-stopped.cjs [ja|en]
//   node tools/demo-stopped.cjs ja --refused      the CLI won't open a session it has
//
// Fails if anybody goes on before you say so, is told twice, or gets a new session
// or a changed folder without you being asked. This script
// plays the agents (demo-office.cjs). The pictures go in out/stopped.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');

const code = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'ja';
const refused = process.argv.includes('--refused');
const text = words(code);
const OUT = path.join(ROOT, 'out', 'stopped', refused ? `${code}-refused` : code);
const L = code === 'ja'
  ? { login: 'ログインページの不具合を直して', form: 'ログインフォームを直す', notes: 'リリースノートを書いて', draft: '下書きを作る', safari: 'Safariで確認して', test: 'Safariで試す' }
  : { login: 'Fix the login page', form: 'Fix the login form', notes: 'Write the release notes', draft: 'Draft the notes', safari: 'Check it in Safari', test: 'Try it in Safari' };

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const setup = { code, out: OUT, seconds: 75, workers: ['pig', 'frog', 'colt'], config: { autoUpdate: false } };
  let o;
  try {
    o = await office(setup);
    const work = o.at('office');
    const git = (...args) => execFileSync('git', ['-C', work, '-c', 'user.name=demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', ...args]);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'one');
    for (const [words, to, subject, job] of [[L.login, 'pig', L.form, 'job-1'], [L.notes, 'frog', L.draft, 'job-2'], [L.safari, 'colt', L.test, 'job-3']]) {
      await o.hook('god', 'UserPromptSubmit', { prompt: words });
      o.mail('god', { to, act: 'request', subject, job });
      await o.reaches(job, 'assigned');
      await o.hook('god', 'Stop');
    }
    await o.wake('pig');
    await o.reaches('job-1', 'taken');
    await o.hook('pig', 'PostToolUse', { tool_name: 'Bash', tool_input: {}, tool_response: '' });
    await o.wake('colt');
    await o.reaches('job-3', 'taken');
    await o.hook('colt', 'PostToolUse', { tool_name: 'Read', tool_input: {}, tool_response: '' });
    // The colt's CLI kept its conversation. The pig's is lost.
    const kept = o.at('.claude', 'projects', 'demo');
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, 'demo-colt.jsonl'), `${JSON.stringify({ type: 'user', sessionId: 'demo-colt', cwd: work, message: { role: 'user', content: 'hi' } })}\n`);
    const home = o.at();
    await o.close(true); // killed, as in a crash

    git('commit', '-q', '--allow-empty', '-m', 'somebody else was here');
    // Nobody is started for them this time: they're asleep until the app wakes them.
    o = await office({ ...setup, workers: [], home });
    assert.deepEqual(o.jobs().map((j) => j.stopped), [['pig'], ['frog'], ['colt']]);
    const up = () => o.run('window.cth.listPtys().then((l) => l.map((p) => p.id).sort().join())');
    const wakes = (id) => o.run(`window.cth.hiveWakeText('${id}')`);
    const inbox = (id) => fs.readdirSync(path.join(o.root, 'agents', id, 'inbox')).filter((f) => f.endsWith('.json')).length;
    assert.equal(inbox('frog'), 1, 'the frog still has its mail');
    assert.equal(await wakes('frog'), null, 'and it would have woken it');
    await o.until('the notice', () => o.run("!!document.querySelector('[data-stopped-notice]')"));
    await sleep(500); await o.shot('notice');
    // A person can't click until everybody has clocked in.
    await o.until('everybody to clock in', async () => !(await o.run(`document.body.textContent.includes(${JSON.stringify(text.shell.clockingIn)})`)));
    await o.press(text.jobs.stopped.see);
    await o.until('every job', () => o.run("document.querySelectorAll('[data-stopped]').length === 3"));
    await sleep(500); await o.shot('jobs');
    // What the app queues for the frog can't start it either.
    assert.equal((await o.run("window.cth.wakeAgent('frog')")).ok, false);
    assert.equal(await up(), 'pty-god', 'somebody woke up too soon');

    const goOn = (job) => o.run(`document.querySelector('[data-go-on="${job}"]').click()`);
    const problem = (job, kind) => o.until(`${job}'s ${kind}`, () => o.run(`!!document.querySelector('[data-stopped="${job}"] [data-problem="${kind}"]')`));
    // Somebody has committed since, and then the pig's session can't be found.
    await goOn('job-1');
    await problem('job-1', 'changed');
    await o.shot('changed');
    assert.equal(await up(), 'pty-god', 'the pig started in a changed folder');
    git('reset', '-q', '--hard', 'HEAD~1');
    await goOn('job-1');
    await problem('job-1', 'session');
    await sleep(300); await o.shot('session');
    assert.equal(await up(), 'pty-god', 'the pig got a new session without anybody being asked');
    assert.equal(inbox('pig'), 0);
    await o.run('window.confirm = () => true');
    await o.press(text.jobs.stopped.fresh);
    await o.until('the pig to be told', async () => inbox('pig') === 1);
    assert.match(await wakes('pig'), /Bash[\s\S]*new session/);
    assert.equal(await up(), 'pty-god,pty-pig');
    assert.equal(await wakes('frog'), null, 'the other job still waits');
    if (refused) {
      // The colt's CLI starts, then won't open the session. Its work waits again, and nothing new starts.
      fs.writeFileSync(o.at('refuse'), '');
      await goOn('job-3');
      await o.until('the refusal', async () => o.kinds('job-3').filter((k) => k === 'stopped').length === 2);
      await sleep(3000);
      assert.equal(await up(), 'pty-god,pty-pig', 'the colt got a new session without anybody being asked');
      assert.equal(await wakes('colt'), null);
      await goOn('job-3');
      await problem('job-3', 'session');
      assert.equal(await up(), 'pty-god,pty-pig');
      assert.deepEqual(o.errors, []);
      console.log(`Refused, and waiting (${code}).`);
      await o.close();
      process.exit();
    }
    // The colt goes on with the session it had.
    await goOn('job-3');
    await o.until('the colt to be told', async () => inbox('colt') === 1);
    assert.doesNotMatch(await wakes('colt'), /new session/);
    await o.until('its session', async () => fs.existsSync(o.at('resumed')));
    assert.equal(fs.readFileSync(o.at('resumed'), 'utf8'), 'demo-colt\n', 'the sessions that were opened again');
    await goOn('job-2');
    await o.until('the frog to be let go', () => wakes('frog'));
    await sleep(1000);
    assert.deepEqual([inbox('pig'), inbox('frog'), inbox('colt')], [1, 1, 1], 'somebody was told twice');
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
