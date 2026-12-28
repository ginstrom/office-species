'use strict';
// The phone app's connection (src/phone/connection.ts) against the real server, as the fixture runs it on
// loopback, with a clock and a storage of the test's own. And what the scanner reads in a picture.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { webcrypto, X509Certificate } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const WebSocket = require('ws');
const QRCode = require('qrcode');
const loadTs = require('./load-ts.cjs');

const { PhoneConnection } = loadTs('src/phone/connection.ts');
const { PHONE_PROTOCOL } = loadTs('src/shared/phone/protocol.ts');
const SERVE = path.resolve(__dirname, '..', 'tools/phone-fixture/serve.cjs');

async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = check();
    if (got) return got;
    assert.ok(Date.now() < end, `never happened: ${what}`);
    await wait(10);
  }
}

// ── The fixture ──────────────────────────────────────────────────────────────

async function fixture(t, more = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-app-'));
  const env = { ...process.env, TMPDIR: dir, HOME: dir, USERPROFILE: dir };
  const child = spawn(process.execPath, [SERVE, '--address', '127.0.0.1', '--port', '0', '--control', '0', ...more],
    { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const exit = new Promise((resolve) => child.on('exit', resolve));
  t.after(async () => {
    child.kill('SIGTERM');
    await exit;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  await until(`ready (${err})`, () => out.includes('\n'), 60_000);
  const ready = JSON.parse(out.split('\n')[0]);
  const run = async (what, args = {}) => {
    const res = await fetch(ready.control, { method: 'POST', body: JSON.stringify({ do: what, ...args }) });
    const body = await res.json();
    assert.ok(body.ok, `${what}: ${body.error}`);
    return body;
  };
  return { ready, ca: new X509Certificate(fs.readFileSync(ready.rootFile)).toString(), origin: new URL(ready.url).origin, do: run, auto: more.includes('--auto-pair') };
}

// ── A phone ──────────────────────────────────────────────────────────────────

/** Time passes only when the test says. */
function fakeClock(start = Date.now()) {
  let now = start;
  let next = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout: (cb, ms) => { timers.set(++next, { cb, at: now + ms, ms }); return next; },
    clearTimeout: (id) => { timers.delete(id); },
    waits: () => [...timers.values()].map((x) => x.ms),
    /** Time passes with the page frozen: no timer fires. */
    sleep(ms) { now += ms; },
    advance(ms) {
      now += ms;
      for (const [id, x] of [...timers]) if (x.at <= now && timers.delete(id)) x.cb();
    }
  };
}

function memory() {
  let saved = null;
  const copy = (s) => s && { ...s };
  return {
    refuse: false,
    peek: () => saved,
    async load() { if (this.refuse) throw new Error('refused'); return copy(saved); },
    async save(s) { if (this.refuse) throw new Error('refused'); saved = { ...s }; },
    async keep(device, view) { if (saved?.device === device) saved = { ...saved, view: structuredClone(view) }; },
    async keepOpen(device, open) { if (saved?.device === device) saved = { ...saved, open: structuredClone(open) }; },
    async forget(device) { if (device !== undefined && saved && saved.device !== device) return false; saved = null; return true; }
  };
}

function phone(t, f, { clock = fakeClock(), storage = memory(), seen = () => {}, hear = (m) => m } = {}) {
  const sockets = [];
  const sent = [];
  let reloaded = false;
  const reload = { count: 0, once() { if (reloaded) return false; reloaded = true; this.count++; return true; }, done() { reloaded = false; } };
  const socket = (url) => {
    const ws = new WebSocket(url, { ca: f.ca, origin: f.origin });
    const link = { send: (s) => { sent.push(JSON.parse(s)); ws.send(s); }, close: () => ws.close(), onmessage: null, onclose: null };
    ws.on('message', (data) => {
      const m = hear(JSON.parse(data.toString()));
      if (m) { seen(m); link.onmessage?.({ data: JSON.stringify(m) }); }
    });
    ws.on('error', () => {});
    ws.on('close', () => link.onclose?.());
    sockets.push(ws);
    return link;
  };
  const connection = new PhoneConnection({ socket, clock, storage, reload, origin: f.origin, kind: 'other', subtle: webcrypto.subtle });
  t.after(() => { connection.stop(); for (const ws of sockets) ws.terminate(); });
  return { connection, clock, storage, sockets, sent, reload, view: () => connection.view() };
}

const linked = (p, link) => until(`link ${link}, at ${p.view().link}`, () => p.view().link === link);

async function paired(t, f, o) {
  const p = phone(t, f, o);
  await p.connection.start();
  await p.connection.pair((await f.do('code')).code);
  if (!f.auto) {
    await until('the digits', () => p.view().pairing?.step === 'check');
    await f.do('confirm', { name: 'Test phone' });
  }
  await linked(p, 'connected');
  return p;
}

/** Let the retry timer run out. */
function retry(p) {
  const [ms] = p.clock.waits();
  p.clock.advance(ms);
  return ms;
}

// ── Pairing ──────────────────────────────────────────────────────────────────

test('it pairs with a code, shows the four digits, and saves the key and the view', async (t) => {
  const f = await fixture(t);
  const p = phone(t, f);
  await p.connection.start();
  assert.equal(p.view().device, null);
  assert.equal(p.view().link, 'idle');
  await p.connection.pair(f.ready.code);
  const check = await until('the digits', () => p.view().pairing?.check);
  assert.match(check, /^\d{4}$/);
  const { waiting } = await f.do('state');
  assert.equal(waiting.check, check);
  await f.do('confirm', { name: 'My phone' });
  await linked(p, 'connected');
  assert.equal(p.view().pairing, null);
  assert.equal(p.view().name, 'My phone');
  assert.equal(p.view().lang, 'ja');
  assert.ok(p.view().snapshot.jobs.length);
  await until('saved', () => p.storage.peek().view);
  assert.equal(p.storage.peek().device, p.view().device);
  assert.equal(p.storage.peek().privateKey.extractable, false);
  // The office hears that the app is in front.
  await until('front', () => p.sent.some((m) => m.t === 'front' && m.visible));
});

test('a phone that is not paired yet takes the office\'s language, and leaves no connection open', async (t) => {
  const f = await fixture(t, ['--lang', 'en']);
  const p = phone(t, f);
  await p.connection.start();
  await until('the language', () => p.view().lang === 'en');
  assert.equal(p.view().link, 'idle');
  await until('closed', () => p.sockets.every((ws) => ws.readyState === ws.CLOSED));
  assert.deepEqual(p.clock.waits(), []);
  assert.deepEqual(p.sent, []);
});

test('a wrong code is refused and not tried again, and a lost connection says so', async (t) => {
  const f = await fixture(t);
  const p = phone(t, f);
  await p.connection.start();
  await p.connection.pair(f.ready.code === '00000000' ? '11111111' : '00000000');
  await until('refused', () => p.view().pairing?.step === 'failed');
  assert.equal(p.view().pairing.why, 'code');
  assert.deepEqual(p.clock.waits(), []);
  await p.connection.pair((await f.do('code')).code);
  await until('the digits', () => p.view().pairing?.step === 'check');
  await f.do('drop');
  await until('lost', () => p.view().pairing?.why === 'lost');
});

test('giving up on a new code goes back to the office that was paired', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f);
  await p.connection.pair('00000000' === f.ready.code ? '11111111' : '00000000');
  await until('refused', () => p.view().pairing?.why === 'code');
  p.connection.cancelPairing();
  await linked(p, 'connected');
  assert.equal(p.view().pairing, null);
});

test('storage that refuses is said, and the code is not used', async (t) => {
  const f = await fixture(t);
  const storage = memory();
  storage.refuse = true;
  const p = phone(t, f, { storage });
  await p.connection.start();
  assert.equal(p.view().storage, 'refused');
  await p.connection.pair(f.ready.code);
  assert.equal(p.view().pairing.why, 'storage');
  assert.deepEqual(p.sent, []);
});

// ── Connection states ────────────────────────────────────────────────────────

test('it tries again after 1, 2, 4, 8 and then every 15 seconds, and at once when in front or online', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f);
  await f.do('sleep');
  await linked(p, 'closed');
  assert.equal(p.view().closed.why, 'sleep');
  assert.equal(p.view().closed.at, p.clock.now());
  assert.ok(p.view().snapshot, 'the last view stays');
  const delays = [];
  for (let i = 0; i < 6; i++) {
    await until('a retry is set', () => p.clock.waits().length === 1);
    const before = p.sockets.length;
    delays.push(retry(p));
    await until('a try', () => p.sockets.length === before + 1);
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 15000, 15000]);
  for (const nudge of [() => p.connection.front(true), () => p.connection.online()]) {
    await until('a retry is set', () => p.clock.waits().length === 1);
    const before = p.sockets.length;
    nudge();
    await until('at once', () => p.sockets.length === before + 1);
  }
  await f.do('wake');
  await until('a retry is set', () => p.clock.waits().length === 1);
  retry(p);
  await linked(p, 'connected');
  assert.equal(p.view().closed, null);
});

