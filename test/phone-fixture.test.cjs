'use strict';
// The fixture (tools/phone-fixture): the desktop's relay client, pairing, view and protocol around a made-up office,
// over the stand-in relay. It runs as its own process on loopback, and the phone is the app's own PhoneConnection.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const loadTs = require('./load-ts.cjs');
const { softwareKeys } = require('./phone-keys.cjs');
/** The secure chip of every phone here: keys go by pairing, so they never meet. */
const HARDWARE = softwareKeys();
const { scan } = require('./phone-pairing.cjs');
const { createPushService } = require('../tools/phone-fixture/push.cjs');

const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const { redactSecrets } = loadTs('src/shared/redactSecrets.ts');

const SERVE = path.resolve(__dirname, '..', 'tools/phone-fixture/serve.cjs');

// Every test starts the fixture. The first start compiles its TypeScript, and the others use that.
const COMPILED = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-fixture-compiled-'));
test.after(() => fs.rmSync(COMPILED, { recursive: true, force: true }));
/** For the fixture to stop by itself, on a busy machine. */
const STOP_MS = 20_000;

/** Its own temporary and home folders, so what it leaves behind can be seen. */
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-fixture-'));
  const running = [];
  // What still runs is stopped before its folders go. Asked first: the office's git runs in a process group of its own,
  // so a killed fixture leaves it writing in there, and one that stops by itself waits for it.
  t.after(async () => {
    for (const { child, exit } of running) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        const late = setTimeout(() => child.kill('SIGKILL'), STOP_MS);
        await exit;
        clearTimeout(late);
      }
    }
    // A hook that throws keeps the next ones from running: the phone would never be stopped, nor the test file end.
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch (e) {
      t.diagnostic(`left behind: ${e.message}`);
    }
  });
  const tmp = path.join(dir, 'tmp');
  const home = path.join(dir, 'home');
  fs.mkdirSync(tmp);
  fs.mkdirSync(home);
  return { dir, tmp, home, running, env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, HOME: home, USERPROFILE: home, LOAD_TS_CACHE: COMPILED } };
}

function run(box, args) {
  const child = spawn(process.execPath, [SERVE, ...args], { env: box.env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const out = { child, stdout: '', stderr: '' };
  child.stdout.on('data', (d) => { out.stdout += d; });
  child.stderr.on('data', (d) => { out.stderr += d; });
  out.exit = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  box.running.push(out);
  return out;
}

/** Started on loopback and ready. */
async function fixture(t, args = [], box = sandbox(t)) {
  const f = run(box, ['--relay-port', '0', '--app-port', '0', '--control', '0', ...args]);
  while (!f.stdout.includes('\n')) {
    assert.equal(f.child.exitCode, null, `it stopped: ${f.stderr}`);
    await wait(20);
  }
  f.box = box;
  f.ready = JSON.parse(f.stdout.split('\n')[0]);
  f.control = async (name, more = {}, headers = {}) => {
    const res = await fetch(f.ready.control, { method: 'POST', headers, body: JSON.stringify({ do: name, ...more }) });
    return { status: res.status, ...(await res.json()) };
  };
  /** A command that has to work. */
  f.do = async (name, more) => {
    const answer = await f.control(name, more);
    assert.equal(answer.status, 200, `${name}: ${answer.error}`);
    return answer;
  };
  return f;
}

/** Long enough for a busy machine; it only matters when something is wrong. */
async function until(what, check, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
    } catch (e) {
      if (Date.now() >= end) throw e;
    }
    assert.ok(Date.now() < end, `never happened: ${what}`);
    await wait(25);
  }
}

// ── The phone ────────────────────────────────────────────────────────────────

/** What the phone keeps, in memory. */
function memoryStorage() {
  let saved = null;
  const mine = (id) => saved?.pairing.pairingId === id;
  return {
    load: async () => structuredClone(saved),
    save: async (pairing) => { saved = structuredClone({ pairing }); },
    keep: async (id, view) => { if (mine(id)) saved.view = structuredClone(view); },
    spendTicket: async (id) => {
      if (!mine(id)) return;
      delete saved.pairing.channelTicket;
      delete saved.pairing.channelTicketExpiresAt;
    },
    keepOpen: async (id, open) => { if (mine(id)) saved.open = structuredClone(open); },
    forget: async (id) => {
      if (id !== undefined && saved && !mine(id)) return false;
      saved = null;
      return true;
    },
    loadPrefs: async () => ({}),
    savePrefs: async () => {}
  };
}

