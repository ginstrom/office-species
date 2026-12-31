'use strict';
// The app is killed in the middle of four jobs, and started again.
//
//   npm run build && node tools/demo-stopped.cjs [ja|en]
//   node tools/demo-stopped.cjs ja --refused      the CLI won't open a session it has
//   node tools/demo-stopped.cjs en --mail=close   the bear cut off, then asked for more, and the old job closed
//   node tools/demo-stopped.cjs en --mail=typed   the same, and the person types to the bear instead
//
// Fails if anybody goes on before you say so, is told twice, or gets a new session
// or a changed folder without you being asked, or if a command the first one had
// running is still there. The colt has two jobs, and going on with one lets it
// work on that one only. This script
// plays the agents (demo-office.cjs). The pictures go in out/stopped.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');
const loadTs = require('../test/load-ts.cjs');
const { inboxNudgeText } = loadTs('src/shared/hiveNudge.ts');

const code = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'ja';
const refused = process.argv.includes('--refused');
const text = words(code);
const OUT = path.join(ROOT, 'out', 'stopped', refused ? `${code}-refused` : code);
const L = code === 'ja'
  ? { login: 'ログインページの不具合を直して', form: 'ログインフォームを直す', notes: 'リリースノートを書いて', draft: '下書きを作る', safari: 'Safariで確認して', test: 'Safariで試す', phone: '携帯でも確認して', small: '携帯で試す' }
  : { login: 'Fix the login page', form: 'Fix the login form', notes: 'Write the release notes', draft: 'Draft the notes', safari: 'Check it in Safari', test: 'Try it in Safari', phone: 'Check it on a phone', small: 'Try it on a phone' };

/** The bear stopped mid-turn on one job, then asked for another: it is typed to nobody until the first is over. */
async function held(route) {
  const out = path.join(ROOT, 'out', 'stopped', `${code}-${route}`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const [OLD, NEW] = ['Fix the login page', 'Buy more milk'];
  // A stand-in shows no prompt for the submitter to type at, so what the window hands to it is noted and taken.
  const setup = {
    code, out, workers: [], seconds: 150, config: { autoUpdate: false },
    watch: (at) => `
      const { ipcMain } = require('electron');
      const handle = ipcMain.handle.bind(ipcMain);
      ipcMain.handle = (channel, fn) => handle(channel, channel !== 'pty:submit' ? fn : (_e, ...args) => {
        require('node:fs').appendFileSync(${JSON.stringify(at('typed-god'))}, JSON.stringify(args) + '\\n');
        return { outcome: 'submitted', ms: 1 };
      });`
  };
  let o;
  try {
    const typed = () => { try { return fs.readFileSync(o.at('typed-god'), 'utf8'); } catch { return ''; } };
    const ask = (words) => o.run(`window.cth.hiveSend({ to: 'god', act: 'request', subject: 'Task', body: ${JSON.stringify(words)} }, 'human').then((r) => r.ok)`);
    o = await office(setup);
    await ask(OLD);
    await o.until('the first wake', async () => typed().includes(OLD));
    const inbox = path.join(o.root, 'agents', 'god', 'inbox');
    const letters = fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(inbox, f), 'utf8')));
    await o.hook('god', 'UserPromptSubmit', { prompt: inboxNudgeText(letters, inbox, {}) });
    const home = o.at();
    await o.close(true); // killed in the middle of the turn
    fs.rmSync(path.join(home, 'typed-god'));

    o = await office({ ...setup, home });
    assert.deepEqual(o.jobs().map((j) => j.stopped), [['god']]);
    await ask(NEW);
    await o.until('the new job', async () => o.jobs().length === 2);
    await sleep(14_000);
    assert.ok(!typed().includes(NEW), 'the bear was woken while the first job was cut off');
    await o.shot('held');
    await o.until('the desktop to say so', async () => { await o.press(words(code).commandCenter.tabs.jobs); return o.run("!!document.querySelector('[data-held-notice]')"); });
    await sleep(500); await o.shot('said');
    if (route === 'close') {
      assert.equal(await o.run("window.cth.jobsDismiss('job-1')"), true);
    } else {
      await o.run("window.cth.writePty('pty-god', 'carry on\\r', true)");
      await sleep(500);
      await o.hook('god', 'UserPromptSubmit', { prompt: 'carry on' });
      await o.until('the first job to be let go', async () => !o.jobs()[0].stopped);
      await o.hook('god', 'Stop');
    }
    await o.until('the new job to reach the bear', async () => typed().includes(NEW));
    if (route === 'close') assert.ok(!typed().includes(OLD), 'the closed job\'s request was typed again');
    await o.until('nothing left to say', () => o.run("!document.querySelector('[data-held-notice]')"));
    assert.deepEqual(o.errors, []);
    console.log(`Held mail delivered after ${route} (${code}). Pictures: ${out}`);
  } catch (error) {
    await o?.shot('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${o?.log().slice(-1500)}`);
    process.exitCode = 1;
  }
  await o?.close();
  process.exit();
}