test('quit is said with its time, and a restart brings a new run and a new snapshot', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const runs = [];
  const p = await paired(t, f, { seen: (m) => { if (m.t === 'hello') runs.push(m.run); } });
  await f.do('quit');
  await linked(p, 'closed');
  assert.equal(p.view().closed.why, 'quit');
  await f.do('restart');
  p.connection.front(true);
  await linked(p, 'connected');
  assert.notEqual(runs.at(-1), runs[0]);
  assert.deepEqual(p.view().snapshot.controls, []);
});

test('changes arrive, and a missed update means a new connection and snapshot', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  let swallow = 0;
  const p = await paired(t, f, { hear: (m) => (m.t === 'update' && swallow-- > 0 ? null : m) });
  const before = p.view().snapshot.questions.length;
  await f.do('question');
  await until('a question', () => p.view().snapshot.questions.length === before + 1);
  const made = p.sockets.length;
  swallow = 1;
  await f.do('question');
  await until('a new connection', () => p.sockets.length === made + 1);
  await until('the snapshot', () => p.view().snapshot.questions.length === before + 2 && p.view().link === 'connected');
  // A question goes back as it came, with the labels that were shown.
  const [q] = p.view().snapshot.questions;
  assert.deepEqual(q.ref.labels, q.options.map((o) => o.label));
});