/** The app's connection, with the Origin a browser would send. `heard` counts what arrives, and `links` its states. */
function newPhone(t, f, storage = memoryStorage()) {
  const origin = f.ready.appOrigin;
  const sockets = [];
  const phone = { storage, sockets, heard: 0, links: [], outcomes: [] };
  phone.connection = new PhoneConnection({
    keys: HARDWARE,
    socket: (url, protocols) => {
      const ws = new WebSocket(url, protocols, { origin });
      ws.binaryType = 'arraybuffer';
      ws.addEventListener('message', () => { phone.heard++; });
      sockets.push(ws);
      return ws;
    },
    fetch: (url, init = {}) => fetch(url, { ...init, headers: { ...init.headers, Origin: origin } }),
    clock: { now: Date.now, setTimeout, clearTimeout },
    storage, relayOrigin: f.ready.relayOrigin, kind: 'ios', defaultLang: 'en'
  });
  phone.connection.subscribe(() => {
    const { link } = phone.view;
    if (phone.links.at(-1) !== link) phone.links.push(link);
  });
  phone.connection.onOutcome((m) => phone.outcomes.push(m));
  Object.defineProperties(phone, {
    view: { get: () => phone.connection.view() },
    snapshot: { get: () => phone.view.snapshot },
    device: { get: () => phone.view.device }
  });
  t.after(() => {
    phone.connection.stop();
    for (const ws of sockets) ws.terminate();
  });
  return phone;
}

/** Connected, and from here any new connection of its own means that something was wrong with what arrived. */
async function connected(phone) {
  await until('connected', () => phone.view.link === 'connected');
  phone.steady = phone.sockets.length;
  return phone;
}

async function pair(t, f, { pairingUrl = f.ready.pairingUrl, confirm = true } = {}) {
  const phone = newPhone(t, f);
  const invitation = scan(pairingUrl);
  await phone.connection.start({ invitation });
  phone.connection.confirmConnect();
  if (confirm) {
    const { check } = await until('the digits', () => phone.view.pairing?.step === 'check' && phone.view.pairing);
    await until('the same digits in the office', async () => (await f.do('state')).waiting?.check === check);
    await f.do('confirm', { name: 'Test phone' });
  }
  return connected(phone);
}

/** The app opened again on a phone that paired before. */
async function signIn(t, f, before) {
  before.connection.stop();
  const phone = newPhone(t, f, before.storage);
  await phone.connection.start();
  return connected(phone);
}

const inOrder = (snapshot) => ({ ...snapshot, jobs: [...snapshot.jobs].sort((a, b) => a.id.localeCompare(b.id)) });

/** What `state` says the office holds is what the phone has put together. */
async function same(f, phone) {
  await until('the phone has what the office holds', async () => {
    const state = await f.do('state');
    const theirs = state.phones.find((p) => p.id === phone.device);
    assert.equal(phone.sockets.length, phone.steady, 'it had to connect again');
    assert.deepEqual(inOrder(phone.snapshot), inOrder(theirs.snapshot));
    return true;
  });
  return phone.snapshot;
}

const listening = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

