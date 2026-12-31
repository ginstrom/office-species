'use strict';
// The fixture (tools/phone-fixture): the real server, pairing, view and protocol around a made-up office,
// run as its own process on loopback and driven the way phone-09 and the tracks will drive it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { generateKeyPairSync, randomBytes, sign, X509Certificate } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const WebSocket = require('ws');
const loadTs = require('./load-ts.cjs');
const { createPushService } = require('../tools/phone-fixture/push.cjs');

const { signedText, readFromOffice } = loadTs('src/shared/phone/protocol.ts');
const { redactSecrets } = loadTs('src/shared/redactSecrets.ts');

const SERVE = path.resolve(__dirname, '..', 'tools/phone-fixture/serve.cjs');

// Every test starts the fixture. The first start compiles its TypeScript, and the others use that.
const COMPILED = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-fixture-compiled-'));
test.after(() => fs.rmSync(COMPILED, { recursive: true, force: true }));

/** Its own temporary and home folders, so what it leaves behind can be seen. */
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-fixture-'));
  const running = [];
  // What still runs is stopped before its folders go.
  t.after(async () => {
    for (const { child, exit } of running) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exit;
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
  const f = run(box, ['--address', '127.0.0.1', '--port', '0', '--control', '0', ...args]);
  while (!f.stdout.includes('\n')) {
    assert.equal(f.child.exitCode, null, `it stopped: ${f.stderr}`);
    await wait(20);
  }
  f.box = box;
  f.ready = JSON.parse(f.stdout.split('\n')[0]);
  f.ca = new X509Certificate(fs.readFileSync(f.ready.rootFile)).toString();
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

// ── A small phone ────────────────────────────────────────────────────────────

function phoneKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    sign: (o) => sign('sha256', Buffer.from(signedText(o)), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  };
}

function apply(snapshot, change) {
  if (change.job) snapshot.jobs = [...snapshot.jobs.filter((j) => j.id !== change.job.id), change.job];
  else if (change.dropJob) snapshot.jobs = snapshot.jobs.filter((j) => j.id !== change.dropJob);
  else Object.assign(snapshot, change);
}

/** One connection. It keeps the office as a phone would: the welcome, then the updates in order. */
function connect(t, f, key = phoneKey()) {
  const url = new URL(f.ready.url);
  const ws = new WebSocket(`wss://${url.host}/office`, { ca: f.ca, origin: url.origin });
  t.after(() => ws.terminate());
  const phone = { ws, key, got: [], snapshot: null, n: 0, closed: false, broken: null };
  ws.on('message', (data) => {
    const m = JSON.parse(data.toString());
    if (!readFromOffice(m)) phone.broken = `not of the protocol: ${m.t}`;
    phone.got.push(m);
    if (m.t === 'welcome') { phone.snapshot = structuredClone(m.snapshot); phone.n = m.n; phone.can = m.can; }
    if (m.t === 'update') {
      if (m.n !== phone.n + 1) phone.broken = `update ${m.n} after ${phone.n}`;
      phone.n = m.n;
      apply(phone.snapshot, m.change);
    }
    if (m.t === 'paired') phone.device = m.device;
  });
  ws.on('error', () => {});
  ws.on('close', () => { phone.closed = true; });
  phone.say = (m) => ws.send(JSON.stringify(m));
  phone.first = (type) => until(type, () => phone.got.find((m) => m.t === type));
  return phone;
}

async function pair(t, f, { code = f.ready.code, confirm = true, key } = {}) {
  const phone = connect(t, f, key);
  await phone.first('hello');
  phone.say({ t: 'pair', code, publicKey: phone.key.publicKey, platform: 'ios' });
  await phone.first('pairing');
  if (confirm) await f.do('confirm', { name: 'Test phone' });
  await phone.first('welcome');
  return phone;
}

/** A phone that paired before, coming back. */
async function signIn(t, f, before) {
  const phone = connect(t, f, before.key);
  const hello = await phone.first('hello');
  const origin = new URL(f.ready.url).origin;
  phone.say({ t: 'auth', device: before.device, sig: before.key.sign({ office: hello.office, run: hello.run, nonce: hello.nonce, device: before.device, origin }) });
  phone.device = before.device;
  await phone.first('welcome');
  return phone;
}

const inOrder = (snapshot) => ({ ...snapshot, jobs: [...snapshot.jobs].sort((a, b) => a.id.localeCompare(b.id)) });

/** What `state` says the office holds is what the phone has put together. */
async function same(f, phone) {
  await until('the phone has what the office holds', async () => {
    const state = await f.do('state');
    const theirs = state.phones.find((p) => p.id === phone.device);
    assert.equal(phone.broken, null);
    assert.deepEqual(inOrder(phone.snapshot), inOrder(theirs.snapshot));
    return true;
  });
  return phone.snapshot;
}

const listening = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

const get = (url, ca) => new Promise((resolve, reject) => {
  (url.startsWith('https') ? https : http).get(url, { ca, agent: false }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
  }).on('error', reject);
});

