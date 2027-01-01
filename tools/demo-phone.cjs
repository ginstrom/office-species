'use strict';
// The phone app over the stand-in relay, in an Electron window the width of a phone. On the fixture it pairs by showing
// the scanner a QR code, looks at every page in both languages, at three widths and at twice the text size, and then
// goes through what can happen to the connection. Alerts are turned on, with the permission and the subscription stood
// in for and every push going to a stand-in service on this computer, and the app is opened from an alert's address for
// a question that is open and for one that is over. It fails if anything is wider than the page, something to press is
// under 44 px, a sentence isn't translated, or the page reports an error. No agent, model or money.
//
// The fixture lets phones answer approvals, which the app's own build doesn't. There "Allow once" waits for the end of
// the action and a second, at 320 px, at twice the text size and for a screen reader, and every way a request can
// change or end under the finger.
//
// Then the real app, with stand-in agents and the fixture's relay and phone app: phone access is turned on in its
// Settings, the phone-sized window opens the link in its QR code, both show the same digits and then the same job, and
// the phone, once it may give instructions, sends each command: a job for the bear, pause and resume, a note, a stop
// that asks first, an answer, and, after the app is killed and started again, "go on". A permission request stays in
// the terminal, and neither screen offers an answer. The phone goes on following with the app's window closed, and is
// removed and access turned off.
//
//   npm run build && npm run build:phone && node tools/demo-phone.cjs     all of it
//   node tools/demo-phone.cjs --app                                       only the real app
//
// The pictures go in out/phone-demo. Every wait has a limit, and so has the whole run.

// IT CAN'T RUN NOW: the web page it drives can no longer pair (src/phone/main.tsx).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { within, runLimit } = require('./limits.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'phone-demo');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Outside Electron: the fixture, the camera's picture, and the window ──────

/** The whole of it takes about 5 minutes. CI's limit for the job leaves room for this one (ci.yml). */
const LIMIT = 12 * 60_000;
let limit;

/** What this script started and hasn't stopped. It outlives the script otherwise, however the script ends. */
const started = new Set();
process.on('exit', () => { for (const child of started) child.kill('SIGKILL'); });
/** `exit` is its exit code, or the signal that ended it. `stop` asks first, and then doesn't. */
function start(command, args, options) {
  const child = spawn(command, args, options);
  started.add(child);
  const exit = new Promise((resolve) => child.on('exit', (code, signal) => { started.delete(child); resolve(code ?? signal); }));
  const stop = () => {
    child.kill();
    return within('it to stop', exit, 5000).catch(() => { child.kill('SIGKILL'); return exit; });
  };
  return { child, exit, stop };
}
/** This script again, in Electron. */
function startElectron(env, stdio) {
  const all = { ...process.env, PHONE_DEMO: JSON.stringify(env) };
  delete all.ELECTRON_RUN_AS_NODE;
  return start(require('electron'), [__filename, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], { env: all, stdio });
}

/** The relay keeps its usual port: the built phone app looks for it there when its own page is on loopback. */
async function startFixture(lang, pushTo) {
  // Always --push-to: nothing is ever sent to Apple or Google from here.
  const { child, exit, stop } = start(process.execPath, [path.join(__dirname, 'phone-fixture/serve.cjs'), '--app-port', '0', '--control', '0', '--lang', lang, '--push-to', pushTo],
    { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  const line = await within('the fixture to start', new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('\n')) resolve(out.split('\n')[0]);
    });
    exit.then(() => reject(new Error('the fixture stopped')));
  }));
  return { ...JSON.parse(line), stop };
}

