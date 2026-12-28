'use strict';
// A long command, handed to the app with md-run, while the app is killed and
// started again. The agent that ran it gets one message. Then the same with a
// normal quit, and a command that is the agent's own child, which a quit stops
// unless it was handed over.
//
//   npm run build && node tools/demo-runs.cjs
//
// Where a hand-off doesn't survive (Linux), md-run has to wait for the end and
// print the result itself, with no message. This script plays the agents
// (demo-office.cjs), and runs the md-run that the app installed for them.

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');

const OUT = path.join(ROOT, 'out', 'runs');
const handsOff = process.platform === 'darwin';

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const setup = { code: 'en', out: OUT, seconds: 90, workers: ['pig', 'frog'], config: { autoUpdate: false } };
  let o;
  try {
    o = await office(setup);
    const home = o.at();
    const go = o.at('go');
    /** md-run as an agent's shell would run it. The app is found through the agent's .broker file. */
    const mdRun = (id, args) => {
      const child = spawn(path.join(o.own, 'bin', 'runtime', 'md-run'), args, {
        cwd: o.at('office'), stdio: ['ignore', 'pipe', 'pipe'],
        env: { HOME: home, PATH: '/usr/bin:/bin', HIVE_ROOT: o.root, AGENT_ID: id, AGENT_DIR: path.join(o.root, 'agents', id), MD_RUN_WAIT_MS: '1500' }
      });
      const run = { out: '', code: undefined };
      child.stdout.on('data', (d) => { run.out += d; });
      child.stderr.on('data', (d) => { run.out += d; });
      child.on('close', (code) => { run.code = code; });
      return run;
    };
    const messages = () => ['god', 'pig', 'frog'].flatMap((id) => ['', '.done'].flatMap((sub) => {
      const dir = path.join(o.root, 'agents', id, 'inbox', sub);
      return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith('.json'))
        .map((f) => ({ ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), owner: id }))
        .filter((m) => m.conversation?.startsWith('run-'));
    }));

    const quick = mdRun('pig', ['--', '/bin/echo', 'hello']);
    await o.until('the short run', async () => quick.code !== undefined);
    assert.equal(quick.code, 0, quick.out);
    assert.match(quick.out, /^run 1: PASSED[\s\S]*hello/);

    const long = mdRun('pig', ['--label', 'slow tests', '--', '/bin/sh', '-c', `while [ ! -f "${go}" ]; do sleep 0.2; done; echo finished`]);
    if (handsOff) {
      await o.until('the hand-off', async () => long.code !== undefined);
      assert.equal(long.code, 75, long.out);
      assert.match(long.out, /^run 2: still running after \d+ s\. This is not a result\.\n/);
    } else {
      await sleep(4000);
      assert.equal(long.code, undefined, long.out);
    }

    await o.close(true); // killed, as in a crash
    o = await office({ ...setup, workers: [], home });
    await sleep(3000);
    assert.deepEqual(messages(), [], 'told before the end');
    fs.writeFileSync(go, '');
    if (handsOff) {
      await o.until('the message', async () => messages().length > 0);
    } else {
      await o.until('the result', async () => long.code !== undefined);
      assert.equal(long.code, 0, long.out);
      assert.match(long.out, /^run 2: PASSED[\s\S]*finished/);
    }
    await sleep(4000);
    const told = messages();
    assert.equal(told.length, handsOff ? 1 : 0);
    if (handsOff) {
      assert.equal(told[0].owner, 'pig');
      assert.match(told[0].body, /run 2: PASSED, exit 0[\s\S]*slow tests[\s\S]*finished/);
      fs.writeFileSync(path.join(OUT, 'message.txt'), `${told[0].subject}\n\n${told[0].body}\n`);
    }
    assert.equal(execFileSync('git', ['-C', o.root, 'ls-files', '--cached', '--others', '--exclude-standard', '--', 'runs'], { encoding: 'utf8' }), '', 'a run is in the hive’s history');
    assert.deepEqual(o.errors, []);
    console.log(handsOff ? 'Handed over, and one message after a restart.' : 'Waited for the end, and no message.');

    if (handsOff) {
      await o.close();
      o = null;
      // The frog's stand-in runs this as a tool of its own would, so the quit
      // finds md-run under the agent.
      const command = (at) => {
        fs.writeFileSync(at('command-frog'), `#!/bin/sh
while [ ! -f "$HOME/start" ]; do sleep 0.2; done
MD_RUN_WAIT_MS=2500 "$HIVE_BIN/md-run" --label "over a quit" -- /bin/sh -c 'while [ ! -f "$HOME/go" ]; do sleep 0.2; done; echo finished' > "$HOME/quit.out" 2>&1
echo $? > "$HOME/quit.code"
`, { mode: 0o755 });
        return '';
      };
      o = await office({ ...setup, watch: command });
      const home = o.at();
      await o.hook('frog', 'PreToolUse', { tool_name: 'Bash' });
      fs.writeFileSync(o.at('start'), '');
      await o.until('the second hand-off', async () => fs.existsSync(o.at('quit.code')));
      assert.equal(fs.readFileSync(o.at('quit.code'), 'utf8').trim(), '75', fs.readFileSync(o.at('quit.out'), 'utf8'));
      const workspaces = path.join(o.root, 'runs');
      const [workspace] = fs.readdirSync(workspaces);
      const dir = path.join(workspaces, workspace, '1');
      const state = () => JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')).state;

      // A quit as a person confirms it. The call gets no answer from an app that has gone.
      o.run('window.cth.confirmClose()').catch(() => {});
      for (let i = 0; i < 100 && o.app.exitCode === null; i++) await sleep(200);
      assert.equal(o.app.exitCode, 0, 'the app didn’t quit');
      const quitAt = Date.now();
      await sleep(12_000); // the run's next beat
      assert.equal(state(), 'running', 'the quit stopped the run');
      assert.ok(fs.statSync(path.join(dir, 'beat')).mtimeMs > quitAt, 'the run went quiet at the quit');

      fs.rmSync(path.join(home, 'command-frog'));
      o = await office({ ...setup, workers: [], home });
      fs.writeFileSync(path.join(home, 'go'), '');
      await o.until('the message after a quit', async () => messages().length > 0);
      await sleep(4000);
      assert.equal(messages().length, 1);
      assert.equal(messages()[0].owner, 'frog');
      assert.match(messages()[0].body, /run 1: PASSED, exit 0[\s\S]*over a quit[\s\S]*finished/);
      assert.deepEqual(o.errors, []);
      console.log('Handed over, and one message after a quit.');
    }
  } catch (error) {
    await o?.shot('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${o?.log().slice(-1500)}`);
    process.exitCode = 1;
  }
  await o?.close();
  process.exit();
})();