// ── Starting and stopping ────────────────────────────────────────────────────

for (const [what, args] of [
  ['a public address', ['--address', '8.8.8.8']],
  ['every address', ['--address', '127.0.0.1', '--bind', '0.0.0.0']],
  ['a public address to bind', ['--address', '10.0.2.2', '--bind', '8.8.8.8']],
  ['no address', []]
]) {
  test(`it refuses ${what}`, async (t) => {
    const f = run(sandbox(t), args);
    assert.equal((await f.exit).code, 1);
    assert.equal(f.stdout, '');
    assert.match(f.stderr, /address/);
  });
}

test('one line says where it is, and it serves the app or says it is not built', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(Object.keys(f.ready).sort(), ['code', 'control', 'rootFile', 'setupUrl', 'url']);
  assert.match(f.ready.url, /^https:\/\/127\.0\.0\.1:\d+$/);
  assert.match(f.ready.control, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.match(f.ready.code, /^\d{8}$/);
  assert.equal(f.ready.setupUrl, null);
  const page = await get(`${f.ready.url}/`, f.ca);
  assert.equal(page.status, 200);
  assert.match(page.type, /text\/html/);
  if (!fs.existsSync(path.resolve(__dirname, '..', 'out/phone/index.html'))) assert.match(page.body, /not built yet/);
  assert.equal(f.stdout.trim().split('\n').length, 1);
});