test('with nothing for 30 seconds it is out of date, keeps the time, and connects again', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f);
  const heard = p.view().lastContact;
  assert.equal(heard, p.clock.now());
  await f.do('silence', { ms: 60_000 });
  p.clock.advance(29_999);
  assert.equal(p.view().link, 'connected');
  p.clock.advance(1);
  assert.equal(p.view().link, 'offline');
  assert.equal(p.view().lastContact, heard);
  assert.ok(p.view().snapshot);
  assert.deepEqual(p.clock.waits(), [1000], 'it connects again');
});

test('offline is shown when the network is gone', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f);
  p.connection.offline();
  assert.equal(p.view().link, 'offline');
  p.connection.online();
  await linked(p, 'connected');
});

test('a phone whose clock is an hour off is not out of date, and knows the office time', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f, { clock: fakeClock(Date.now() + 3_600_000) });
  assert.ok(Math.abs(p.view().offset + 3_600_000) < 10_000, String(p.view().offset));
  p.clock.advance(29_000);
  assert.equal(p.view().link, 'connected');
});

test('a removed phone deletes its key and saved view and says so', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f);
  await f.do('remove');
  await linked(p, 'removed');
  assert.equal(p.storage.peek(), null);
  assert.equal(p.view().snapshot, null);
  assert.equal(p.view().device, null);
  assert.deepEqual(p.clock.waits(), []);
});

test('a second tab that paired again keeps its key when the first is told it was removed', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const storage = memory();
  const first = await paired(t, f, { storage });
  const old = first.view().device;
  // Another tab pairs while this one still holds the old connection.
  const other = await paired(t, f);
  await until('saved', () => other.storage.peek().view);
  const anew = other.storage.peek();
  other.connection.stop();
  await storage.save(anew);
  await f.do('remove', { device: old });
  await until('it signs in as the new one', () => first.view().device === anew.device && first.view().link === 'connected');
  assert.equal(storage.peek().device, anew.device);
});