/** One frame of video that shows this text as a QR code, as Chromium's fake camera reads it. */
function video(text, file) {
  const { modules } = require('qrcode').create(text);
  const [width, height] = [640, 480];
  const scale = Math.floor((height * 0.75) / modules.size);
  const luma = Buffer.alloc(width * height, 235);
  const [left, top] = [(width - modules.size * scale) >> 1, (height - modules.size * scale) >> 1];
  for (let y = 0; y < modules.size * scale; y++) {
    for (let x = 0; x < modules.size * scale; x++) {
      if (modules.get(Math.floor(y / scale), Math.floor(x / scale))) luma[(top + y) * width + left + x] = 16;
    }
  }
  const color = Buffer.alloc((width * height) / 2, 128);
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F30:1 Ip A1:1 C420jpeg\nFRAME\n`), luma, color]));
}

async function outside() {
  assert.ok(fs.existsSync(path.join(ROOT, 'out/phone/index.html')), 'build the app first: npm run build, and npm run build:phone');
  // It turns a signal into an exit, so that what was started is stopped.
  require('./app-driver.cjs');
  limit = runLimit('demo-phone', LIMIT);
  fs.rmSync(OUT, { recursive: true, force: true });
  for (const lang of process.argv.includes('--app') ? [] : ['ja', 'en']) {
    limit.at(`the fixture, in ${lang}`);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-demo-'));
    const pushes = path.join(temp, 'pushes.json');
    const service = await require('./phone-fixture/push.cjs').createPushService({ onPush: (all) => fs.writeFileSync(pushes, JSON.stringify(all)) });
    const fixture = await startFixture(lang, service.url);
    try {
      const camera = path.join(temp, 'camera.y4m');
      video(fixture.pairingUrl, camera);
      const code = await startElectron({ lang, url: fixture.appOrigin, control: fixture.control, camera, data: temp, pushes, subscription: service.subscription() }, 'inherit').exit;
      assert.equal(code, 0, `the ${lang} run failed`);
    } finally {
      await fixture.stop();
      await service.close();
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  limit.at('the real app');
  // The real app's relay and phone app are the fixture's. The fixture's own office is on the same relay, by itself.
  const fixture = await startFixture('ja', 'https://127.0.0.1:9');
  let ran;
  try { ran = await realApp(fixture); } finally { await fixture.stop(); }
  const done = [...(process.argv.includes('--app') ? [] : ['every page of the phone app, in both languages']), ran ? 'the real app' : 'NOT the real app, which was skipped'];
  console.log(`${done.join(', and ')}\n${OUT}`);
}

// ── The real app, with a phone-sized window of its own beside it ─────────────

/** The phone, in a process of its own, told what to do over the channel between them. */
function startPhone(data) {
  const { child, exit, stop } = startElectron({ lang: 'ja', app: true, data }, ['ignore', 'inherit', 'inherit', 'ipc']);
  const waiting = new Map();
  let id = 0;
  child.on('message', ({ id: of, value, error }) => {
    const answer = waiting.get(of);
    waiting.delete(of);
    if (error) answer?.reject(new Error(error));
    else answer?.resolve(value);
  });
  exit.then((code) => { for (const { reject } of waiting.values()) reject(new Error(`the phone quit with ${code}`)); });
  const tell = (what, args = {}) => {
    const step = `the phone: ${[what, ...Object.values(args)].join(' ').slice(0, 200)}`;
    limit.at(step);
    // Each wait inside has a limit of its own, and says more.
    return within(step, new Promise((resolve, reject) => {
      waiting.set(++id, { resolve, reject });
      child.send({ id, what, ...args });
    }), 90_000);
  };
  return { tell, stop };
}

/** False if this computer can't run it. */
async function realApp({ appOrigin, relayOrigin }) {
  const { words } = require('./app-driver.cjs');
  const { office } = require('./demo-office.cjs');
  const text = words('ja');
  const out = path.join(OUT, 'app');
  fs.mkdirSync(out, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-demo-app-'));
  const setup = {
    code: 'ja', out, seconds: 270, workers: ['pig'], env: { OFFICE_SPECIES_RELAY_ORIGIN: relayOrigin }, config: { keepWorkingOnClose: true, autoUpdate: false },
    // Closes the app's window when a file says so, as its close button would, and says whether it can be seen.
    watch: (at) => {
      // The stand-in Claude says it has the options pausing and stopping go through, or neither would be offered.
      const bin = at('bin', 'claude');
      fs.writeFileSync(bin, fs.readFileSync(bin, 'utf8').replace('case "$1" in', 'case "$1" in --help) printf "Options:\\n  --help\\n  --settings <file>\\n  --resume <id>\\n"; exit 0;;'));
      // Somebody is away while a file is there.
      return `const { powerMonitor } = require('electron');
      powerMonitor.getSystemIdleState = () => 'active';
      powerMonitor.getSystemIdleTime = () => (require('node:fs').existsSync(${JSON.stringify(at('away'))}) ? 600 : 0);
      setInterval(() => {
      const fs = require('node:fs');
      const win = require('electron').BrowserWindow.getAllWindows()[0];
      if (!win) return;
      if (fs.existsSync(${JSON.stringify(at('close'))})) { fs.rmSync(${JSON.stringify(at('close'))}); win.close(); }
      fs.writeFileSync(${JSON.stringify(at('visible'))}, String(win.isVisible()));
    }, 200).unref();`;
    }
  };
  let ui = await office(setup);
  const phone = startPhone(temp);
  const hook = (id, event, more) => within(`the app to answer ${id}'s ${event}`, ui.hook(id, event, more));
  const here = (selector) => ui.until(selector, () => ui.run(`!!document.querySelector(${JSON.stringify(selector)})`));
  const click = (selector) => ui.until(`to press ${selector}`, () => ui.run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e?.click(); return !!e && !e.disabled; })()`));
  /** By its words, or by the name an icon has. */
  const pressNamed = (name) => ui.until(`“${name}”`, () => ui.run(`(() => { const b = [...document.querySelectorAll('button, [role=tab]')].find((e) => [e.textContent.trim(), e.getAttribute('aria-label'), e.getAttribute('title')].includes(${JSON.stringify(name)})); b?.click(); return !!b; })()`));
  const SAID = { tell: '請求書をまとめて', steer: '先にテストを書いて', answer: '税込で、端数は切り捨て' };
  const command = text.phone.command;
  const settings = async () => {
    await pressNamed(text.shell.settings);
    await pressNamed(text.settings.nav.phone);
    await here('[data-phone-section]');
  };
  /** The link in the QR code on the desktop, read from its picture as a phone's camera would. */
  async function readQr() {
    await here('[data-phone-qr]');
    const size = 600;
    const pixels = await ui.run(`(async () => {
      const img = document.querySelector('[data-phone-qr]');
      await img.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} });
      const picture = canvas.getContext('2d');
      picture.fillStyle = '#fff';
      picture.fillRect(0, 0, ${size}, ${size});
      picture.drawImage(img, 20, 20, ${size - 40}, ${size - 40});
      const { data } = picture.getImageData(0, 0, ${size}, ${size});
      let dark = '';
      for (let i = 0; i < data.length; i += 4) dark += data[i] < 128 ? 1 : 0;
      return dark;
    })()`);
    const rgba = Uint8ClampedArray.from({ length: size * size * 4 }, (_, i) => (i % 4 < 3 && pixels[i >> 2] === '1' ? 0 : 255));
    const jsqr = require('jsqr');
    const read = (jsqr.default ?? jsqr)(rgba, size, size);
    assert.ok(read, 'the QR code on the desktop cannot be read');
    return read.data;
  }
  const agentPage = '#/agent/pig';
  const gone = (what) => phone.tell('until', { waiting: `no “${what}”`, code: `!document.body.innerText.includes(${JSON.stringify(what)})` });

  /** Each command, from the phone's pages to the real app. */
  async function commands() {
    // A job for the bear.
    await phone.tell('go', { to: '#/', selector: 'textarea' });
    await phone.tell('type', { text: SAID.tell });
    await phone.tell('press', { text: command.tell.send });
    await phone.tell('says', { text: command.stage.applied });
    const inbox = path.join(ui.root, 'agents', 'god', 'inbox');
    await ui.until('the bear to have it', async () => fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).some((f) => fs.readFileSync(path.join(inbox, f), 'utf8').includes(SAID.tell)));
    await phone.tell('says', { text: command.openJob });
    await phone.tell('look', { name: 'tell' });

    // Pause and resume.
    await phone.tell('go', { to: agentPage, selector: 'article textarea' });
    await phone.tell('press', { text: command.pause });
    await phone.tell('says', { text: text.phone.agent.paused });
    await phone.tell('press', { text: command.resume });
    await gone(text.phone.agent.paused);

    // A note, which arrives at the pig's next step.
    await phone.tell('type', { text: SAID.steer });
    await phone.tell('press', { text: command.steer.send });
    await phone.tell('says', { text: command.nextTurn });
    await phone.tell('look', { name: 'steer-waiting' });
    await ui.until('the note to land', async () => (await hook('pig', 'PostToolUse', { tool_name: 'Read', tool_input: {}, tool_response: '' })).includes(SAID.steer));
    await gone(command.nextTurn);

    // A stop asks first.
    await phone.tell('press', { text: command.stop });
    await phone.tell('says', { text: command.stopSure });
    await phone.tell('look', { name: 'stop-asks' });
    await phone.tell('press', { text: command.stopYes });
    await phone.tell('says', { text: command.nextTurn });
    await phone.tell('look', { name: 'stop-waiting' });
    await hook('pig', 'PostToolUse', { tool_name: 'Read', tool_input: {}, tool_response: '' });
    await gone(command.nextTurn);
    // It has landed, so there is nothing to resume.
    await gone(text.phone.agent.stopping);
    await phone.tell('look', { name: 'stopped' });

    // A question, answered from its page.
    const board = path.join(ui.root, 'tasks.json');
    const tasks = fs.existsSync(board) ? JSON.parse(fs.readFileSync(board, 'utf8')).tasks : [];
    const question = { q: '税込と税抜のどちらにしますか？', options: [{ label: '税込' }, { label: '税抜' }], askedAt: new Date().toISOString() };
    fs.writeFileSync(board, JSON.stringify({ version: 1, tasks: [...tasks, { id: 'invoice', title: '請求書の形式', assignee: 'pig', status: 'blocked', humanQA: [question] }] }));
    await phone.tell('go', { to: '#/', selector: 'a[href^="#/question/"]' });
    await phone.tell('js', { code: `(document.querySelector('a[href^="#/question/"]').click(), true)` });
    await phone.tell('has', { selector: '.pick' });
    await phone.tell('press', { text: '税込' });
    await phone.tell('type', { text: SAID.answer });
    await phone.tell('look', { name: 'question' });
    await phone.tell('press', { text: command.answer.send });
    await phone.tell('says', { text: command.stage.applied });
    await ui.until('the answer on the card', async () => fs.readFileSync(board, 'utf8').includes(SAID.answer));
    await phone.tell('look', { name: 'answered' });
    await phone.tell('go', { to: '#/', selector: 'textarea' });
  }

  /** The app is killed with the pig's job under way, and started again: "go on", with a session that is gone. */
  async function goOn() {
    // The pig has the answered card to work on again, and the invoice's job is under way.
    const board = path.join(ui.root, 'tasks.json');
    const card = JSON.parse(fs.readFileSync(board, 'utf8'));
    fs.writeFileSync(board, JSON.stringify({ ...card, tasks: card.tasks.map((t) => (t.assignee === 'pig' ? { ...t, status: 'doing' } : t)) }));
    const piece = () => ui.jobs().find((j) => j.id === 'job-1')?.pieces.find((p) => p.title === '請求書の形式');
    await ui.until('the work to be under way', async () => ['assigned', 'working'].includes(piece()?.state));
    const home = ui.at();
    await ui.close(true);
    ui = await office({ ...setup, workers: [], home });
    await phone.tell('connects');
    await phone.tell('go', { to: '#/job/job-1', selector: 'article' });
    await phone.tell('press', { text: text.jobs.stopped.goOn });
    await phone.tell('press', { text: text.jobs.stopped.fresh });
    await phone.tell('look', { name: 'go-on-problem' });
    await phone.tell('press', { text: text.jobs.stopped.fresh });
    await phone.tell('says', { text: command.stage.applied });
    await ui.until('the job to go on', async () => !ui.jobs().find((j) => j.id === 'job-1').stopped);
    await phone.tell('look', { name: 'going-on' });
  }

  /** The bear ends his turn on a question. The phone says so, and answers him. */
  async function askedBack() {
    const title = 'リリースを公開して';
    const QUESTION = '公開のコマンドは実行できませんでした。\n中止しますか、それとももう一度実行しますか？';
    const REPLY = '今回は中止して、下書きのままにしてください';
    // He reads what the phone sent him earlier, which would otherwise start another turn.
    await ui.wake('god');
    await hook('god', 'Stop');
    await hook('god', 'UserPromptSubmit', { prompt: title });
    const job = () => ui.jobs().find((j) => j.title === title);
    await ui.until('the job', async () => !!job());
    await hook('god', 'Stop', { last_assistant_message: QUESTION, background_tasks: [], session_crons: [] });
    await ui.until('the job to wait for the person', async () => !!job().asks);
    const id = job().id;

    await phone.tell('go', { to: '#/', selector: `a[href="#/job/${id}"]` });
    await phone.tell('says', { text: text.phone.need.reply });
    await phone.tell('look', { name: 'asked-home' });
    await pressNamed(text.commandCenter.tabs.jobs);
    await ui.until('the question on the desktop', () => ui.run(`(document.querySelector('[data-job="${id}"] [data-asks]')?.textContent ?? '').includes('中止しますか')`));
    await ui.run(`(document.querySelector('[data-job="${id}"]').scrollIntoView(), true)`);
    await ui.shot('asked-desktop');
    await phone.tell('go', { to: `#/job/${id}`, selector: 'article textarea' });
    await phone.tell('type', { text: REPLY });
    await phone.tell('look', { name: 'asked-job' });
    const before = ui.jobs().length;
    await phone.tell('press', { text: text.phone.reply.send });
    await phone.tell('says', { text: command.stage.applied });
    await ui.until('the question to be answered', async () => !job().asks);
    assert.equal(ui.jobs().length, before, 'the reply opened a new job');
    await phone.tell('look', { name: 'asked-replied' });

    await ui.wake('god');
    ui.mail('god', { to: 'human', act: 'done', job: id, subject: '公開せず、下書きのままにしました' });
    await ui.reaches(id, 'delivered');
    await hook('god', 'Stop');
    await phone.tell('says', { text: '公開せず、下書きのままにしました' });
    await phone.tell('look', { name: 'asked-delivered' });
  }

  // ── Approvals, which this build leaves to the terminal ─────────────────────
  const away = (yes) => (yes ? fs.writeFileSync(ui.at('away'), '') : fs.rmSync(ui.at('away'), { force: true }));
  /** The command line the app registered for the pig's `PermissionRequest`, in the hive's private folder. */
  function hookLine(agent) {
    const settings = JSON.parse(fs.readFileSync(path.join(ui.own, 'agents', agent, 'settings.json'), 'utf8'));
    const line = settings.hooks?.PermissionRequest?.[0]?.hooks?.[0]?.command;
    assert.ok(line, 'the app registered no PermissionRequest hook for the pig');
    assert.ok(line.includes(path.join(ui.own, 'bin')), `the hook runs from outside the private folder: ${line}`);
    return line;
  }
  /** The pig asks, through the script, as Claude Code would run it. `printed` is all it said when it ended. With
   *  `helper`, one of its sub agents asks. */
  function ask(command, helper = null) {
    const input = { command, description: '月次の資料を送る' };
    const child = spawn('/bin/sh', ['-c', hookLine('pig')], { env: { PATH: process.env.PATH, HOME: ui.at(), AGENT_ID: 'pig', HIVE_SOCK: ui.sock }, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const ended = new Promise((resolve, reject) => child.on('close', (code, signal) => (code === 0 ? resolve(out) : reject(new Error(`the hook ended with ${code ?? signal}`)))));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'demo-pig', cwd: ui.at('office'), tool_name: 'Bash', tool_input: input, ...(helper ? { agent_id: helper } : {}) }));
    return { printed: () => within(`the hook to end for “${command}”`, ended, 30_000) };
  }
  const cards = () => ui.run(`document.querySelectorAll('[data-approval-card]').length`);
  /** Nobody is at the desk, and an agent and a helper of its ask: the terminal keeps both, and nothing offers an answer. */
  async function approvals() {
    const offers = '[data-phone-approve-switch], [data-phone-always], [data-approval-card]';
    await settings();
    await here('[data-phone-command-switch]');
    assert.equal(await ui.run(`document.querySelectorAll(${JSON.stringify(offers)}).length`), 0, 'the desktop offers approvals from phones');
    await pressNamed(text.settings.close);
    away(true);
    for (const helper of [null, 'helper-1']) {
      const asked = ask('git push origin reports', helper);
      assert.equal(await asked.printed(), '', 'the hook answered for the terminal');
      assert.equal(await cards(), 0, 'the desktop shows a card');
      assert.equal(await phone.tell('js', { code: `!!document.querySelector('[data-allow], [data-deny]')` }), false, 'the phone offers an answer');
    }
    await phone.tell('go', { to: '#/', selector: 'main section' });
    await phone.tell('look', { name: 'approval-at-terminal' });
    await hook('pig', 'Stop');
    away(false);
  }

  try {
    assert.ok(!fs.existsSync(ui.at('user', 'data', 'phone')), 'phone access made its folder while off');
    await settings();
    await here('[data-phone-connect-box], [data-phone-unsealed]');
    await ui.shot('phone-off');
    if (await ui.run(`!!document.querySelector('[data-phone-connect-box]')`)) await click('[data-phone-connect-box] button');
    await here('[data-phone-qr], [data-phone-error], [data-phone-unsealed]');
    // A Linux without a keyring has nothing to seal with, and setup stops here.
    if (await ui.run(`!!document.querySelector('[data-phone-unsealed]')`)) {
      console.log('the real app: skipped, this computer cannot encrypt, so phone access cannot be turned on');
      return false;
    }
    assert.equal(await ui.run(`document.querySelector('[data-phone-error]')?.textContent ?? ''`), '', 'phone access was not turned on');
    await ui.until('the relay', () => ui.run(`document.querySelector('[data-phone-relay-status]')?.dataset.phoneRelayStatus === 'connected'`));
    await ui.shot('phone-code');
    const link = await readQr();
    assert.ok(link.startsWith(`${appOrigin}/`), 'the QR code leads to the phone app');
    await phone.tell('open', { url: link });
    await phone.tell('press', { text: text.phone.pair.connect });
    await phone.tell('has', { selector: '.digits' });
    const check = await ui.until('the digits', () => ui.run(`document.querySelector('[data-phone-check]')?.textContent`));
    const digits = (shown) => shown.replaceAll(/\D/g, '');
    assert.ok(digits(check).length >= 4, `the desktop shows ${check}`);
    assert.equal(digits(await phone.tell('js', { code: `document.querySelector('.digits').textContent` })), digits(check));
    await ui.shot('phone-confirm');
    await ui.run(`(() => { const box = document.querySelector('[data-phone-name]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, 'わたしのスマホ'); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    // Whatever else changes meanwhile, the name typed stays. Each of these sends the window a new state.
    const pushed = await ui.run(`(async () => {
      let states = 0;
      const stop = window.cth.onPhoneChanged(() => { states += 1; });
      await window.cth.phoneAlways(true);
      await window.cth.phoneAlways(false);
      await new Promise((resolve) => setTimeout(resolve, 500));
      stop();
      return states;
    })()`);
    assert.ok(pushed >= 2, `the window was sent ${pushed} new states`);
    assert.equal(await ui.run(`document.querySelector('[data-phone-name]').value`), 'わたしのスマホ', 'a new state erased the name typed');
    // Comparing the digits may take longer than the 15 s a handshake has.
    limit.at('20 s of comparing the digits');
    await sleep(20_000);
    assert.equal(digits(await phone.tell('js', { code: `document.querySelector('.digits')?.textContent ?? ''` })), digits(check), 'the phone gave up on the digits');
    await click('[data-phone-pair] button');
    await here('[data-phone-row]');
    await phone.tell('connects');
    // Giving instructions is allowed here, and asks first.
    await here('[data-phone-view-only]');
    await click('[data-phone-command-switch] button');
    await click('[data-phone-confirm] button');
    await ui.until('the permission', () => ui.run(`!!document.querySelector('[data-phone-row]') && !document.querySelector('[data-phone-view-only]')`));
    await ui.shot('phone-paired');
    await pressNamed(text.settings.close);

    // The same job on both screens (A2).
    const title = 'ログインページの不具合を直して';
    await hook('god', 'UserPromptSubmit', { prompt: title });
    ui.mail('god', { to: 'pig', act: 'request', subject: 'ログインフォームを直す', job: 'job-1' });
    await ui.reaches('job-1', 'assigned');
    await phone.tell('says', { text: title });
    await pressNamed(text.commandCenter.tabs.jobs);
    await ui.until('the job on the desktop', () => ui.run(`document.querySelector('[data-job="job-1"]')?.textContent.includes(${JSON.stringify(title)})`));
    await ui.shot('same-job');
    await phone.tell('look', { name: 'same-job' });

    await commands();
    await approvals();
    await askedBack();
    await phone.tell('go', { to: '#/', selector: 'textarea' });

    // With the app's window closed, the phone still follows.
    fs.writeFileSync(ui.at('close'), '');
    await ui.until('the window to close', async () => fs.readFileSync(ui.at('visible'), 'utf8') === 'false');
    const later = 'リリースノートを書いて';
    await hook('god', 'Stop');
    await hook('god', 'UserPromptSubmit', { prompt: later });
    ui.mail('god', { to: 'pig', act: 'request', subject: '下書きを作る', job: 'job-2' });
    await phone.tell('says', { text: later });
    assert.equal(fs.readFileSync(ui.at('visible'), 'utf8'), 'false', 'the window came back');
    await phone.tell('look', { name: 'window-closed' });

    await goOn();

    // What the phone asked for is on record, without any of its words.
    const written = fs.readFileSync(ui.at('user', 'data', 'phone', 'commands.jsonl'), 'utf8');
    const rows = written.trim().split('\n').map((line) => JSON.parse(line));
    for (const a of ['tell-bear', 'pause', 'resume', 'steer', 'stop', 'answer', 'go-on']) assert.ok(rows.some((row) => JSON.stringify(row).includes(`"${a}"`) && row.stage === 'applied'), `${a} is not on record as done`);
    for (const said of Object.values(SAID)) assert.ok(!written.includes(said), 'the record holds what was said');

    // Removing the phone.
    await settings();
    await click('[data-phone-remove] button');
    await click('[data-phone-confirm] button');
    await phone.tell('says', { text: text.phone.link.removed });
    await phone.tell('look', { name: 'removed' });
    assert.equal(await ui.run(`document.querySelectorAll('[data-phone-row]').length`), 0);

    // Turning it off.
    await click('[data-phone-switch] button');
    await here('[data-phone-connect-box]');
    await ui.shot('phone-off-again');
    assert.equal(JSON.parse(fs.readFileSync(ui.at('user', 'data', 'phone', 'office.json'), 'utf8')).on, false);
    assert.deepEqual(ui.errors, [], 'the app reported errors');
    console.log('the real app: done');
    return true;
  } finally {
    await phone.stop();
    await ui.close();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// ── Inside Electron: the phone ───────────────────────────────────────────────

async function inside() {
  const { app, BrowserWindow } = require('electron');
  const { lang, control, camera, data, app: beside, url, pushes, subscription } = JSON.parse(process.env.PHONE_DEMO);
  const words = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', lang, 'app.json'), 'utf8'));
  const out = path.join(OUT, beside ? 'app-phone' : lang);
  fs.mkdirSync(out, { recursive: true });
  app.setPath('userData', path.join(data, 'electron'));
  app.commandLine.appendSwitch('use-mock-keychain');
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  if (camera) app.commandLine.appendSwitch('use-file-for-fake-video-capture', camera);
  app.on('window-all-closed', () => {});

  const run = async (what, args = {}) => {
    const answer = await (await fetch(control, { method: 'POST', body: JSON.stringify({ do: what, ...args }), signal: AbortSignal.timeout(20_000) })).json();
    assert.ok(answer.ok, `${what}: ${answer.error}`);
    return answer;
  };

  const errors = [];
  /** A phone's screen. `partition` is what it keeps between two of these. */
  async function open({ width = 375, font = 16, partition = 'persist:phone', at = `${url}/` } = {}) {
    const window = new BrowserWindow({
      width, height: 700, show: false,
      webPreferences: { partition, defaultFontSize: font, backgroundThrottling: false, contextIsolation: true }
    });
    // Linux only draws a window that has been on screen: a picture of one that hasn't been, longer than the window, never comes.
    if (process.platform === 'linux') window.showInactive();
    const page = window.webContents;
    const send = (method, params) => within(`${method} at ${page.getURL()}`, page.debugger.sendCommand(method, params));
    page.on('console-message', (_, level, message) => {
      // A connection the fixture closed or refused is what some of this is for.
      if (level >= 3 && !/WebSocket|ERR_CONNECTION|Failed to load resource/.test(message)) errors.push(message);
    });
    page.on('render-process-gone', (_, details) => errors.push(`the page died: ${details.reason}`));
    // The debugger needs a page to be there.
    await within('an empty page', window.loadURL('about:blank'));
    page.debugger.attach();
    // Alerts need a permission and a push service that this window hasn't got: both are stood in for.
    if (subscription) {
      await send('Page.enable');
      await send('Page.addScriptToEvaluateOnNewDocument', { source: `
        const sub = { toJSON: () => (${JSON.stringify(subscription)}) };
        globalThis.Notification = { requestPermission: async () => 'granted' };
        globalThis.PushManager = function PushManager() {};
        Object.defineProperty(navigator.serviceWorker, 'ready', { value: Promise.resolve({
          pushManager: { subscribe: async () => sub, getSubscription: async () => sub }, getNotifications: async () => []
        }) });` });
    }
    // Until it has paired, the app goes by the phone's own language.
    await send('Emulation.setUserAgentOverride', { userAgent: page.getUserAgent(), acceptLanguage: lang });
    await send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 1, mobile: true });
    await within(`${at} to load`, window.loadURL(at));

    const js = (code) => within(`the page to run ${code.trim().slice(0, 200)}`, page.executeJavaScript(code, true));
    const until = async (what, code, ms = 20_000) => {
      const end = Date.now() + ms;
      for (;;) {
        const got = await js(code).catch(() => null);
        if (got) return got;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}. The page says:\n${await js('document.body.innerText').catch((e) => e.message)}`);
        await sleep(100);
      }
    };
    const has = (selector) => until(selector, `!!document.querySelector(${JSON.stringify(selector)})`);
    /** A relay phone waits longer after each try, so this can take a while after a wake or a restart. */
    const connects = () => until('the connection', `!!document.querySelector('.link.connected')`, 45_000);
    const says = (text, ms) => until(`“${text}”`, `document.body.innerText.includes(${JSON.stringify(text)})`, ms);
    const press = (text) => until(`a button “${text}”`, `(() => { const b = [...document.querySelectorAll('button, a')].find((e) => e.textContent.trim() === ${JSON.stringify(text)} && !e.disabled); b?.click(); return !!b; })()`);

    /** Look at the page, check it, and keep its picture. */
    async function look(name) {
      await sleep(150);
      const problems = await js(`(async () => {
        await document.fonts.ready;
        const wide = innerWidth, found = [];
        if (wide !== ${width}) found.push('the page is ' + wide + ' wide');
        if (document.documentElement.scrollWidth > wide) found.push('the page scrolls sideways');
        for (const e of document.querySelectorAll('body *')) {
          const box = e.getBoundingClientRect();
          if (box.width && (box.right > wide + 0.5 || box.left < -0.5)) found.push('wider than the page: ' + e.tagName + ' ' + e.textContent.slice(0, 60));
        }
        for (const e of document.querySelectorAll('button, a, input, summary')) {
          // A known defect: the link beside “turn on alerts” on the home page is only as tall as its text. Drop this when it's fixed.
          if (e.matches('main a[href="#/settings"]:not([class])')) continue;
          const box = e.getBoundingClientRect();
          if (box.height && box.height < 43.5) found.push('under 44 px (' + box.height + '): ' + e.tagName + ' ' + e.textContent.slice(0, 60));
        }
        const text = document.body.innerText;
        for (const key of text.match(/\\b(phone|jobs|native|common|askMe)\\.[a-zA-Z][\\w.]*/g) ?? []) found.push('a key with no text: ' + key);
        if (document.documentElement.lang !== ${JSON.stringify(lang)}) found.push('the page is in ' + document.documentElement.lang);
        if (${JSON.stringify(lang)} === 'ja') {
          const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let node; (node = walk.nextNode());) {
            if (node.parentElement.closest('[data-office], script, style')) continue;
            const rest = node.textContent.replace(/Office Species|iPhone|Android|Claude|Chrome|Safari|VPN|job-\\d+/g, '');
            if (/[A-Za-z]{3}/.test(rest)) found.push('not translated: ' + node.textContent.slice(0, 80));
          }
        }
        return found;
      })()`);
      const { cssContentSize } = await send('Page.getLayoutMetrics');
      const shot = await send('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(Math.ceil(cssContentSize.height), 4000), scale: 1 }
      });
      fs.writeFileSync(path.join(out, `${name}-${width}${font > 16 ? '-large' : ''}.png`), Buffer.from(shot.data, 'base64'));
      // The picture first: it shows what was wrong.
      assert.deepEqual(problems, [], `${name} at ${width} px, ${font} px text`);
    }

    /** Into the page's one box. */
    const type = (text) => until('a box to write in', `(() => { const box = document.querySelector('textarea'); if (!box) return false;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(text)}); box.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

    const go = async (to, selector) => {
      await js(`location.hash = ${JSON.stringify(to)}; true`);
      await has(selector);
    };
    /** The page again, once the old one is gone. */
    const reload = async () => {
      await js('(globalThis.old = true, setTimeout(() => location.reload()), true)');
      await until('the page to load again', `!globalThis.old && !!document.querySelector('#root > *')`);
    };
    /** What a screen reader is given. */
    const accessibility = async () => (await send('Accessibility.getFullAXTree')).nodes.filter((n) => !n.ignored);
    /** As a pinch does: only a part of the page is on screen. */
    const zoom = (pageScaleFactor) => send('Emulation.setPageScaleFactor', { pageScaleFactor });
    return { js, until, has, connects, says, press, type, look, go, reload, accessibility, zoom, close: () => window.destroy() };
  }

  /** Every page of a phone that is paired. */
  async function tour(phone, state) {
    await phone.connects();
    await phone.look('home');
    const { jobs, agents, needs } = state.snapshot;
    const pages = {
      'job-stopped': ['job', jobs.find((j) => j.stopped)],
      'job-delivered': ['job', jobs.find((j) => j.state === 'delivered' && j.link)],
      'job-working': ['job', jobs.find((j) => j.stage === 'working')],
      'job-long': ['job', jobs.find((j) => [...j.title].length === 120)],
      agent: ['agent', agents.find((a) => a.id === 'pig')],
      'agent-unknown': ['agent', agents.find((a) => a.state === 'unknown')],
      question: ['question', needs.find((n) => n.kind === 'question')],
      approval: ['approval', state.snapshot.approvals[0]]
    };
    for (const [name, [page, thing]] of Object.entries(pages)) {
      assert.ok(thing, `the fixture has no ${name}`);
      await phone.go(`#/${page}/${encodeURIComponent(thing.id)}`, 'article');
      await phone.look(name);
    }
    await phone.go('#/settings', 'article dl');
    await phone.look('settings');
    await phone.go('#/', 'main section');
  }

  // Beside the real app: one screen, told what to do by the script that runs both.
  if (beside) {
    await app.whenReady();
    let phone = null;
    const does = {
      open: async ({ url: to }) => { phone = await open({ at: to }); },
      connects: () => phone.connects(),
      has: ({ selector }) => phone.has(selector),
      says: ({ text }) => phone.says(text, 30_000),
      js: ({ code }) => phone.js(code),
      until: ({ waiting, code }) => phone.until(waiting, code),
      go: ({ to, selector }) => phone.go(to, selector),
      press: ({ text }) => phone.press(text),
      type: ({ text }) => phone.type(text),
      look: ({ name }) => phone.look(name)
    };
    process.on('message', async ({ id, what, ...args }) => {
      try {
        process.send({ id, value: await does[what](args) });
      } catch (e) {
        process.send({ id, error: `${what}: ${e.message}` });
      }
    });
    process.on('disconnect', () => app.exit(1));
    return;
  }

  try {
    await app.whenReady();

    // Pairing, by showing the camera the QR code.
    let phone = await open();
    await phone.says(words.phone.pair.intro);
    await phone.look('pair');
    await phone.press(words.phone.pair.scan);
    await phone.says(words.phone.pair.connectIntro);
    await phone.look('pair-connect');
    await phone.press(words.phone.pair.connect);
    await phone.has('.digits');
    assert.equal(await phone.js('location.hash'), '', 'the code stays out of the address');
    await phone.look('pair-digits');
    await run('confirm', { name: lang === 'ja' ? 'わたしのスマホ' : 'My phone' });
    await phone.connects();
    await run('permit', { can: ['command', 'approve'] });
    await phone.close();

    // A long command is held while every page is looked at (A1).
    await run('approval');
    const state = await run('state');
    for (const width of [320, 375, 430]) {
      for (const font of [16, 32]) {
        const stranger = await open({ width, font, partition: `new-${width}-${font}` });
        await stranger.says(words.phone.pair.intro);
        await stranger.look('pair');
        await stranger.close();
        phone = await open({ width, font });
        await tour(phone, state);
        await phone.close();
      }
    }

    await run('withdraw');

    // A code in the address is used and taken out of it.
    const second = await open({ partition: 'second', at: (await run('invite')).pairingUrl });
    await second.press(words.phone.pair.connect);
    await second.has('.digits');
    assert.equal(await second.js('location.hash'), '', 'the code stays out of the address');
    await second.press(words.common.cancel);
    await second.close();

    await approvalPage();
    await alerts();
    if (lang === 'ja') await connection(await open());
    assert.deepEqual(errors, [], 'the page reported errors');
    console.log(`${lang}: done`);
    app.exit(0);
  } catch (e) {
    console.error(e);
    if (errors.length) console.error(errors);
    app.exit(1);
  }

  /** When "Allow once" may be pressed, and what the page does as the request changes under it. */
  async function approvalPage() {
    const approval = words.phone.approval;
    const allow = `document.querySelector('[data-allow]')`;
    const off = `${allow}?.disabled === true`;
    const on = `${allow}?.disabled === false`;
    const toEnd = `(document.querySelector('.end-mark').scrollIntoView({ block: 'center' }), true)`;
    const held = async (args) => (await run('approval', args)).id;
    const page = async (phone, id) => { await phone.go(`#/approval/${id}`, 'article.approval'); };

    const places = `JSON.stringify([...document.querySelectorAll('.actions button')].map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); }))`;
    for (const font of [16, 24, 32]) {
      const size = font === 16 ? '' : font === 32 ? '-large' : `-${font}`;
      // A new run has none of the requests that the last text size left at the desk.
      await run('restart');
      const second = await open({ width: 320, font });
      await second.connects();

      const first = await held();
      await page(second, first);
      await second.js(toEnd);
      // Long enough for the end to count as read.
      await sleep(500);
      // At the bottom of the page, where a thumb rests on a button: nothing moves as "allow" turns on.
      await second.js('(scrollTo(0, 1e6), true)');
      await sleep(100);
      assert.equal(await second.js(off), true, 'allow was on before a second was up');
      const before = await second.js(places);
      await second.until('allow to turn on', on);
      await sleep(100);
      assert.equal(await second.js(places), before, 'a button moved as "allow" turned on');
      // Something appears above the buttons and moves them: off again, for a second.
      await second.js(`(document.querySelector('main').prepend(Object.assign(document.createElement('p'), { textContent: '.' })), true)`);
      await second.until('allow to turn off as the buttons move', off, 500);
      await second.until('allow to turn on again', on);
      await run('withdraw', { id: first });

      let id = await held();
      await page(second, id);
      await sleep(1500);
      assert.equal(await second.js(off), true, 'allow is on although the end was never on screen');
      assert.equal(await second.js(`document.querySelector('[data-deny]').disabled`), false);
      // Flung past: the end is drawn for two frames and is gone again, so it wasn't read.
      await second.js(`new Promise((done) => { ${toEnd}; requestAnimationFrame(() => requestAnimationFrame(() => { scrollTo(0, 0); done(true); })); })`);
      await sleep(1500);
      assert.equal(await second.js(off), true, 'a fling past the end turned "allow" on');
      await second.js(toEnd);
      await sleep(200);
      await second.look(`approval-end-seen${size}`);

      // A change under the finger: off at once, and on again only after a second, its end seen.
      await run('change', { id, input: { command: 'ls -la ./changed' } });
      await second.says('ls -la ./changed');
      assert.equal(await second.js(off), true, 'allow stayed on as the request changed');
      await second.js(toEnd);
      await second.until('allow to turn on', on);
      await run('withdraw', { id });
      await second.says(words.phone.gone);
      assert.equal(await second.js(`!!${allow}`), false);

      // A page that fits from the start still waits a second. A screen reader is told that it's off, and why.
      id = await held({ input: { command: 'ls' } });
      await page(second, id);
      const from = Date.now();
      assert.equal(await second.js(off), true);
      await second.js(toEnd);
      const tree = await second.accessibility();
      const button = tree.find((n) => n.role?.value === 'button' && n.name?.value === approval.allow);
      assert.ok(button, 'a screen reader finds no "allow" button');
      assert.equal(button.properties?.find((p) => p.name === 'disabled')?.value.value, true, 'a screen reader is not told that it is off');
      assert.equal(button.description?.value, approval.allowWaits);
      const read = tree.map((n) => n.name?.value ?? '').join(' ');
      for (const part of [approval.end, 'ls', approval.means.command]) assert.ok(read.includes(part), `a screen reader does not read ${part}`);
      await second.until('allow to turn on', on);
      assert.ok(Date.now() - from >= 900, `allow turned on after ${Date.now() - from} ms`);
      await second.press(approval.allow);
      await second.says(approval.handed);
      await run('settle', { how: 'applied' });
      await second.says(approval.applied.allow);
      await second.has('.stamp');
      await second.look(`approval-stamp${size}`);

      // Pinch-zoomed, the end is on the page and not on the screen: that is not seen.
      await second.zoom(4);
      id = await held({ input: { command: 'cd /made-up && ls && rm -rf ./everything' } });
      await page(second, id);
      await sleep(1500);
      assert.equal(await second.js(off), true, 'allow is on although a zoom keeps the end off the screen');
      await second.zoom(1);
      await second.js(toEnd);
      await second.until('allow to turn on', on);
      await run('withdraw', { id });

      // Marks piled onto a letter: written out as codes, and nothing paints over another line.
      id = await held({ input: { command: `rm -rf ./made-up\n${`x${'\u0337\u0336\u0335\u20de\u0489'.repeat(12)}`}\n echo ok` } });
      await page(second, id);
      await second.has('.code .cp');
      assert.equal(await second.js(`[...document.querySelectorAll('.code, .code .ln')].every((e) => getComputedStyle(e).overflow === 'hidden')`), true);
      await second.look(`approval-marks${size}`);
      await run('withdraw', { id });

      // Letters that join into one long piece: written out, so that the line wraps, and every line is seen whole.
      const whole = `[...document.querySelectorAll('.code .ln')].every((e) => e.scrollWidth <= e.clientWidth)`;
      for (const piece of ['\u1100'.repeat(150), `x${'\u{1F3FB}'.repeat(100)}`, `a${'\uFF9E'.repeat(150)}`, '\u0915\u094D'.repeat(120)]) {
        id = await held({ input: { command: `echo ${piece}END; rm -rf ./made-up` } });
        await page(second, id);
        await second.has('.code .cp');
        assert.equal(await second.js(whole), true, `a line is cut off: U+${piece.codePointAt(1).toString(16)}`);
        await run('withdraw', { id });
      }
      // And were one cut off all the same, there is no "allow".
      id = await held({ input: { command: `echo ${'made-up '.repeat(30)}` } });
      await page(second, id);
      await second.has('[data-allow]');
      // Set as a property: the page's content policy refuses a style sheet written into it.
      await second.js(`(document.querySelectorAll('.code .ln').forEach((e) => { e.style.whiteSpace = 'pre'; }), true)`);
      await second.until('allow to go', `!document.querySelector('[data-allow]') && !!document.querySelector('[data-deny]')`);
      await second.says(approval.cannotShow);
      await run('withdraw', { id });

      // At twice the size only half the width shows, and the end can still be seen.
      await second.zoom(2);
      id = await held({ input: { command: 'ls' } });
      await page(second, id);
      await second.js(toEnd);
      await second.until('allow to turn on at twice the size', on);
      await second.zoom(1);
      await run('withdraw', { id });

      id = await held({ input: { command: 'ls' } });
      await page(second, id);
      await run('time-out', { id });
      await second.says(approval.why['timed-out']);
      assert.equal(await second.js(`!!${allow}`), false);

      id = await held({ input: { command: 'ls' } });
      await page(second, id);
      await run('back');
      await second.says(approval.back);
      assert.equal(await second.js(`!!${allow}`), false);
      await second.look(`approval-back${size}`);

      // Every kind of thing that can be asked, with what can't be seen written out.
      const kinds = {
        edit: { tool: 'Edit', input: { file_path: '/Users/example/Projects/office-species-made-up/src/a-very-long-file-name-for-the-report.ts', old_string: 'const rate = 0.1;', new_string: 'const\u00a0rate = 0.08; // \u202Eevil', replace_all: true } },
        mcp: { tool: 'mcp__mail__send_message', input: { to: ['someone@example.com'], subject: 'Report\u200b', urgent: false } },
        patch: { agent: 'frog', tool: 'apply_patch', input: { command: '*** Begin Patch\n*** Update File: server.py\n@@\n-port = 80\n+port = 8080\n*** End Patch\n' } },
        letters: { input: { command: 'echo "\u05e9\u05dc\u05d5\u05dd" && rm "\u05d0"' } }
      };
      for (const [name, asked] of Object.entries(kinds)) {
        id = await held(asked);
        await page(second, id);
        await second.has('.end-mark');
        await second.look(`approval-${name}${size}`);
        assert.equal(await second.js(`/[\\u202E\\u200B\\u00A0]/.test([...document.querySelectorAll('.code')].map((e) => e.textContent).join(''))`), false, 'a hidden character is on the page as itself');
        await run('withdraw', { id });
      }

      // A phone that may only look sees that somebody waits, and not what for.
      id = await held();
      await run('permit', { can: ['command'] });
      await page(second, id);
      await second.says(approval.noPermission);
      assert.equal(await second.js(`document.body.innerText.includes('git push') || !!${allow}`), false);
      await second.look(`approval-may-not${size}`);
      await run('permit', { can: ['command', 'approve'] });
      await second.close();
    }
  }

  /** Turned on from Settings, and then the app opened from an alert's address, as a tap opens it. */
  async function alerts() {
    const words_ = words.phone.alerts;
    let phone = await open();
    await phone.connects();
    await phone.go('#/settings', '.switch');
    for (const kind of ['decision', 'failure', 'delivery']) {
      await phone.until(`the ${kind} switch`, `(() => { const b = [...document.querySelectorAll('.switch:not([disabled])')].find((e) => e.textContent.includes(${JSON.stringify(words_[kind])})); if (b?.getAttribute('aria-checked') === 'false') b.click(); return b?.getAttribute('aria-checked') === 'true'; })()`);
    }
    await phone.look('alerts-on');
    // Closed: an app in front gets no alert.
    await phone.close();
    for (const end = Date.now() + 20_000; (await run('state')).phones.some((p) => p.front); await sleep(100)) {
      assert.ok(Date.now() < end, 'the closed phone still counts as in front');
    }

    const asked = await run('alert', { kind: 'decision' });
    const body = words.native.phone.alerts.decision;
    let push;
    for (const end = Date.now() + 20_000; !push; await sleep(100)) {
      assert.ok(Date.now() < end, 'no alert reached the stand-in push service');
      if (fs.existsSync(pushes)) push = JSON.parse(fs.readFileSync(pushes, 'utf8')).find((p) => p.message?.notification.body === body);
    }
    const at = new URL(push.message.notification.navigate).hash;
    assert.match(at, /^#\/open\//);

    // The question is still open.
    phone = await open({ at: `${url}/${at}` });
    await phone.until('the question', `location.hash.startsWith('#/question/') && !!document.querySelector('article .question')`);
    await phone.look('alert-open');
    await phone.close();

    // And once it's answered at the computer: the job says how it went.
    await run('answer-at-desk', { taskId: asked.taskId });
    phone = await open({ at: `${url}/${at}` });
    await phone.until('the job', `location.hash === ${JSON.stringify(`#/job/${asked.job}`)} && !!document.querySelector('article .history')`);
    await phone.look('alert-over');
    await phone.close();
  }

  /** What the fixture can do to the connection. */
  async function connection(phone) {
    const { link } = words.phone;
    const before = (text) => text.split('{{time}}')[0].trim() || text.split('{{time}}')[1].trim();
    await phone.connects();

    await run('drop');
    await phone.until('the connection to go', `!document.querySelector('.link.connected')`);
    await phone.connects();

    await run('question');
    await phone.until('the new question', `document.querySelectorAll('a[href^="#/question/"]').length === 2`);
    await run('answer-at-desk');
    await phone.until('the answer', `document.querySelectorAll('a[href^="#/question/"]').length === 1`);

    // Nothing arrives, and nothing closes either. After 60 s an open phone asks, and 10 s later it says that nobody
    // answers. It isn't opened again here: it has to notice by itself.
    await run('silence', { ms: 150_000 });
    await phone.says(link['desktop-unavailable'], 100_000);
    await phone.look('unreachable');
    // This ends the silence.
    await run('silence', { ms: 1 });
    await phone.connects();

    await run('sleep');
    await phone.says(before(link.sleep));
    await phone.look('asleep');
    // Opened again while the computer sleeps, it shows what it last saw.
    await phone.reload();
    await phone.has('main.old section');
    await phone.look('saved-view');
    await run('wake');
    await phone.connects();

    await run('quit');
    await phone.says(before(link.quit));
    await run('restart');
    await phone.connects();

    await run('remove');
    await phone.says(link.removed);
    await phone.look('removed');
    await phone.reload();
    await phone.says(words.phone.pair.intro);
    assert.equal(await phone.js(`document.body.innerText.includes(${JSON.stringify(words.phone.old)})`), false, 'a removed phone keeps nothing');
    await phone.close();
  }
}

(process.versions.electron ? inside() : outside()).catch((e) => {
  console.error(e);
  process.exit(1);
});