(async () => {
  const route = ['close', 'typed'].find((r) => process.argv.includes(`--mail=${r}`));
  if (route) return held(route);
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const setup = { code, out: OUT, seconds: 90, workers: ['pig', 'frog', 'colt'], config: { autoUpdate: false } };
  let o;
  try {
    // The pig has a command running, in a process group of its own as Codex's are.
    const command = (at) => {
      fs.writeFileSync(at('command-pig'), `#!${process.execPath}
const c = require('node:child_process').spawn('/bin/sh', ['-c', 'sleep 300; echo late > "$HOME/late"'], { detached: true, stdio: 'ignore' });
require('node:fs').writeFileSync(process.env.HOME + '/shell', String(c.pid)); setInterval(() => {}, 1000);`, { mode: 0o755 });
      return '';
    };
    o = await office({ ...setup, watch: command });
    const work = o.at('office');
    const git = (...args) => execFileSync('git', ['-C', work, '-c', 'user.name=demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', ...args]);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'one');
    for (const [words, to, subject, job] of [[L.login, 'pig', L.form, 'job-1'], [L.notes, 'frog', L.draft, 'job-2'], [L.safari, 'colt', L.test, 'job-3'], [L.phone, 'colt', L.small, 'job-4']]) {
      await o.hook('god', 'UserPromptSubmit', { prompt: words });
      o.mail('god', { to, act: 'request', subject, job });
      await o.reaches(job, 'assigned');
      await o.hook('god', 'Stop');
    }
    await o.wake('pig');
    await o.hook('pig', 'PreToolUse', { tool_name: 'Bash', tool_input: {} });
    const shell = Number(fs.readFileSync(o.at('shell'), 'utf8'));
    const there = () => { try { process.kill(shell, 0); return true; } catch { return false; } };
    await o.until('its command to be noted', async () => fs.readFileSync(o.at('user', 'data', 'agent-commands.json'), 'utf8').includes(`"pid":${shell},`));
    await o.reaches('job-1', 'taken');
    await o.hook('pig', 'PostToolUse', { tool_name: 'Bash', tool_input: {}, tool_response: '' });
    await o.wake('colt');
    await o.reaches('job-3', 'taken');
    await o.reaches('job-4', 'taken');
    await o.hook('colt', 'PostToolUse', { tool_name: 'Read', tool_input: {}, tool_response: '' });
    // The colt's CLI kept its conversation. The pig's is lost.
    const kept = o.at('.claude', 'projects', 'demo');
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, 'demo-colt.jsonl'), `${JSON.stringify({ type: 'user', sessionId: 'demo-colt', cwd: work, message: { role: 'user', content: 'hi' } })}\n`);
    const home = o.at();
    await o.close(true); // killed, as in a crash
    assert.equal(there(), true, 'the command went with the app, so this shows nothing');
    fs.rmSync(path.join(home, 'command-pig'));

    git('commit', '-q', '--allow-empty', '-m', 'somebody else was here');
    // Nobody is started for them this time: they're asleep until the app wakes them.
    o = await office({ ...setup, workers: [], home });
    assert.deepEqual(o.jobs().map((j) => j.stopped), [['pig'], ['frog'], ['colt'], ['colt']]);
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
    await o.until('every job', () => o.run("document.querySelectorAll('[data-stopped]').length === 4"));
    await sleep(500); await o.shot('jobs');
    assert.equal(there(), false, 'the command of the first pig is still running');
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
    // Waking it yourself asks the same, and isn't a way around it.
    const woken = await o.run("window.cth.wakeAgent('pig', true)");
    assert.deepEqual([woken.ok, woken.problem.kind], [false, 'session']);
    assert.equal(await up(), 'pty-god', 'Wake gave the pig a new session without anybody being asked');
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
      // Waking it says why nothing starts. Then you say to start over, and it's told that it did.
      const colt = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8')).cast.colt.name;
      await o.until('its card', () => o.run(`(() => { const c = [...document.querySelectorAll('[data-agent-strip-card]')].find((e) => e.dataset.agentStripCard === ${JSON.stringify(colt)}); c?.click(); return !!c; })()`));
      await o.until('its Wake button', () => o.run("(() => { const b = document.querySelector('[data-agent-wake]'); b?.click(); return !!b; })()"));
      await o.until('why it is still asleep', () => o.run("!!document.querySelector('[data-wake-problem=session]')"));
      await sleep(300); await o.shot('wake');
      assert.equal(await up(), 'pty-god,pty-pig', 'Wake gave the colt a new session without anybody being asked');
      await o.until('its Start a new session button', () => o.run("(() => { const b = document.querySelector('[data-wake-problem] button'); b?.click(); return !!b; })()"));
      await o.until('the colt', async () => (await up()) === 'pty-colt,pty-god,pty-pig');
      assert.equal(await wakes('colt'), null, 'its work still waits');
      // What it was told before the session was refused is still there, so this is the second.
      await o.run("document.querySelector('[data-agent-strip-card]').click()");
      await o.until('the jobs again', async () => { await o.press(text.commandCenter.tabs.jobs); return o.run("!!document.querySelector('[data-go-on=job-3]')"); });
      await goOn('job-3');
      await o.until('the colt to be told', async () => inbox('colt') === 2);
      assert.match(await wakes('colt'), /new session/);
      assert.deepEqual(o.errors, []);
      console.log(`Refused, and waiting (${code}).`);
      await o.close();
      process.exit();
    }
    // The colt goes on with the session it had.
    await goOn('job-3');
    await o.until('the colt to be told', async () => inbox('colt') === 1);
    assert.doesNotMatch(await wakes('colt'), /new session/);
    // It can get on with this one, and is told to leave the other.
    assert.match(await wakes('colt'), /job-3[\s\S]*cut off on job-4/);
    assert.deepEqual(o.jobs().find((j) => j.id === 'job-4').stopped, ['colt']);
    await goOn('job-4');
    await o.until('the other one', async () => inbox('colt') === 2);
    await o.until('its session', async () => fs.existsSync(o.at('resumed')));
    assert.equal(fs.readFileSync(o.at('resumed'), 'utf8'), 'demo-colt\n', 'the sessions that were opened again');
    await goOn('job-2');
    await o.until('the frog to be let go', () => wakes('frog'));
    await sleep(1000);
    assert.deepEqual([inbox('pig'), inbox('frog'), inbox('colt')], [1, 1, 2], 'somebody was told twice');
    assert.equal(await o.run("document.querySelectorAll('[data-stopped], [data-stopped-notice]').length"), 0);
    await o.shot('going-on');
    assert.deepEqual(o.kinds('job-1'), ['requested', 'assigned', 'taken', 'stopped', 'continued']);
    assert.deepEqual(o.errors, []);
    console.log(`Cut off and going on (${code}). Pictures: ${OUT}`);
  } catch (error) {
    await o?.shot('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${o?.log().slice(-1500)}`);
    try { console.error('TYPED', JSON.stringify(fs.readFileSync(o.at('typed-god'),'utf8').slice(-600)), fs.readdirSync(o.at()).join()); console.error(await o.run('JSON.stringify(window.cth && 1)')); } catch (e) { console.error(e.message); }
    process.exitCode = 1;
  }
  await o?.close();
  process.exit();
})();