const get = (url) => new Promise((resolve, reject) => {
  http.get(url, { agent: false }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});

// ── Starting and stopping ────────────────────────────────────────────────────

for (const [what, args, says] of [
  ['an address: it is only ever on loopback', ['--address', '10.0.2.2'], /--address/],
  ['what is not a port', ['--relay-port', 'x'], /--relay-port is not a port/],
  ['a language it does not have', ['--lang', 'fr'], /--lang/]
]) {
  test(`it refuses ${what}`, async (t) => {
    const f = run(sandbox(t), args);
    assert.equal((await f.exit).code, 1);
    assert.equal(f.stdout, '');
    assert.match(f.stderr, says);
  });
}

test('one line says where it is, and it serves the app or says it is not built', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(Object.keys(f.ready).sort(), ['appOrigin', 'control', 'pairingUrl', 'relayOrigin', 'stop', 'until']);
  for (const origin of [f.ready.appOrigin, f.ready.relayOrigin]) assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(f.ready.control, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.ok(scan(f.ready.pairingUrl));
  assert.ok(f.ready.until > Date.now());
  assert.deepEqual(f.ready.stop, { pid: f.child.pid, signal: 'SIGTERM' });
  const page = await get(`${f.ready.appOrigin}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  if (fs.existsSync(path.resolve(__dirname, '..', 'out/phone/index.html'))) {
    const relay = f.ready.relayOrigin;
    assert.match(page.headers['content-security-policy'], new RegExp(`connect-src 'self' ${relay} ${relay.replace('http', 'ws')};`));
    const script = await get(`${f.ready.appOrigin}${/src="([^"]+\.js)"/.exec(page.body)[1]}`);
    assert.match(script.headers['content-type'], /javascript/);
  } else assert.match(page.body, /not built yet/);
  for (const none of ['/_headers', '/%2e%2e/package.json', '/..%2f..%2fpackage.json']) {
    assert.equal((await get(`${f.ready.appOrigin}${none}`)).status, 404, none);
  }
  assert.equal(f.stdout.trim().split('\n').length, 1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} stops it and leaves nothing behind`, async (t) => {
    const f = await fixture(t);
    const phone = await pair(t, f);
    f.child.kill(signal);
    assert.deepEqual(await f.exit, { code: 0, signal: null }, f.stderr);
    assert.equal((await until('the goodbye', () => phone.view.closed)).why, 'quit');
    for (const at of [f.ready.appOrigin, f.ready.relayOrigin, f.ready.control]) assert.equal(await listening(Number(new URL(at).port)), false, at);
    assert.deepEqual(fs.readdirSync(f.box.tmp), []);
    assert.deepEqual(fs.readdirSync(f.box.home), []);
  });
}

// ── The office ───────────────────────────────────────────────────────────────

for (const lang of ['ja', 'en']) {
  test(`the office has what the screens need (${lang})`, async (t) => {
    const f = await fixture(t, ['--lang', lang, '--auto-pair']);
    const phone = await pair(t, f, { confirm: false });
    const office = await same(f, phone);
    assert.equal(office.office.lang, lang);
    assert.equal(phone.view.lang, lang);
    assert.deepEqual(new Set(office.jobs.map((j) => j.stage)),
      new Set(['asked', 'waiting', 'working', 'blocked', 'question', 'finishing', 'delivered', 'failed', 'dismissed', 'joined', 'lapsed']));
    assert.ok(office.jobs.some((j) => [...j.title].length === 120), 'a title of 120 characters');
    assert.ok(office.jobs.some((j) => j.link?.startsWith('/') && j.link.length > 100), 'a long path');
    assert.ok(office.jobs.some((j) => j.stopped), 'a job cut off by a restart');
    const [question] = office.questions;
    assert.ok(question.options.length >= 2, 'a question with choices');
    assert.equal(office.people, office.needs.length);
    assert.deepEqual(new Set(office.needs.map((n) => n.kind)), new Set(['question', 'terminal']));
    assert.ok(office.agents.some((a) => a.bear));
    assert.ok(office.agents.some((a) => a.engine === 'kimi' && a.state === 'unknown'), 'an engine with no hooks');
    assert.ok(office.controls.some((c) => c.paused) && office.controls.some((c) => c.steers));
    assert.ok(office.features.claude && office.features.codex);
    const written = JSON.stringify(office);
    assert.equal(/[぀-ヿ]/.test(written), lang === 'ja', 'the language of the titles');
    assert.equal(redactSecrets(written), written);
  });
}

// ── The control port ─────────────────────────────────────────────────────────

test('the control port refuses a web page, and what it does not know', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.control('state', {}, { origin: 'https://example.com' })).status, 403);
  assert.equal((await fetch(f.ready.control)).status, 405);
  assert.equal((await f.control('dance')).status, 400);
  assert.equal((await fetch(f.ready.control, { method: 'POST', body: 'x' })).status, 400);
});

test('a request arrives, changes, is withdrawn, runs out or goes back to the desk, and an answer turns out', async (t) => {
  const f = await fixture(t);
  const listed = async () => (await f.do('state')).snapshot.approvals;
  const first = await f.do('approval');
  assert.equal(first.held, true);
  const [one] = await listed();
  assert.equal(one.id, first.id);
  assert.equal(one.tool, '', 'what a phone without approve gets');
  assert.ok((await f.do('state')).snapshot.needs.some((n) => n.approval === first.id));

  await f.do('change', { input: { command: 'ls -la' } });
  await f.do('withdraw');
  assert.deepEqual(await listed(), []);
  assert.deepEqual((await f.do('state')).replies, [], 'a hook that hung up is not written to');

  await f.do('approval', { tool: 'Write', input: { file_path: '/made-up', content: 'x' } });
  await f.do('time-out');
  await f.do('approval', { agent: 'frog', tool: 'apply_patch', input: { command: '*** Begin Patch' } });
  await f.do('back');
  assert.deepEqual(await listed(), []);
  assert.deepEqual((await f.do('state')).replies, [null, null], 'neither is an allow');
  const needs = (await f.do('state')).snapshot.needs.filter((n) => n.why);
  assert.ok(needs.some((n) => n.why === 'at-desk'), JSON.stringify(needs));
  // At the desk, nothing is held until the next request finds them away.
  assert.equal((await f.control('settle', { how: 'applied' })).status, 409, 'nothing was answered');
  assert.equal((await f.control('change', { input: {} })).status, 409);
});

/** The phone asks for these alerts, and goes out of sight: one with the app in front gets none. */
async function turnOn(f, phone, service, kinds) {
  phone.connection.setAlerts(kinds, service.subscription('web.push.apple.com'));
  await until('the alerts are on', () => phone.view.alerts.kinds.length === kinds.length);
  phone.connection.front(false);
  await until('the app is not in front', async () => !(await f.do('state')).phones[0].front);
}

/** Its owner taps the alert. */
function tap(phone, push) {
  const { tag } = push.message.notification;
  phone.connection.openAlert(tag);
  return until('where it leads', () => phone.view.opened?.alert === tag && phone.view.opened);
}

test('a phone that asked for alerts gets a push for a request it can answer', async (t) => {
  const service = await createPushService();
  t.after(() => service.close());
  const f = await fixture(t, ['--lang', 'en', '--push-to', service.url]);
  const phone = await pair(t, f, await f.do('invite'));
  await f.do('permit', { can: ['command', 'approve'] });
  await turnOn(f, phone, service, ['decision']);
  const { id } = await f.do('approval');
  const push = await until('the push', () => service.received[0], 10_000);
  assert.equal(push.message.notification.body, 'Someone needs an answer');
  const open = await tap(phone, push);
  const listed = (await f.do('state')).snapshot;
  assert.equal(listed.needs.find((n) => n.id === open.need)?.approval, id);
});

test('a phone answers, and settle says how it turned out', async (t) => {
  const f = await fixture(t);
  const phone = await pair(t, f, await f.do('invite'));
  await f.do('permit', { can: ['command', 'approve'] });
  for (const [how, stage, decision] of [['applied', 'applied', 'allow'], ['desk', 'refused', 'deny'], ['unconfirmed', 'unknown', 'allow']]) {
    const { id } = await f.do('approval');
    const held = await until('the request', async () => (await f.do('state')).phones[0].snapshot.approvals.find((a) => a.id === id));
    const command = `approve-command-${how}`;
    assert.ok(phone.connection.send({ t: 'command', id: command, expires: Date.now() + 20_000, do: { a: 'approve', approval: id, digest: held.action.digest, decision } }));
    await until('handed', () => phone.outcomes.some((m) => m.id === command && m.detail?.handed));
    await f.do('settle', { how });
    await until(how, () => phone.outcomes.some((m) => m.id === command && m.stage === stage));
  }
  const { replies } = await f.do('state');
  assert.deepEqual(replies.map((r) => r.hookSpecificOutput.decision.behavior), ['allow', 'deny', 'allow']);
});

test('invite, confirm, permit and remove do what the desktop does', async (t) => {
  const f = await fixture(t);
  const { pairingUrl } = await f.do('invite');
  assert.notEqual(pairingUrl, f.ready.pairingUrl);
  const phone = await pair(t, f, { pairingUrl });
  assert.deepEqual(phone.view.can, []);
  await same(f, phone);

  await f.do('permit', { can: ['command', 'approve'] });
  await until('the new permissions', () => phone.view.can.join() === 'command,approve');
  await same(f, phone);

  await f.do('remove');
  await until('the phone is told', () => phone.view.link === 'removed');
  assert.equal(phone.device, null);
  assert.equal(await phone.storage.load(), null, 'nothing is kept');
  assert.deepEqual((await f.do('state')).phones, []);
  assert.equal((await f.control('confirm')).status, 409);
});

test('question, answer-at-desk, deliver, fail and cut-off change what the phone sees', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const phone = await pair(t, f, { confirm: false });
  const before = structuredClone(await same(f, phone));

  const { taskId } = await f.do('question');
  await until('a new question', () => phone.snapshot.questions.some((q) => q.taskId === taskId));
  let office = await same(f, phone);
  assert.equal(office.needs.length, before.needs.length + 1);

  await f.do('answer-at-desk', { taskId });
  await until('the answer', () => !phone.snapshot.questions.some((q) => q.taskId === taskId));
  office = await same(f, phone);
  assert.equal(office.needs.length, before.needs.length);

  const delivered = await f.do('deliver');
  await until('a delivery', () => phone.snapshot.jobs.find((j) => j.id === delivered.job)?.state === 'delivered');
  await same(f, phone);

  const failed = await f.do('fail');
  await until('a failure', () => phone.snapshot.jobs.find((j) => j.id === failed.job)?.state === 'failed');
  await same(f, phone);

  const cut = await f.do('cut-off');
  assert.ok(cut.jobs.length);
  await until('work cut off', () => cut.jobs.every((id) => phone.snapshot.jobs.find((j) => j.id === id)?.stopped));
  await same(f, phone);
});

test('drop closes the connection, and silence holds everything back for a while', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const first = await pair(t, f, { confirm: false });
  await f.do('drop');
  await until('the connection closed', () => first.links.includes('desktop-unavailable') || first.links.includes('relay-unavailable'));
  assert.equal(first.view.closed, null, 'no goodbye');

  const phone = await signIn(t, f, first);
  await same(f, phone);
  await f.do('silence', { ms: 1500 });
  const had = phone.heard;
  await f.do('question');
  await wait(600);
  assert.equal(phone.heard, had, 'nothing arrives');
  assert.equal(phone.view.link, 'connected');
  await until('the updates arrive afterwards', () => phone.heard > had);
  await same(f, phone);
});

test('sleep, wake, quit and restart', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const first = await pair(t, f, { confirm: false });
  const state = () => f.do('state');
  const bye = async (phone, why) => {
    await until(`goodbye: ${why}`, () => phone.view.link === 'closed' && phone.view.closed?.why === why);
    assert.equal((await state()).relay, 'off');
  };
  const { run } = await state();

  await f.do('sleep');
  await bye(first, 'sleep');
  await f.do('wake');
  const woken = await signIn(t, f, first);
  assert.equal((await state()).run, run, 'the same run after sleep');
  await same(f, woken);

  await f.do('quit');
  await bye(woken, 'quit');
  assert.equal((await f.control('invite')).status, 409);
  assert.equal(f.child.exitCode, null, 'the fixture itself stays');

  await f.do('restart');
  const again = await signIn(t, f, woken);
  const second = (await state()).run;
  assert.notEqual(second, run);
  const office = await same(f, again);
  assert.ok(office.jobs.filter((j) => j.stopped).length > 1, 'what was under way is cut off');
  assert.deepEqual(office.controls, [], 'controls are not kept over a restart');

  await f.do('restart');
  await until('the goodbye', () => again.view.closed?.why === 'quit' || again.links.includes('closed'));
  const third = await signIn(t, f, again);
  assert.notEqual((await state()).run, second);
  await same(f, third);
});

test('alert: something happens and the phone that asked gets a push, at the stand-in of --push-to', async (t) => {
  const service = await createPushService();
  t.after(() => service.close());
  const f = await fixture(t, ['--lang', 'en', '--push-to', service.url]);
  const phone = await pair(t, f);
  assert.equal(Buffer.from(phone.view.alerts.key, 'base64url').length, 65);
  assert.equal((await f.control('alert')).status, 409, 'no phone asked yet');
  await turnOn(f, phone, service, ['decision', 'failure', 'delivery']);

  for (const [kind, body] of [['decision', 'Someone needs an answer'], ['failure', 'A job didn\'t work out'], ['delivery', 'A job was delivered']]) {
    await f.do('alert', { kind });
    const push = await until(kind, () => service.received.find((r) => r.message.notification.body === body));
    assert.ok(push.message.notification.navigate.startsWith(`${f.ready.appOrigin}/#/open/`));
    const open = await tap(phone, push);
    assert.ok(open.need || open.job, kind);
  }
  assert.equal(service.received.length, 3);
});
