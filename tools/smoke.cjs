'use strict';
// Start the built app, wait for the office, take its picture, and list every
// address it contacted.
//
//   npm run build && node tools/smoke.cjs
//
// Fails if the office doesn't appear, the page reports an error, the window
// isn't in Japanese, or the app contacts upstream (R9). See app-driver.cjs for
// how it keeps away from your own settings.

const fs = require('node:fs');
const path = require('node:path');
const { ROOT, launch, sleep, words } = require('./app-driver.cjs');

const SHOT = path.join(ROOT, 'out', 'smoke.png');
const WATCH_MS = 10_000; // how long to go on watching the network once it's up
const UPSTREAM = /munder|harnessmd|chaitanyagiri|posthog/i;
const text = words('ja');

// Loaded before the app: logs each host that Node's side of it connects to.
const watch = (at) => `
const net = require('node:net'), fs = require('node:fs'), connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = o && typeof o === 'object' ? (o.path ? null : o.host || 'localhost') : typeof args[1] === 'string' ? args[1] : null;
  if (host) fs.appendFileSync(${JSON.stringify(at('hosts'))}, host + '\\n');
  return connect.apply(this, args);
};`;

/** Enter picks the kanji while they're being converted, and sends after that. */
async function typeJapanese({ run, send, until }) {
  const box = `[...document.querySelectorAll('textarea')].find((e) => e.placeholder && e.offsetParent && !e.closest('.xterm'))`;
  const enter = async (keyCode) => {
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: keyCode });
    await sleep(300);
  };
  await run(`${box}.focus()`);
  await send('Input.imeSetComposition', { text: '日本語', selectionStart: 3, selectionEnd: 3 });
  await enter(229);
  if (await run(`${box}.value`) !== '日本語') throw new Error('Enter sent a message while its kanji were being converted');
  await send('Input.insertText', { text: '日本語' });
  await enter(13);
  await until('the message to be sent', () => run(`${box}.value === ''`));
}

async function main(ui) {
  const { app, at, errors, picture, press, run, send, until } = ui;
  try {
    // It asks which office to open. Take the current one.
    await until('the office picker', () => press(text.hivePicker.open));
    await until('the office floor', () => run("[...document.querySelectorAll('canvas')].some((c) => c.width > 200 && c.height > 100)"));
    await sleep(WATCH_MS);
  } finally {
    // On a failure too: the picture usually says why.
    fs.rmSync(SHOT, { force: true });
    await picture(SHOT).catch((error) => errors.push(error.message));
  }
  await typeJapanese(ui);
  const title = await run('document.title');
  const language = await run('document.documentElement.lang');
  await send('Browser.close').catch(() => {});
  await Promise.race([new Promise((resolve) => app.once('exit', resolve)), sleep(5000)]);

  // Our files are in a folder of their own, and Chromium's are beside it (#54).
  const beside = fs.readdirSync(at('user'));
  const ours = beside.filter((name) => /^(config|harness|floor-numbers|agent-|integration-|git-private|knowledge|phone|slack-|trigger-|worker-|last-run|levels|start-oks|model-catalog|skill-catalog|run-watches|updater)/.test(name));
  if (ours.length) throw new Error(`these belong in the data folder: ${ours.join(', ')}`);
  for (const name of ['config.json', 'harness.db', 'floor-numbers.json']) {
    if (!fs.existsSync(at('user', 'data', name))) throw new Error(`no ${name} in the data folder`);
  }

  const read = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : '');
  const netlog = [...read('net.json').matchAll(/"(?:url|host)":"(?:[a-z]+:\/\/)?([\w.-]+)/g)].map((m) => m[1]);
  const hosts = [...new Set([...read('hosts').split('\n'), ...netlog])].filter((h) => h && !/^(localhost|127\.|::1)/.test(h));
  console.log(`window: ${title} (${language})\nhosts contacted: ${hosts.join(', ') || 'none'}\nscreenshot: ${SHOT}`);
  if (!read('net.json')) throw new Error('no network log was written');
  if (hosts.some((host) => UPSTREAM.test(host)) || UPSTREAM.test(read('net.json'))) throw new Error('it contacted upstream');
  if (language !== 'ja') throw new Error(`with no language saved, the window is in "${language}"`);
  if (errors.length) throw new Error(`the page reported:\n${errors.join('\n')}`);
}

(async () => {
  let ui;
  try {
    ui = await launch({
      config: (at) => ({ onboardingComplete: true, harnessHome: at('office') }),
      watch,
      args: (at) => [`--log-net-log=${at('net.json')}`]
    });
    await main(ui);
  } catch (error) {
    console.error(`${error.message}\n--- app log ---\n${(ui?.log() ?? error.log ?? '').slice(-4000)}`);
    process.exitCode = 1;
  }
  await ui?.close();
  process.exit();
})();