test('--vpn offers the setup page, and --bind listens where it is told', async (t) => {
  const box = sandbox(t);
  const f = run(box, ['--address', '10.0.2.2', '--bind', '127.0.0.1', '--port', '0', '--control', '0', '--vpn']);
  await until('ready', () => f.stdout.includes('\n'), 60_000);
  const ready = JSON.parse(f.stdout.split('\n')[0]);
  assert.match(ready.url, /^https:\/\/10\.0\.2\.2:\d+$/);
  assert.match(ready.setupUrl, /^http:\/\/10\.0\.2\.2:\d+\/$/);
  const res = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: new URL(ready.setupUrl).port, path: '/', headers: { host: new URL(ready.setupUrl).host }, agent: false }, resolve)
      .on('error', reject);
  });
  assert.equal(res.statusCode, 200);
  res.resume();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} stops it and leaves nothing behind`, async (t) => {
    const f = await fixture(t);
    const phone = await pair(t, f);
    f.child.kill(signal);
    assert.deepEqual(await f.exit, { code: 0, signal: null }, f.stderr);
    assert.equal((await phone.first('bye')).why, 'quit');
    assert.equal(await listening(Number(new URL(f.ready.url).port)), false);
    assert.equal(await listening(Number(new URL(f.ready.control).port)), false);
    assert.deepEqual(fs.readdirSync(f.box.tmp), []);
    assert.deepEqual(fs.readdirSync(f.box.home), []);
  });
}

test('--state keeps the certificate and the phones for the next run', async (t) => {
  const box = sandbox(t);
  const state = path.join(box.dir, 'kept');
  const first = await fixture(t, ['--state', state], box);
  const phone = await pair(t, first);
  const root = fs.readFileSync(first.ready.rootFile);
  first.child.kill('SIGTERM');
  await first.exit;

  const next = await fixture(t, ['--state', state], box);
  assert.deepEqual(fs.readFileSync(next.ready.rootFile), root);
  const back = await signIn(t, next, phone);
  await same(next, back);
});

// ── The office ───────────────────────────────────────────────────────────────

for (const lang of ['ja', 'en']) {
  test(`the office has what the screens need (${lang})`, async (t) => {
    const f = await fixture(t, ['--lang', lang, '--auto-pair']);
    const phone = await pair(t, f, { confirm: false });
    const office = await same(f, phone);
    assert.equal(office.office.lang, lang);
    assert.equal(phone.got[0].lang, lang);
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

test('a phone that asked for alerts gets a push for a request it can answer', async (t) => {
  const service = await createPushService();
  t.after(() => service.close());
  const f = await fixture(t, ['--lang', 'en', '--push-to', service.url]);
  const phone = await pair(t, f, { code: (await f.do('code')).code });
  await f.do('permit', { can: ['command', 'approve'] });
  phone.say({ t: 'alerts', kinds: ['decision'], subscription: service.subscription('web.push.apple.com') });
  await until('the alerts are on', () => phone.got.filter((m) => m.t === 'welcome').at(-1).alerts.kinds.length === 1);
  const { id } = await f.do('approval');
  const push = await until('the push', () => service.received[0], 10_000);
  assert.equal(push.message.notification.body, 'Someone needs an answer');
  phone.say({ t: 'opened', alert: push.message.notification.tag });
  const open = await until('where it leads', () => phone.got.find((m) => m.t === 'open' && m.alert === push.message.notification.tag));
  const listed = (await f.do('state')).snapshot;
  assert.equal(listed.needs.find((n) => n.id === open.need)?.approval, id);
});

test('a phone answers, and settle says how it turned out', async (t) => {
  const f = await fixture(t);
  const phone = await pair(t, f, { code: (await f.do('code')).code });
  await f.do('permit', { can: ['command', 'approve'] });
  for (const [how, stage, decision] of [['applied', 'applied', 'allow'], ['desk', 'refused', 'deny'], ['unconfirmed', 'unknown', 'allow']]) {
    const { id } = await f.do('approval');
    const held = await until('the request', async () => (await f.do('state')).phones[0].snapshot.approvals.find((a) => a.id === id));
    const command = `approve-command-${how}`;
    phone.say({ t: 'command', id: command, expires: Date.now() + 20_000, do: { a: 'approve', approval: id, digest: held.action.digest, decision } });
    await until('handed', () => phone.got.some((m) => m.id === command && m.detail?.handed));
    await f.do('settle', { how });
    await until(how, () => phone.got.some((m) => m.id === command && m.stage === stage));
  }
  const { replies } = await f.do('state');
  assert.deepEqual(replies.map((r) => r.hookSpecificOutput.decision.behavior), ['allow', 'deny', 'allow']);
});

test('code, confirm, permit and remove do what the desktop does', async (t) => {
  const f = await fixture(t);
  const { code } = await f.do('code');
  assert.match(code, /^\d{8}$/);
  const phone = await pair(t, f, { code });
  assert.deepEqual(phone.can, []);
  await same(f, phone);

  await f.do('permit', { can: ['command', 'approve'] });
  await until('the new permissions', () => phone.can.join() === 'command,approve');
  await same(f, phone);

  await f.do('remove');
  assert.equal((await phone.first('bye')).why, 'removed');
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
  await until('the connection closed', () => first.closed);
  assert.ok(!first.got.some((m) => m.t === 'bye'));

  const phone = await signIn(t, f, first);
  await f.do('silence', { ms: 1500 });
  const had = phone.got.length;
  await f.do('question');
  await wait(600);
  assert.equal(phone.got.length, had, 'nothing arrives');
  assert.equal(phone.closed, false);
  await until('the updates arrive afterwards', () => phone.got.length > had);
  await same(f, phone);
});

test('sleep, wake, quit and restart', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const first = await pair(t, f, { confirm: false });
  const run = first.got[0].run;
  const port = Number(new URL(f.ready.url).port);

  await f.do('sleep');
  assert.equal((await first.first('bye')).why, 'sleep');
  assert.equal(await listening(port), false);
  await f.do('wake');
  const woken = await signIn(t, f, first);
  assert.equal(woken.got[0].run, run, 'the same run after sleep');
  await same(f, woken);

  await f.do('quit');
  assert.equal((await woken.first('bye')).why, 'quit');
  assert.equal(await listening(port), false);
  assert.equal(f.child.exitCode, null, 'the fixture itself stays');

  await f.do('restart');
  const again = await signIn(t, f, first);
  assert.notEqual(again.got[0].run, run);
  const office = await same(f, again);
  assert.ok(office.jobs.filter((j) => j.stopped).length > 1, 'what was under way is cut off');
  assert.deepEqual(office.controls, [], 'controls are not kept over a restart');

  await f.do('restart');
  assert.equal((await again.first('bye')).why, 'quit');
  const third = await signIn(t, f, first);
  assert.notEqual(third.got[0].run, again.got[0].run);
  await same(f, third);
});

test('alert: something happens and the phone that asked gets a push, at the stand-in of --push-to', async (t) => {
  const service = await createPushService();
  t.after(() => service.close());
  const f = await fixture(t, ['--lang', 'en', '--push-to', service.url]);
  const phone = await pair(t, f);
  const welcome = phone.got.find((m) => m.t === 'welcome');
  assert.equal(Buffer.from(welcome.alerts.key, 'base64url').length, 65);
  assert.equal((await f.control('alert')).status, 409, 'no phone asked yet');
  phone.say({ t: 'alerts', kinds: ['decision', 'failure', 'delivery'], subscription: service.subscription('web.push.apple.com') });
  await until('the alerts are on', () => phone.got.filter((m) => m.t === 'welcome').at(-1).alerts.kinds.length === 3);

  for (const [kind, body] of [['decision', 'Someone needs an answer'], ['failure', 'A job didn\'t work out'], ['delivery', 'A job was delivered']]) {
    await f.do('alert', { kind });
    const push = await until(kind, () => service.received.find((r) => r.message.notification.body === body));
    assert.ok(push.message.notification.navigate.startsWith(`${f.ready.url}/#/open/`));
    phone.say({ t: 'opened', alert: push.message.notification.tag });
    const open = await until('where it leads', () => phone.got.find((m) => m.t === 'open' && m.alert === push.message.notification.tag));
    assert.ok(open.need || open.job, kind);
  }
  assert.equal(service.received.length, 3);
});
