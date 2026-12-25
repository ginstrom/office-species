'use strict';
// Does a packaged app work? Starts it, and looks at it from the outside: a
// packaged app won't open a debugging port, so there are no pictures here.
//
//   node tools/check-package.cjs "dist/mac-universal/Office Species.app/Contents/MacOS/Office Species"
//
// Fails if the notices we owe aren't inside, the office doesn't open, the bear's
// terminal doesn't start, a request isn't written to the job history, or the app
// contacts upstream (R6, R9, R10).
//
// With WAYLAND_DISPLAY set, it runs on Wayland, and also fails if it doesn't connect
// to the desktop's input method. Without that, nobody can type Japanese (R4).
//
// A packaged app always opens your own office, whatever MD_USER_DATA says. So it
// gets a home folder of its own here, with a stand-in for `claude`. On a Mac it
// also runs in a sandbox that can't write to your real home or read your office's
// settings: if the other home didn't take, the check fails and nothing is touched.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('../test/load-ts.cjs');

const { shortHookSockPath, hookSockTooLong } = loadTs('src/core/hookSockPlace.ts');
const UPSTREAM = /munder|harnessmd|chaitanyagiri|posthog/i;
const REAL_HOME = os.homedir();
/** Where the app keeps its settings, in a home folder. */
const DATA = process.platform === 'darwin' ? 'Library/Application Support/office-species' : '.config/office-species';
const FENCE = `(version 1)(allow default)
(deny file-write* (subpath ${JSON.stringify(REAL_HOME)}))
(deny file-read* (subpath ${JSON.stringify(path.join(REAL_HOME, DATA))}))`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The licence files, and the lines in them that have to be there. */
const NOTICES = { 'LICENSE': 'Ryan Ginstrom', 'LICENSE-UPSTREAM': 'Chaitanya Giri', 'LICENSE-ASSETS': 'Suno', 'LICENSE-FONTS.txt': 'SIL Open Font License', 'LICENSE-FONTS-ja.txt': 'SIL Open Font License' };

function checkNotices(program) {
  const resources = [path.join(path.dirname(program), '..', 'Resources'), path.join(path.dirname(program), 'resources')].find((d) => fs.existsSync(d));
  if (!resources) throw new Error(`no resources beside ${program}`);
  for (const [name, words] of Object.entries(NOTICES)) {
    if (!fs.readFileSync(path.join(resources, name), 'utf8').includes(words)) throw new Error(`${name} doesn't mention ${words}`);
  }
  if (!/shahar061/.test(fs.readFileSync(path.join(resources, 'LICENSE-UPSTREAM'), 'utf8'))) throw new Error('LICENSE-UPSTREAM leaves out the-office');
}

async function main([program, ...before]) {
  if (!program) throw new Error('which program?');
  program = path.resolve(program); // it starts in another folder
  if (process.platform !== 'darwin' && process.platform !== 'linux') throw new Error('only for macOS and Linux');
  checkNotices(program);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-package-')));
  if (home.startsWith(`${REAL_HOME}/`)) throw new Error('the temporary folder is in your home folder');
  const at = (...parts) => path.join(home, ...parts);
  for (const dir of ['bin', DATA, 'office']) fs.mkdirSync(at(dir), { recursive: true });
  fs.writeFileSync(at('bin', 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "99.0.0"; exit 0;; esac\n[ -t 0 ] && touch '${at('terminal')}'\nexec sleep 600\n`, { mode: 0o755 });
  fs.writeFileSync(at('.profile'), `PATH="${at('bin')}:/usr/bin:/bin"\n`);
  fs.writeFileSync(at(DATA, 'config.json'), JSON.stringify({ onboardingComplete: true, harnessHome: at('office'), openLastHiveOnLaunch: true, sound: { on: false } }));

  const args = ['--use-mock-keychain', `--log-net-log=${at('net.json')}`, '--no-sandbox' /* one sandbox can't start inside another */];
  const fence = process.platform === 'darwin' ? ['/usr/bin/sandbox-exec', '-p', FENCE] : [];
  const wayland = process.platform === 'linux' && process.env.WAYLAND_DISPLAY
    ? { WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, ELECTRON_OZONE_PLATFORM_HINT: 'wayland', WAYLAND_DEBUG: 'client' }
    : null;
  const [command, ...first] = [...fence, ...before, program];
  const app = spawn(command, [...first, ...args], {
    cwd: home, detached: true,
    env: { HOME: home, CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: at('.config'), USER: 'package', PATH: `${at('bin')}:/usr/bin:/bin`, SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TMPDIR: os.tmpdir(), DISPLAY: process.env.DISPLAY ?? '', XAUTHORITY: process.env.XAUTHORITY ?? '', ...wayland }
  });
  let log = '';
  let connected = false; // to the input method
  for (const stream of [app.stdout, app.stderr]) {
    let rest = '';
    stream.setEncoding('utf8').on('data', (chunk) => {
      if (!wayland) { log += chunk; return; }
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        if (/text_input_manager_v\d[@#]\d+\.(create|get)_text_input/.test(line)) connected = true;
        // WAYLAND_DEBUG prints everything the window says. Keep what's about typing.
        if (!/^\[[\s\d.]+\]/.test(line) || /text_input/.test(line)) log += `${line}\n`;
      }
    });
  }
  const deadline = Date.now() + 90_000;
  const until = async (what, probe) => {
    for (; Date.now() < deadline; await sleep(300)) {
      if (app.exitCode !== null || app.signalCode) throw new Error(`the app quit (${app.exitCode ?? app.signalCode}) before ${what}`);
      if (await probe()) return console.log(`ok  ${what}`);
    }
    throw new Error(`timed out waiting for ${what}`);
  };

  try {
    const hive = at('office', 'hive');
    const own = path.join(hive, 'hooks.sock');
    const sock = hookSockTooLong(own) ? shortHookSockPath(hive) : own;
    const ask = () => new Promise((resolve) => {
      const c = net.createConnection(sock, () => c.end(`${JSON.stringify({ hook_event_name: 'UserPromptSubmit', agent_id: 'god', session_id: 'package', cwd: at('office'), prompt: 'Tidy the break room' })}\n`));
      c.on('error', () => resolve(false)).on('close', () => resolve(true)).resume();
    });
    await until('the bear is in a real terminal', async () => fs.existsSync(at('terminal')));
    if (wayland) await until('it is connected to the input method', async () => connected);
    await until('a request is in the job history', async () => {
      const file = path.join(hive, 'jobs.json');
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('Tidy the break room')) return true;
      await ask();
      return false;
    });
    await sleep(8000); // whatever it does on the network, it has done by now
    process.kill(app.pid, 'SIGTERM');
    await Promise.race([new Promise((resolve) => app.once('exit', resolve)), sleep(8000)]);
    const net_ = fs.existsSync(at('net.json')) ? fs.readFileSync(at('net.json'), 'utf8') : '';
    if (!net_) throw new Error('no network log was written');
    if (UPSTREAM.test(net_)) throw new Error('it contacted upstream');
    console.log('ok  its window contacted nobody upstream\nok  the notices are inside');
  } catch (error) {
    console.error(`--- app log ---\n${log.slice(-2000)}`);
    throw error;
  } finally {
    try { process.kill(-app.pid, 'SIGKILL'); } catch { /* already gone */ }
    await sleep(500);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main(process.argv.slice(2)).then(() => process.exit(), (error) => { console.error(error.message); process.exit(1); });
