'use strict';
// Start the built app, wait for the office, take its picture, and list every
// address it contacted.
//
//   npm run build && node tools/smoke.cjs
//
// It runs in a temporary home folder with a stand-in for `claude`, so it never
// starts a real agent or touches your own settings. Fails if the office doesn't
// appear, the page reports an error, or the app contacts upstream (R9).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const SHOT = path.join(ROOT, 'out', 'smoke.png');
const DEADLINE = Date.now() + 45_000;
const WATCH_MS = 10_000; // how long to go on watching the network once it's up
const UPSTREAM = /munder|harnessmd|chaitanyagiri|posthog/i;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-smoke-'));
const at = (...parts) => path.join(home, ...parts);
for (const dir of ['bin', 'data', 'office']) fs.mkdirSync(at(dir));
for (const name of ['claude', 'codex']) {
  fs.writeFileSync(at('bin', name), '#!/bin/sh\ncase "$1" in --version) echo "99.0.0"; exit 0;; esac\necho "stand-in agent"\nexec sleep 600\n', { mode: 0o755 });
}
fs.writeFileSync(at('.profile'), `PATH="${at('bin')}:/usr/bin:/bin"\n`);
fs.writeFileSync(at('data', 'config.json'), JSON.stringify({ onboardingComplete: true, harnessHome: at('office') }));
// Loaded before the app: logs each host that Node's side of it connects to.
fs.writeFileSync(at('watch.cjs'), `
const net = require('node:net'), fs = require('node:fs'), connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = o && typeof o === 'object' ? (o.path ? null : o.host || 'localhost') : typeof args[1] === 'string' ? args[1] : null;
  if (host) fs.appendFileSync(${JSON.stringify(at('hosts'))}, host + '\\n');
  return connect.apply(this, args);
};`);

const args = ['-r', at('watch.cjs'), ROOT, '--remote-debugging-port=0', '--use-mock-keychain', `--log-net-log=${at('net.json')}`];
if (process.platform === 'linux') args.push('--no-sandbox');
const app = spawn(require('electron'), args, {
  cwd: ROOT,
  detached: true, // its own process group, so its agents stop with it
  env: { HOME: home, USER: 'smoke', PATH: `${at('bin')}:/usr/bin:/bin`, SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TMPDIR: os.tmpdir(), MD_USER_DATA: at('data'), DISPLAY: process.env.DISPLAY ?? '', XAUTHORITY: process.env.XAUTHORITY ?? '' }
});
let log = '';
for (const stream of [app.stdout, app.stderr]) stream.on('data', (chunk) => { log += chunk; });

async function until(what, probe) {
  while (Date.now() < DEADLINE) {
    if (app.exitCode !== null) throw new Error(`the app quit with code ${app.exitCode} before ${what}`);
    const value = await probe().catch(() => null);
    if (value) return value;
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${what}`);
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
  return (method, params = {}) => new Promise((resolve, reject) => {
    // A call is dropped without an answer when the page reloads under it.
    setTimeout(() => reject(new Error(`${method} got no answer`)), 8000).unref();
    waiting.set(++id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function main() {
  const port = await until('its debug port', async () => log.match(/DevTools listening on ws:\/\/[^:]+:(\d+)/)?.[1]);
  const page = await until('its window', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'));
  const errors = [];
  const send = await attach(page.webSocketDebuggerUrl, ({ method, params }) => {
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
  });
  await send('Runtime.enable');
  const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  try {
    // It asks which office to open. Take the current one.
    await until('the office picker', () => run("(() => { const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === 'open'); b?.click(); return !!b; })()"));
    await until('the office floor', () => run("[...document.querySelectorAll('canvas')].some((c) => c.width > 200 && c.height > 100)"));
    await sleep(WATCH_MS);
  } finally {
    // On a failure too: the picture usually says why.
    fs.rmSync(SHOT, { force: true });
    const shot = await send('Page.captureScreenshot', { format: 'png' }).catch((error) => { log += `\n${error.message}`; });
    if (shot) fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
    if (errors.length) log += `\n--- page errors ---\n${errors.join('\n')}`;
  }
  const title = await run('document.title');
  await send('Browser.close').catch(() => {});
  await Promise.race([new Promise((resolve) => app.once('exit', resolve)), sleep(5000)]);

  const read = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : '');
  const netlog = [...read('net.json').matchAll(/"(?:url|host)":"(?:[a-z]+:\/\/)?([\w.-]+)/g)].map((m) => m[1]);
  const hosts = [...new Set([...read('hosts').split('\n'), ...netlog])].filter((h) => h && !/^(localhost|127\.|::1)/.test(h));
  console.log(`window: ${title}\nhosts contacted: ${hosts.join(', ') || 'none'}\nscreenshot: ${SHOT}`);
  if (!read('net.json')) throw new Error('no network log was written');
  if (hosts.some((host) => UPSTREAM.test(host)) || UPSTREAM.test(read('net.json'))) throw new Error('it contacted upstream');
  if (errors.length) throw new Error(`the page reported:\n${errors.join('\n')}`);
}

main().then(() => 0, (error) => { console.error(`${error.message}\n--- app log ---\n${log.slice(-4000)}`); return 1; }).then((code) => {
  try { process.kill(-app.pid, 'SIGKILL'); } catch { /* already gone */ }
  setTimeout(() => { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); process.exit(code); }, 500);
});
