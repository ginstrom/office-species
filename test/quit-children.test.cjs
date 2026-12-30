'use strict';
// The app exits only once node-pty has reported every agent's exit (#52): it
// waits for a child that lives, and aborts on a report that comes too late.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

// A terminal over a real process, whose exit is reported `late` ms after it.
let script = '', late = 0;
const ptyPath = require.resolve('node-pty');
require.cache[ptyPath] = {
  id: ptyPath, filename: ptyPath, loaded: true,
  exports: {
    spawn() {
      const child = spawn('sh', ['-c', script], { detached: true, stdio: 'ignore' });
      const wait = late;
      return {
        pid: child.pid, cols: 80, rows: 24,
        onData: () => {}, destroy: () => {},
        kill: () => process.kill(child.pid, 'SIGHUP'),
        onExit: (cb) => child.on('exit', () => setTimeout(() => { reported.push(child.pid); cb({ exitCode: 0 }); }, wait))
      };
    }
  }
};
const reported = [];
const { PtyManager } = loadTs('src/main/pty.ts');
const opts = { skip: process.platform === 'win32' };

async function start(what, wait = 0) {
  script = what; late = wait;
  const pty = new PtyManager();
  const result = pty.spawn({ id: 'a', cwd: process.cwd(), command: process.execPath, args: [], cols: 80, rows: 24 }, null);
  assert.ok(result.ok, result.error);
  const { pid } = pty.list()[0];
  await new Promise((r) => setTimeout(r, 200)); // the trap is set
  return { pty, pid };
}
const timed = async (f) => { const from = Date.now(); await f(); return Date.now() - from; };

test('one that ignores the hang-up is ended after the grace', opts, async () => {
  const { pty, pid } = await start('trap "" HUP; sleep 60 & wait');
  pty.killAll();
  assert.ok(await timed(() => pty.endChildren(400)) >= 400);
  assert.ok(reported.includes(pid));
});

test('it waits for the report of an exit, not only for the process to go', opts, async () => {
  const { pty, pid } = await start('exec sleep 60', 500);
  pty.killAll();
  const took = await timed(() => pty.endChildren(20_000));
  assert.ok(reported.includes(pid));
  assert.ok(took < 10_000, 'and no longer than that');
});

test('it waits for one closed by itself just before', opts, async () => {
  const { pty, pid } = await start('exec sleep 60', 500);
  pty.kill('a');
  await pty.endChildren(20_000);
  assert.ok(reported.includes(pid));
});

test('nobody is started once the app is leaving', opts, async () => {
  const { pty } = await start('exec sleep 60');
  pty.killAll();
  assert.equal(pty.spawn({ id: 'b', cwd: process.cwd(), command: process.execPath, args: [], cols: 80, rows: 24 }, null).ok, false);
  await pty.endChildren(20_000);
});

test('without killAll, everybody is asked to go first', opts, async () => {
  const { pty, pid } = await start('trap "exit 0" HUP; sleep 60 & wait');
  assert.ok(await timed(() => pty.endChildren(20_000)) < 10_000);
  assert.ok(reported.includes(pid));
});
