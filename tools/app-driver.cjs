'use strict';
// Start the built app for a check, and talk to its window. Each run gets a
// temporary home folder and a stand-in for `claude`, so it never starts a real
// agent or touches your own settings.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What a button says in a language, to find it on screen. */
const words = (code) => JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'app.json'), 'utf8'));

/** The apps still running. Each is in a process group of its own, so that its
 *  agents stop with it, and so it also outlives a script that fails or is
 *  stopped before it closes it. */
const running = new Set();
const stop = (app) => {
  running.delete(app);
  try { process.kill(-app.pid, 'SIGKILL'); } catch { /* already gone */ }
};
process.on('exit', () => running.forEach(stop));
// A script with a handler of its own, as agent-cost.cjs has, gets to clean up
// and leave by itself.
for (const [signal, number] of [['SIGHUP', 1], ['SIGINT', 2], ['SIGTERM', 15]]) {
  process.once(signal, () => { if (process.listenerCount(signal) === 0) process.exit(128 + number); });
}

/**
 * `config` is what is saved before the app starts: null for a fresh install.
 * `watch` is a script loaded before the app, given `at` for its files.
 * `env` is added to its environment.
 * An executable `command-<agent>` in the home folder is run by that agent's stand-in, as a tool of its would be.
 * A stand-in's arguments are in `args-<agent>` there, one to a line.
 * With a file `stubborn-<agent>` there, a stand-in doesn't go when its terminal closes.
 * `home` is a folder from an earlier launch, closed with `close(true)`, to start again in.
 * `real` keeps your own home folder, so the engines on your PATH run with your logins and
 * cost money. The office and the app's data are still temporary.
 */
async function launch({ config = null, seconds = 45, watch, args: more = () => [], env = {}, home: again, real = false } = {}) {
  const deadline = Date.now() + seconds * 1000;
  const home = again ?? fs.mkdtempSync(path.join(os.tmpdir(), 'office-smoke-'));
  const at = (...parts) => path.join(home, ...parts);
  for (const dir of ['bin', path.join('user', 'data'), 'office']) fs.mkdirSync(at(dir), { recursive: true });
  for (const name of real ? [] : ['claude', 'codex']) {
    fs.writeFileSync(at('bin', name), '#!/bin/sh\ncase "$1" in --version) echo "99.0.0"; exit 0;; esac\n[ -n "$AGENT_ID" ] && printf "%s\\n" "$@" > "$HOME/args-$AGENT_ID.tmp" && mv "$HOME/args-$AGENT_ID.tmp" "$HOME/args-$AGENT_ID"\nprev=; for a in "$@"; do [ "$prev" = --resume ] && { echo "$a" >> "$HOME/resumed"; [ -f "$HOME/refuse" ] && echo "No conversation found with session ID: $a" && exit 1; }; prev=$a; done\n[ -x "$HOME/command-$AGENT_ID" ] && "$HOME/command-$AGENT_ID" &\n[ -f "$HOME/stubborn-$AGENT_ID" ] && trap "" HUP\necho "stand-in agent"\nexec sleep 600\n', { mode: 0o755 });
  }
  if (!real) fs.writeFileSync(at('.profile'), `PATH="${at('bin')}:/usr/bin:/bin"\n`);
  if (config) fs.writeFileSync(at('user', 'data', 'config.json'), JSON.stringify(typeof config === 'function' ? config(at) : config));
  if (watch) fs.writeFileSync(at('watch.cjs'), watch(at));

  const args = [...(watch ? ['-r', at('watch.cjs')] : []), ROOT, '--remote-debugging-port=0', '--use-mock-keychain', ...more(at)];
  if (process.platform === 'linux') args.push('--no-sandbox');
  const app = spawn(require('electron'), args, {
    cwd: ROOT,
    detached: true, // its own process group, so its agents stop with it
    env: { ...(real ? realUser() : { HOME: home, USER: 'smoke', PATH: `${at('bin')}:/usr/bin:/bin`, SHELL: '/bin/sh' }), LANG: 'en_US.UTF-8', TMPDIR: os.tmpdir(), MD_USER_DATA: at('user'), MD_PRIVATE_DIR: at('.office-species'), DISPLAY: process.env.DISPLAY ?? '', XAUTHORITY: process.env.XAUTHORITY ?? '', ...env }
  });
  running.add(app);
  let log = '';
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (chunk) => { log += chunk; });

  async function until(what, probe) {
    while (Date.now() < deadline) {
      if (app.exitCode !== null) throw new Error(`the app quit with code ${app.exitCode} before ${what}`);
      const value = await probe().catch(() => null);
      if (value) return value;
      await sleep(300);
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  const close = (keep = false) => new Promise((resolve) => {
    stop(app);
    setTimeout(() => { if (!keep) fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); resolve(); }, 500);
  });
  try {
    const port = await until('its debug port', async () => log.match(/DevTools listening on ws:\/\/[^:]+:(\d+)/)?.[1]);
    const page = await until('its window', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'));
    const errors = [];
    const send = await attach(page.webSocketDebuggerUrl, ({ method, params }) => {
      if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    });
    // The window may still be loading, which drops the call: asked again soon, as some checks have 45 s in all.
    await until('its window to answer', () => send('Runtime.enable', {}, 5000));
    const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
    /** Click the button that says exactly this. */
    const press = (text) => run(`(() => { const b = [...document.querySelectorAll('button, [role=button], [role=tab]')].find((e) => e.textContent.trim() === ${JSON.stringify(text)}); b?.click(); return !!b; })()`);
    const picture = async (file) => {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      if (shot) fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    };
    return { app, at, close, errors, log: () => log, picture, press, run, send, until };
  } catch (error) {
    await close();
    throw Object.assign(error, { log });
  }
}

/** Who you are, and no more of this shell's environment: an agent session's own variables would reach the agents. */
function realUser() {
  const { username, shell } = os.userInfo();
  return { HOME: os.homedir(), USER: username, LOGNAME: username, PATH: process.env.PATH, SHELL: shell ?? '/bin/sh' };
}

/** Talk to the app's window over the DevTools protocol. */
async function attach(url, onEvent) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
  const waiting = new Map();
  let id = 0;
  socket.on('message', (data) => {
    const message = JSON.parse(data);
    if (message.id) { waiting.get(message.id)?.(message.result); waiting.delete(message.id); } else onEvent(message);
  });
  return (method, params = {}, ms = 30_000) => new Promise((resolve, reject) => {
    // A call is dropped without an answer when the page reloads under it. A busy computer can take over 8 s to give one.
    setTimeout(() => reject(new Error(`${method} got no answer in ${ms / 1000} s`)), ms).unref();
    waiting.set(++id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
}

module.exports = { ROOT, launch, sleep, words };
