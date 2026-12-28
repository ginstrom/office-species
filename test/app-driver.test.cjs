'use strict';

/**
 * The demos' app is in a process group of its own, so it outlives a script that
 * ends without closing it unless the driver stops it (tools/app-driver.cjs).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DRIVER = path.join(__dirname, '../tools/app-driver.cjs');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function eventually(probe) {
  for (let i = 0; i < 100; i++) {
    const value = probe();
    if (value) return value;
    await sleep(50);
  }
  return probe();
}

/** A script that launches the app, does `first`, and `then` once the app runs.
 *  A script that sends 'ready' is sent SIGTERM. */
async function scripted(t, { first = '', then }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md app driver '));
    const pidFile = path.join(dir, 'pid');
    let pid;
    t.after(() => {
      if (pid && alive(pid)) process.kill(-pid, 'SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    });
    // A stand-in for Electron that says who it is and waits.
    const app = path.join(dir, 'app');
    fs.writeFileSync(app, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 60\n`, { mode: 0o755 });
    const script = `
      const electron = require.resolve('electron', { paths: [${JSON.stringify(path.dirname(DRIVER))}] });
      require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: ${JSON.stringify(app)} };
      require(${JSON.stringify(DRIVER)}).launch({ home: ${JSON.stringify(path.join(dir, 'home'))} }).catch(() => {});
      ${first}
      const fs = require('node:fs');
      const wait = setInterval(() => { if (fs.existsSync(${JSON.stringify(pidFile)}) && fs.readFileSync(${JSON.stringify(pidFile)}, 'utf8').endsWith('\\n')) { clearInterval(wait); ${then}; } }, 20);
    `;
    const driver = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    t.after(() => driver.kill('SIGKILL'));
    if (then.includes('send')) driver.on('message', () => driver.kill('SIGTERM'));
    const code = await new Promise((resolve) => { driver.on('exit', resolve); });
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(await eventually(() => !alive(pid)), `the app (${pid}) is still running`);
    return { code, dir };
}

for (const [how, then] of [['ends without closing it', 'process.exit(1)'], ['is stopped by a signal', "process.send('ready')"]]) {
  test(`an app is stopped when its script ${how}`, { skip: process.platform === 'win32' }, async (t) => { await scripted(t, { then }); });
}

test('a script with its own signal handler gets to finish, and then the app is stopped', { skip: process.platform === 'win32' }, async (t) => {
  // It cleans up over a while, as agent-cost.cjs does before it leaves.
  const first = `process.once('SIGTERM', () => setTimeout(() => process.exit(7), 200));`;
  const { code } = await scripted(t, { first, then: "process.send('ready')" });
  assert.equal(code, 7);
});