test('the same phone open twice does not fight over the connection', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const storage = memory();
  const first = await paired(t, f, { storage });
  const second = phone(t, f, { storage });
  await second.connection.start();
  await linked(second, 'connected');
  await linked(first, 'replaced');
  assert.deepEqual(first.clock.waits(), []);
  first.connection.front(true);
  await linked(first, 'connected');
});

test('a version that differs reloads once, then asks for an update', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  let v = PHONE_PROTOCOL;
  const p = await paired(t, f, { hear: (m) => (m.t === 'hello' ? { ...m, v } : m) });
  v += 1;
  p.connection.offline();
  p.connection.online();
  await until('a reload', () => p.reload.count === 1);
  p.connection.front(true);
  await linked(p, 'outdated');
  assert.equal(p.reload.count, 1);
  assert.deepEqual(p.clock.waits(), []);
});

test('the saved view has no approval contents, shows before connecting, and forgetting deletes it', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const approval = { id: 'approval-1', agent: 'pig', engine: 'claude', tool: 'Bash', at: 1, until: 2,
    action: { digest: 'abc', cwd: '/x', input: { command: 'a secret thing' } } };
  const storage = memory();
  const p = await paired(t, f, { storage, hear: (m) => (m.t === 'welcome' ? { ...m, snapshot: { ...m.snapshot, approvals: [approval] } } : m) });
  await until('saved', () => storage.peek().view);
  assert.ok(p.view().snapshot.approvals[0].action);
  assert.equal(JSON.stringify(storage.peek().view).includes('a secret thing'), false);
  p.connection.stop();

  await f.do('sleep');
  const next = phone(t, f, { storage });
  await next.connection.start();
  assert.ok(next.view().snapshot.jobs.length);
  assert.ok(next.view().lastContact);
  await next.connection.forget();
  assert.equal(storage.peek(), null);
  assert.equal(next.view().snapshot, null);
});

// ── The scanner ──────────────────────────────────────────────────────────────

/** A QR code as a camera would see it: pixels, with a quiet border. */
function drawn(text, { turn = 0, scale = 6 } = {}) {
  const { modules } = QRCode.create(text);
  const n = modules.size;
  const side = Math.ceil((n + 8) * scale * 1.5);
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const [dx, dy] = [x - side / 2, y - side / 2];
      const col = Math.floor((dx * cos + dy * sin) / scale + n / 2);
      const row = Math.floor((dy * cos - dx * sin) / scale + n / 2);
      if (col >= 0 && col < n && row >= 0 && row < n && modules.get(row, col)) data.set([0, 0, 0], (y * side + x) * 4);
    }
  }
  return { data, width: side, height: side };
}

test('the scanner reads a pairing code for this office, turned too, and no other', () => {
  const { readPairCode } = loadTs('src/phone/scan.ts');
  const origin = 'https://192.168.1.5:47820';
  const code = `${origin}/#/pair/01234567`;
  assert.deepEqual(readPairCode(drawn(code), origin), { code: '01234567' });
  assert.deepEqual(readPairCode(drawn(code, { turn: Math.PI / 2 }), origin), { code: '01234567' });
  assert.deepEqual(readPairCode(drawn(code, { turn: 0.3 }), origin), { code: '01234567' });
  assert.deepEqual(readPairCode(drawn('https://192.168.1.6:47820/#/pair/01234567'), origin), { other: true });
  assert.deepEqual(readPairCode(drawn(`${origin}/#/pair/123`), origin), { other: true });
  assert.deepEqual(readPairCode(drawn('hello'), origin), { other: true });
  assert.equal(readPairCode({ data: new Uint8ClampedArray(400).fill(255), width: 10, height: 10 }, origin), null);
});

// ── What the screens show ────────────────────────────────────────────────────

const job = (id, more) => ({ id, title: id, state: 'open', stage: 'working', openedAt: '2026-01-01T00:00:00Z', pieces: [], events: [], ...more });

