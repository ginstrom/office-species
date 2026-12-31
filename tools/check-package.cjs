'use strict';
// Does a packaged app work? Starts it, and looks at it from the outside: a
// packaged app won't open a debugging port, so there are no pictures here.
//
//   node tools/check-package.cjs "dist/mac-universal/Office Species.app/Contents/MacOS/Office Species"
//
// Fails if the notices we owe aren't inside, the office doesn't open, the bear's
// terminal doesn't start, a request isn't written to the job history, the `md-run`
// its agents are given can't run a command, or the app contacts upstream (R6, R9,
// R10).
//
// The app must listen on no port that another computer could reach (its own parts
// talk over loopback): not with phone access off, and not when it starts with the
// settings file of a version that served phones itself, on an address of this computer.
//
// With WAYLAND_DISPLAY set, it runs on Wayland, and also fails if it doesn't connect
// to the desktop's input method. Without that, nobody can type Japanese (R4).
//
// A packaged app always opens your own office, whatever MD_USER_DATA says. So it
// gets a home folder of its own here, with a stand-in for `claude`. On a Mac it
// also runs in a sandbox that can't write to your real home or read your office's
// settings: if the other home didn't take, the check fails and nothing is touched.

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('../test/load-ts.cjs');

const { hiveSockPath, privateRootOf } = loadTs('src/main/hivePrivate.ts');
const UPSTREAM = /munder|harnessmd|chaitanyagiri|posthog/i;
const REAL_HOME = os.homedir();
/** Where the app keeps its settings, in a home folder. Chromium's own files are in the folder above. */
const USER = process.platform === 'darwin' ? 'Library/Application Support/office-species' : '.config/office-species';
const DATA = `${USER}/data`;
const FENCE = `(version 1)(allow default)
(deny file-write* (subpath ${JSON.stringify(REAL_HOME)}))
(deny file-read* (subpath ${JSON.stringify(path.join(REAL_HOME, USER))}))`;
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

/** The `md-run` an agent gets: its launcher runs the packaged program as Node, with the script beside it. */
function checkMdRun(hive, own, fence, env) {
  const [command, ...args] = [...fence, path.join(own, 'bin', 'runtime', 'md-run'), '--', '/bin/sh', '-c', 'echo ran'];
  const run = spawnSync(command, args, { cwd: path.dirname(hive), env: { ...env, HIVE_ROOT: hive }, encoding: 'utf8', timeout: 30_000 });
  if (run.status !== 0 || !/PASSED/.test(run.stdout)) throw new Error(`md-run didn't run (${run.status ?? run.signal}): ${`${run.stdout ?? ''}${run.stderr ?? ''}${run.error?.message ?? ''}`.slice(-600)}`);
  console.log('ok  md-run runs a command');
}

/** Every TCP port the app and what it started are listening on, but for loopback ones. */
function listening(app) {
  const run = spawnSync('lsof', ['-nP', '-a', '-g', String(app.pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8', timeout: 30_000 });
  // It ends with 1 when there is nothing to list.
  if (run.error || (run.status !== 0 && run.status !== 1)) throw new Error(`lsof didn't run: ${run.error?.message ?? run.stderr}`);
  return run.stdout.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1)).filter((at) => !/^(127\.|\[::1\])/.test(at));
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
  const env = { HOME: home, CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: at('.config'), USER: 'package', PATH: `${at('bin')}:/usr/bin:/bin`, SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TMPDIR: os.tmpdir(), DISPLAY: process.env.DISPLAY ?? '', XAUTHORITY: process.env.XAUTHORITY ?? '', ...wayland };
  /** Starts the app, and gives ways to wait for it and to stop it. */
  function start() {
    const app = spawn(command, [...first, ...args], { cwd: home, detached: true, env });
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
    const quit = async () => {
      process.kill(app.pid, 'SIGTERM');
      await Promise.race([new Promise((resolve) => app.once('exit', resolve)), sleep(8000)]);
      try { process.kill(-app.pid, 'SIGKILL'); } catch { /* already gone */ }
      await sleep(500);
    };
    return { app, until, quit, connected: () => connected, log: () => log };
  }

  const address = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address ?? '127.0.0.1';
  const phone = (on) => {
    fs.mkdirSync(at(DATA, 'phone'), { recursive: true });
    fs.writeFileSync(at(DATA, 'phone', 'office.json'), JSON.stringify({ on, address, port: 47820, officeId: 'package' }));
  };
  phone(false);
  let running = start();

  try {
    const hive = at('office', 'hive');
    const sock = hiveSockPath(hive, at('.office-species'));
    const ask = () => new Promise((resolve) => {
      const c = net.createConnection(sock, () => c.end(`${JSON.stringify({ hook_event_name: 'UserPromptSubmit', agent_id: 'god', session_id: 'package', cwd: at('office'), prompt: 'Tidy the break room' })}\n`));
      c.on('error', () => resolve(false)).on('close', () => resolve(true)).resume();
    });
    const { until, connected } = running;
    await until('the bear is in a real terminal', async () => fs.existsSync(at('terminal')));
    if (wayland) await until('it is connected to the input method', async () => connected());
    await until('a request is in the job history', async () => {
      const file = path.join(hive, 'jobs.json');
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('Tidy the break room')) return true;
      await ask();
      return false;
    });
    checkMdRun(hive, privateRootOf(hive, at('.office-species')), fence, env);
    await sleep(8000); // whatever it does on the network, it has done by now
    const open = listening(running.app);
    if (open.length) throw new Error(`with phone access off, it listens on ${open.join(', ')}`);
    if (fs.readdirSync(at(DATA, 'phone')).join() !== 'office.json') throw new Error('with phone access off, it made phone files');
    console.log('ok  phone access off opens no port');
    for (const name of ['config.json', 'harness.db']) {
      if (!fs.existsSync(at(DATA, name)) || fs.existsSync(at(USER, name))) throw new Error(`${name} isn't in the data folder alone`);
    }
    console.log('ok  its files are in the data folder');
    await running.quit();
    const net_ = fs.existsSync(at('net.json')) ? fs.readFileSync(at('net.json'), 'utf8') : '';
    if (!net_) throw new Error('no network log was written');
    if (UPSTREAM.test(net_)) throw new Error('it contacted upstream');
    console.log('ok  its window contacted nobody upstream\nok  the notices are inside');

    phone(true);
    running = start();
    fs.rmSync(at('terminal'), { force: true });
    await running.until('the bear is back', async () => fs.existsSync(at('terminal')));
    await sleep(8000);
    const served = listening(running.app);
    if (served.length) throw new Error(`with an old phone settings file, it listens on ${served.join(', ')}`);
    // Without a keyring (Linux here) it can't tell whether it is registered, and leaves the file as it is.
    if (process.platform === 'darwin' && JSON.parse(fs.readFileSync(at(DATA, 'phone', 'office.json'), 'utf8')).on) throw new Error('an old phone settings file left phone access on');
    console.log('ok  an old phone settings file opens no port');
    await running.quit();
  } catch (error) {
    console.error(`--- app log ---\n${running.log().slice(-2000)}`);
    throw error;
  } finally {
    try { process.kill(-running.app.pid, 'SIGKILL'); } catch { /* already gone */ }
    await sleep(500);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main(process.argv.slice(2)).then(() => process.exit(), (error) => { console.error(error.message); process.exit(1); });