test('home lists who is waiting oldest first, then cut off jobs, active jobs and the last ten results', () => {
  const { homeLists } = loadTs('src/phone/model.ts');
  const closed = Array.from({ length: 12 }, (_, i) =>
    job(`done-${i}`, { state: i % 2 ? 'failed' : 'delivered', closedAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z` }));
  const lists = homeLists({
    needs: [{ id: 'b', kind: 'terminal', since: 20 }, { id: 'a', kind: 'question', since: 10 }],
    jobs: [...closed, job('old'), job('cut', { stopped: { agents: ['pig'], seq: 1 } }), job('new', { openedAt: '2026-01-02T00:00:00Z' }),
      job('dismissed', { state: 'dismissed', closedAt: '2026-01-02T00:00:00Z' })]
  });
  assert.deepEqual(lists.waiting.map((n) => n.id), ['a', 'b']);
  assert.deepEqual(lists.cutOff.map((j) => j.id), ['cut']);
  assert.deepEqual(lists.active.map((j) => j.id), ['new', 'old']);
  assert.equal(lists.recent.length, 10);
  assert.equal(lists.recent[0].id, 'done-11');
  assert.deepEqual(lists.earlier.map((j) => j.id), ['dismissed', 'done-1', 'done-0']);
});

test('a job shows who has work on it, and names outlive a temp', () => {
  const { atWork, nameOf, questionOf } = loadTs('src/phone/model.ts');
  const piece = (owner, state) => ({ id: owner, title: owner, owner, state, attempt: 1 });
  assert.deepEqual(atWork(job('j', { pieces: [piece('pig', 'working'), piece('frog', 'finished'), piece('pig', 'assigned'), piece('cat', 'dropped')] })), ['pig']);
  assert.deepEqual(atWork(job('j', { by: 'shark' })), ['shark']);
  const agents = [{ id: 'pig', name: 'Pig' }];
  assert.equal(nameOf(agents, 'pig'), 'Pig');
  assert.equal(nameOf(agents, 'temp', job('j', { names: { temp: 'Temp' } })), 'Temp');
  assert.equal(nameOf(agents, 'gone'), 'gone');
  const ref = { q: 'Which?', askedAt: 'x', labels: ['A'] };
  const questions = [{ taskId: 't', ref: { q: 'Which?', askedAt: 'y' } }, { taskId: 't', ref }];
  assert.equal(questionOf(questions, { id: 'n', kind: 'question', since: 1, question: { taskId: 't', ref } }), questions[1]);
});

test('a page has an address, and the pairing code is read only from its own', () => {
  const { routeOf, hrefOf, pairCodeIn } = loadTs('src/phone/routes.ts');
  assert.deepEqual(routeOf(''), { page: 'home' });
  assert.deepEqual(routeOf('#/settings'), { page: 'settings' });
  assert.deepEqual(routeOf(hrefOf('job', 'job-1')), { page: 'job', id: 'job-1' });
  assert.deepEqual(routeOf(hrefOf('question', 'q/1 %')), { page: 'question', id: 'q/1 %' });
  assert.deepEqual(routeOf('#/pair/01234567'), { page: 'pair', code: '01234567' });
  assert.deepEqual(routeOf('#/pair/12'), { page: 'pair', code: null });
  assert.deepEqual(routeOf('#/job/%E0%A4%A'), { page: 'home' });
  assert.equal(pairCodeIn('#/pair/123456789'), null);
});

// ── From the review ──────────────────────────────────────────────────────────

test('waking with the office out of reach never shows the old picture as connected', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f);
  await f.do('silence', { ms: 60_000 });
  p.clock.sleep(3_600_000);
  p.connection.front(true);
  assert.equal(p.view().link, 'offline');
});

test('coming back connects again at once, however lately the office was heard', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f);
  const made = p.sockets.length;
  // In front all along: the connection is kept.
  p.connection.front(true);
  assert.equal(p.view().link, 'connected');
  assert.equal(p.sockets.length, made);
  p.connection.front(false);
  // The phone may have dropped it without a word while it was away.
  p.connection.front(true);
  assert.equal(p.view().link, 'connecting');
  assert.ok(p.view().snapshot, 'the last view stays');
  await linked(p, 'connected');
  assert.equal(p.sockets.length, made + 1);
});

test('the page asks the browser not to translate it', () => {
  const page = fs.readFileSync(path.resolve(__dirname, '..', 'src/phone/index.html'), 'utf8');
  assert.match(page, /<meta name="google" content="notranslate" \/>/);
});

test('a connection given up right after contact is connecting, not connected', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = await paired(t, f);
  await p.connection.pair(f.ready.code === '00000000' ? '11111111' : '00000000');
  await until('refused', () => p.view().pairing?.why === 'code');
  await f.do('silence', { ms: 60_000 });
  p.connection.cancelPairing();
  assert.equal(p.view().link, 'connecting');
  await wait(100);
  assert.equal(p.view().link, 'connecting');
});

test('a tab that was replaced takes no notice of the network coming and going', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const storage = memory();
  const first = await paired(t, f, { storage });
  first.connection.front(false);
  const second = phone(t, f, { storage });
  await second.connection.start();
  await linked(second, 'connected');
  await linked(first, 'replaced');
  const sockets = first.sockets.length;
  first.connection.offline();
  assert.equal(first.view().link, 'replaced');
  first.connection.online();
  await wait(200);
  assert.equal(first.view().link, 'replaced');
  assert.equal(first.sockets.length, sockets);
});

test('a person\'s Forget deletes what is saved, whichever device that is by now', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const storage = memory();
  const p = await paired(t, f, { storage });
  await storage.save({ ...storage.peek(), device: 'another-tabs-device' });
  await p.connection.forget();
  assert.equal(storage.peek(), null);
  assert.equal(p.view().device, null);
});

test('a Forget that can\'t delete says so and doesn\'t claim to be forgotten', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const storage = memory();
  const p = await paired(t, f, { storage });
  const forget = storage.forget;
  storage.forget = async () => { throw new Error('no'); };
  await p.connection.forget();
  assert.equal(p.view().storage, 'kept');
  assert.ok(p.view().device);
  await linked(p, 'connected');
  assert.equal(p.view().storage, 'kept', 'a later save must not hide it');
  storage.forget = forget;
  await p.connection.forget();
  assert.equal(p.view().storage, 'ok');
  assert.equal(p.view().device, null);
});

test('a removed phone whose key can\'t be deleted says so', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const storage = memory();
  const p = await paired(t, f, { storage });
  storage.forget = async () => { throw new Error('no'); };
  await f.do('remove');
  await linked(p, 'removed');
  assert.equal(p.view().storage, 'kept');
});

test('a good save after a refused one takes the warning away', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const storage = memory();
  const p = await paired(t, f, { storage });
  await until('saved', () => storage.peek().view);
  const keep = storage.keep;
  storage.keep = async () => { throw new Error('once'); };
  await f.do('question');
  await until('refused', () => p.view().storage === 'refused');
  storage.keep = keep;
  await f.do('question');
  await until('saved again', () => p.view().storage === 'ok');
});

test('the note that the app was reloaded is cleared when the office speaks this version', async (t) => {
  const f = await fixture(t, ['--auto-pair']);
  const p = phone(t, f);
  p.reload.once();
  let done = 0;
  const clear = p.reload.done;
  p.reload.done = () => { done++; clear.call(p.reload); };
  await p.connection.start();
  await until('the note cleared', () => done > 0);
});

test('a fixture started for a test goes when the test run is killed', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-app-'));
  const script = `const c = require('node:child_process').spawn(process.execPath, [${JSON.stringify(SERVE)}, '--address', '127.0.0.1', '--port', '0', '--control', '0'],
    { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] }); c.stdout.once('data', () => console.log(c.pid));`;
  const env = { ...process.env, TMPDIR: dir, HOME: dir, USERPROFILE: dir };
  const parent = spawn(process.execPath, ['-e', script], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  parent.stdout.on('data', (d) => { out += d; });
  const pid = Number(await until('the fixture', () => out.includes('\n') && out.trim()));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  t.after(() => { parent.kill('SIGKILL'); if (alive()) process.kill(pid, 'SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
  parent.kill('SIGKILL');
  await until('the fixture gone', () => !alive());
});

// ── Commands, through the fixture's real gate ────────────────────────────────

const { PhoneCommands } = loadTs('src/phone/commands.ts');

/** A paired phone that may give instructions, with its commands. */
async function commanding(t, more = []) {
  const f = await fixture(t, ['--auto-pair', ...more]);
  const p = await paired(t, f);
  await f.do('permit', { can: ['command'] });
  await until('permitted', () => p.view().can.includes('command'));
  let made = 0;
  const commands = new PhoneCommands({ connection: p.connection, now: p.clock.now, newId: () => `from-the-phone-${++made}` });
  const at = () => commands.list().at(-1);
  const told = () => p.sent.filter((m) => m.t === 'command');
  return { f, p, commands, at, told, agent: (id) => p.view().snapshot.agents.find((a) => a.id === id) };
}

test('each command reaches the office and says how it ended', async (t) => {
  const { f, p, commands, at, agent } = await commanding(t);
  const applied = (what) => until(`${what}, at ${JSON.stringify(at())}`, () => at()?.stage === 'applied');
  commands.send({ a: 'tell-bear', text: 'Tidy the docs' });
  await applied('tell');
  await until('the job', () => p.view().snapshot.jobs.some((j) => j.sent === at().id));

  const question = p.view().snapshot.questions[0];
  commands.send({ a: 'answer', taskId: question.taskId, ref: question.ref, text: question.options[1].label, chosen: [1] });
  await applied('answer');
  await until('the question to close', () => p.view().snapshot.questions.every((q) => q.taskId !== question.taskId));

  const { id, start } = agent('pig');
  commands.send({ a: 'pause', agent: id, start });
  await applied('pause');
  await until('paused', () => p.view().snapshot.controls.find((c) => c.agent === 'pig')?.paused);
  commands.send({ a: 'resume', agent: id, start });
  await applied('resume');
  commands.send({ a: 'stop', agent: id, start });
  await until('the stop', () => at().stage === 'acknowledged');
  await f.do('step', { agent: id });
  await applied('stop');
  commands.send({ a: 'steer', agent: id, start, text: 'Test it first' });
  await until('the steer', () => at().stage === 'acknowledged');
  // The fixture's own note was queued before it.
  commands.send({ a: 'resume', agent: id, start });
  await applied('resume again');
  await f.do('step', { agent: id });
  await f.do('step', { agent: id });
  await until('the steer to land', () => commands.latest({ a: 'steer', agent: id }).stage === 'applied');

  const job = p.view().snapshot.jobs.find((j) => j.stopped);
  commands.send({ a: 'go-on', job: job.id, stoppedSeq: job.stopped.seq });
  await applied('go on');
  await until('going on', () => !p.view().snapshot.jobs.find((j) => j.id === job.id).stopped);
});

test('a connection lost in the middle of a command: the phone asks, and sends nothing again', async (t) => {
  const { f, p, commands, at, told } = await commanding(t);
  await f.do('delay', { stage: 'run', ms: 300 });
  commands.send({ a: 'tell-bear', text: 'Once' });
  await until('acknowledged', () => at().stage === 'acknowledged');
  await f.do('drop');
  await linked(p, 'offline');
  await wait(400);
  retry(p);
  await until('applied', () => at().stage === 'applied');
  assert.equal(told().length, 1);
  assert.ok(p.sent.some((m) => m.t === 'ask' && m.ids.includes(at().id)));
  assert.deepEqual(p.storage.peek().open, []);
});

test('the app dies before a step: after it starts again the phone hears it is unknown', async (t) => {
  const { f, p, commands, at, told } = await commanding(t);
  await f.do('halt-at', { stage: 'run' });
  commands.send({ a: 'tell-bear', text: 'Once' });
  await linked(p, 'closed');
  await f.do('restart');
  retry(p);
  await until('unknown', () => at().stage === 'unknown');
  assert.equal(told().length, 1);
});
