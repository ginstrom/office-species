'use strict';
// The phone's side of alerts: the switches (src/phone/alerts.ts) on a made-up platform, the connection against
// the fixture, where a tapped alert leads, and the service worker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { webcrypto, X509Certificate } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const WebSocket = require('ws');
const loadTs = require('./load-ts.cjs');
const { createPushService } = require('../tools/phone-fixture/push.cjs');

const { PhoneAlerts } = loadTs('src/phone/alerts.ts');
const { PhoneConnection } = loadTs('src/phone/connection.ts');
const { openTarget } = loadTs('src/phone/model.ts');
const { routeOf } = loadTs('src/phone/routes.ts');

const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p', auth: 'a' } };
const tick = () => new Promise((resolve) => setImmediate(resolve));

// ── The switches ─────────────────────────────────────────────────────────────

function switches(over = {}) {
  let view = { link: 'idle', alerts: null };
  const listeners = new Set();
  const timers = new Map();
  let next = 0;
  const env = {
    sent: [], asked: [], cleared: 0, dropped: 0, subscription: null, visible: true,
    platform: {
      askForAlerts: async (key) => { env.asked.push(key); return { ok: true, subscription: SUB }; },
      currentSubscription: async () => env.subscription,
      ...over
    },
    set(changes) {
      view = { ...view, ...changes };
      for (const cb of [...listeners]) cb();
    },
    /** The office's `welcome`. */
    welcome(kinds = [], stopped = false) { env.set({ link: 'connected', alerts: { key: 'office-key', kinds, stopped } }); },
    timePasses() { for (const [id, cb] of [...timers]) if (timers.delete(id)) cb(); }
  };
  env.alerts = new PhoneAlerts({
    connection: {
      view: () => view,
      subscribe: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
      setAlerts: (kinds, subscription) => env.sent.push([kinds, subscription])
    },
    platform: env.platform,
    clock: { setTimeout: (cb) => { timers.set(++next, cb); return next; }, clearTimeout: (id) => timers.delete(id) },
    visible: () => env.visible,
    clear: () => { env.cleared++; },
    unsubscribe: () => (env.unsubscribe ?? (async () => { env.dropped++; }))()
  });
  env.state = () => env.alerts.state();
  return env;
}

test('turning a kind on asks from the tap itself, and tells the office', async () => {
  const env = switches();
  env.welcome();
  env.alerts.set('decision', true);
  // Before anything is awaited, while the tap still counts.
  assert.deepEqual(env.asked, ['office-key']);
  assert.equal(env.state().busy, true);
  await tick();
  assert.deepEqual(env.sent, [[['decision'], SUB]]);
  assert.equal(env.state().busy, false);
  env.welcome(['decision']);
  assert.deepEqual(env.state().on, ['decision']);
  assert.equal(env.state().problem, null);
});

for (const [what, askForAlerts] of [
  ['rejects', async () => { throw new Error('no push service'); }],
  ['never answers', () => new Promise(() => {})]
]) {
  test(`asking that ${what} says alerts couldn't be turned on`, async () => {
    const env = switches({ askForAlerts });
    env.welcome();
    env.alerts.set('failure', true);
    await tick();
    env.timePasses();
    await tick();
    assert.deepEqual(env.state().problem, { why: 'failed', steps: [] });
    assert.equal(env.state().busy, false);
    assert.deepEqual(env.sent, []);
  });
}

test('a refusal says why, with the steps for it', async () => {
  const env = switches({ askForAlerts: async () => ({ ok: false, why: 'denied', steps: ['android.alerts'] }) });
  env.welcome();
  env.alerts.set('decision', true);
  await tick();
  assert.deepEqual(env.state().problem, { why: 'denied', steps: ['android.alerts'] });
  assert.deepEqual(env.sent, []);
});

test('an office that takes none of it is said to have failed', async () => {
  const env = switches();
  env.welcome();
  env.alerts.set('decision', true);
  await tick();
  env.welcome([]);
  assert.deepEqual(env.state().problem, { why: 'failed', steps: [] });
});

test('turning kinds off keeps the subscription while one is left, and drops it with the last', async () => {
  const env = switches();
  env.subscription = SUB;
  env.welcome(['decision', 'delivery']);
  await tick();
  env.sent.length = 0;
  env.alerts.set('delivery', false);
  await tick();
  env.welcome(['decision']);
  env.alerts.set('decision', false);
  await tick();
  assert.deepEqual(env.sent, [[['decision'], SUB], [[], null]]);
});

test('each time the app connects it sends the subscription it has now, and clears the alerts shown', async () => {
  const env = switches();
  env.subscription = SUB;
  env.welcome(['delivery']);
  await tick();
  assert.deepEqual(env.sent, [[['delivery'], SUB]]);
  assert.equal(env.cleared, 1);
  // The office's answer is another welcome, not another connection.
  env.welcome(['delivery']);
  await tick();
  assert.equal(env.sent.length, 1);
  env.set({ link: 'connecting' });
  env.subscription = { ...SUB, endpoint: `${SUB.endpoint}2` };
  env.welcome(['delivery']);
  await tick();
  assert.equal(env.sent[1][1].endpoint, `${SUB.endpoint}2`);
  assert.equal(env.cleared, 2);
});

test('an app that connects behind another keeps the alerts shown until somebody looks', async () => {
  const env = switches();
  env.subscription = SUB;
  env.visible = false;
  env.welcome(['decision']);
  env.set({ link: 'connecting' });
  env.welcome(['decision']);
  await tick();
  assert.equal(env.cleared, 0);
  assert.equal(env.sent.length, 2, 'the office still hears of the subscription');
  env.visible = true;
  env.alerts.front(true);
  assert.equal(env.cleared, 1);
  env.visible = false;
  env.alerts.front(false);
  assert.equal(env.cleared, 1);
});

test('coming to the front before it has connected clears them once it shows what is so now', async () => {
  const env = switches();
  env.welcome(['decision']);
  env.set({ link: 'connecting' });
  env.cleared = 0;
  env.alerts.front(true);
  assert.equal(env.cleared, 0);
  env.welcome(['decision']);
  assert.equal(env.cleared, 1);
});

test('alerts the office has stopped come back by opening the app, if the phone still has a subscription', async () => {
  const env = switches();
  env.subscription = SUB;
  env.welcome(['decision'], true);
  await tick();
  assert.deepEqual(env.sent, [[['decision'], SUB]]);
});

for (const [what, currentSubscription] of [
  ['is gone', async () => null], ['rejects', async () => { throw new Error('x'); }], ['never answers', () => new Promise(() => {})]
]) {
  test(`a subscription that ${what}: the switches show off, and it is said`, async () => {
    const env = switches({ currentSubscription });
    env.welcome(['decision']);
    await tick();
    env.timePasses();
    await tick();
    assert.deepEqual(env.sent, []);
    assert.deepEqual(env.state().on, []);
    assert.equal(env.state().stopped, true);
    // A tap turns on what was on, and what was tapped.
    env.alerts.set('delivery', true);
    await tick();
    assert.deepEqual(env.sent, [[['decision', 'delivery'], SUB]]);
  });
}

test('a kind turned off never takes the subscription away from the ones that stay', async () => {
  let fail = null;
  const env = switches({ currentSubscription: async () => (fail ? fail() : SUB) });
  env.welcome(['decision', 'delivery']);
  await tick();
  for (fail of [async () => { throw new Error('x'); }, async () => null]) {
    env.sent.length = 0;
    env.welcome(['decision', 'delivery']);
    env.alerts.set('delivery', false);
    await tick();
    assert.deepEqual(env.sent, [[['decision'], SUB]], 'the one heard last');
  }
});

test('with no subscription ever heard of, a kind is not turned off by sending none', async () => {
  const env = switches({ currentSubscription: () => new Promise(() => {}) });
  env.welcome(['decision', 'delivery']);
  env.alerts.set('delivery', false);
  env.timePasses();
  await tick();
  assert.deepEqual(env.sent, []);
  assert.deepEqual(env.state().problem, { why: 'failed', steps: [] });
});

test('the last kind turned off while the app is still looking is not turned on again', async () => {
  const answers = [];
  const env = switches({ currentSubscription: () => new Promise((resolve) => answers.push(resolve)) });
  env.welcome(['decision']);
  env.alerts.set('decision', false);
  answers[0](SUB);
  await tick();
  assert.deepEqual(env.sent, [[[], null]]);
});

test('two kinds turned off before the office has answered both stay off', async () => {
  const env = switches();
  env.subscription = SUB;
  env.welcome(['decision', 'failure', 'delivery']);
  await tick();
  env.sent.length = 0;
  env.alerts.set('decision', false);
  await tick();
  env.alerts.set('failure', false);
  await tick();
  assert.deepEqual(env.sent.at(-1), [['delivery'], SUB]);
});

test('forgetting the office drops the subscription, and a phone that can\'t still forgets', async () => {
  const env = switches();
  await env.alerts.forget();
  assert.equal(env.dropped, 1);
  env.unsubscribe = async () => { throw new Error('x'); };
  await env.alerts.forget();
});

// ── The browser's subscription ───────────────────────────────────────────────

async function inBrowser(existingKey, run) {
  const env = { dropped: 0, subscribed: [] };
  let existing = existingKey && {
    options: { applicationServerKey: new Uint8Array(Buffer.from(existingKey, 'base64url')).buffer },
    unsubscribe: async () => { env.dropped++; existing = null; return true; },
    toJSON: () => SUB
  };
  const pushManager = {
    getSubscription: async () => existing,
    // As a browser does: another key than the one it holds is refused.
    subscribe: async ({ applicationServerKey }) => {
      if (existing && Buffer.from(existing.options.applicationServerKey).toString('base64url') !== applicationServerKey) throw new Error('InvalidStateError');
      env.subscribed.push(applicationServerKey);
      return { toJSON: () => SUB };
    }
  };
  const had = ['window', 'navigator', 'Notification'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  put('window', { PushManager: function () {} });
  put('navigator', { serviceWorker: { ready: Promise.resolve({ pushManager }) } });
  put('Notification', { requestPermission: async () => 'granted' });
  try {
    await run(env, loadTs('src/phone/platform/browser.ts'));
  } finally {
    for (const [name, was] of had) {
      if (was) Object.defineProperty(globalThis, name, was);
      else delete globalThis[name];
    }
  }
}

const OLD = Buffer.alloc(65, 1).toString('base64url');
const NEW = Buffer.alloc(65, 2).toString('base64url');

test('a subscription made for another office key is dropped and made again', async () => {
  await inBrowser(OLD, async (env, { browser }) => {
    assert.equal((await browser.askForAlerts(NEW)).ok, true);
    assert.deepEqual([env.dropped, env.subscribed], [1, [NEW]]);
  });
  await inBrowser(NEW, async (env, { browser }) => {
    assert.equal((await browser.askForAlerts(NEW)).ok, true);
    assert.equal(env.dropped, 0);
  });
});

test('the subscription can be dropped', async () => {
  await inBrowser(OLD, async (env, { dropSubscription }) => {
    await dropSubscription();
    await dropSubscription();
    assert.equal(env.dropped, 1);
  });
});

// ── The connection ───────────────────────────────────────────────────────────

async function until(what, check, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = check();
    if (got) return got;
    assert.ok(Date.now() < end, `never happened: ${what}`);
    await wait(10);
  }
}

async function fixture(t, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-app-alerts-'));
  const env = { ...process.env, TMPDIR: dir, HOME: dir, USERPROFILE: dir };
  const child = spawn(process.execPath, [path.resolve(__dirname, '../tools/phone-fixture/serve.cjs'),
    '--address', '127.0.0.1', '--port', '0', '--control', '0', '--auto-pair', ...args], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.resume();
  const exit = new Promise((resolve) => child.on('exit', resolve));
  t.after(async () => {
    child.kill('SIGTERM');
    await exit;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  await until('ready', () => out.includes('\n'), 60_000);
  const ready = JSON.parse(out.split('\n')[0]);
  const run = async (what, more = {}) => {
    const body = await (await fetch(ready.control, { method: 'POST', body: JSON.stringify({ do: what, ...more }) })).json();
    assert.ok(body.ok, `${what}: ${body.error}`);
  };
  return { ready, do: run, ca: new X509Certificate(fs.readFileSync(ready.rootFile)).toString(), origin: new URL(ready.url).origin };
}

test('a phone turns alerts on, hears it from the office, and a tapped alert is looked up once it connects', async (t) => {
  const service = await createPushService();
  t.after(() => service.close());
  const f = await fixture(t, ['--lang', 'en', '--push-to', service.url]);
  const timers = new Map();
  const sent = [];
  let next = 0;
  let saved = null;
  const sockets = [];
  const connection = new PhoneConnection({
    origin: f.origin, kind: 'other', subtle: webcrypto.subtle, reload: { once: () => false, done() {} },
    clock: { now: Date.now, setTimeout: (cb, ms) => { timers.set(++next, { cb, ms }); return next; }, clearTimeout: (id) => timers.delete(id) },
    storage: { load: async () => saved, save: async (s) => { saved = s; }, keep: async () => {}, forget: async () => true },
    socket: (url) => {
      const ws = new WebSocket(url, { ca: f.ca, origin: f.origin });
      const link = { send: (s) => { sent.push(JSON.parse(s)); ws.send(s); }, close: () => ws.close(), onmessage: null, onclose: null };
      ws.on('message', (data) => link.onmessage?.({ data: data.toString() }));
      ws.on('error', () => {});
      ws.on('close', () => link.onclose?.());
      sockets.push(ws);
      return link;
    }
  });
  t.after(() => { connection.stop(); for (const ws of sockets) ws.terminate(); });
  await connection.start();
  await connection.pair(f.ready.code);
  await until('connected', () => connection.view().link === 'connected');
  assert.deepEqual(connection.view().alerts.kinds, []);

  connection.setAlerts(['decision'], service.subscription());
  await until('on', () => connection.view().alerts.kinds.length === 1);
  // With the app in front there would be none.
  connection.front(false);
  await f.do('alert', { kind: 'decision' });
  const push = await until('a push', () => service.received[0]);
  const alert = push.message.notification.tag;

  // Tapped: the app comes to the front. Asked for while cut off, it goes once the office is there.
  connection.front(true);
  connection.offline();
  connection.openAlert(alert);
  assert.equal(connection.view().opened, null);
  connection.online();
  const opened = await until('where it leads', () => connection.view().opened);
  assert.equal(opened.alert, alert);
  assert.ok(opened.need);
  assert.match(openTarget(opened, connection.view().snapshot), /^#\/question\//);

  // Each beat, an app in front says so again, or the office stops believing it.
  const fronts = () => sent.filter((m) => m.t === 'front' && m.visible).length;
  const before = fronts();
  await until('a beat', () => fronts() > before, 40_000);
});

// ── Where a tapped alert leads ───────────────────────────────────────────────

test('the address of an alert', () => {
  assert.deepEqual(routeOf('#/open/AbC_123-xyz'), { page: 'open', id: 'AbC_123-xyz' });
  for (const bad of ['#/open', '#/open/short', '#/open/has space in it', `#/open/${'a'.repeat(65)}`]) assert.deepEqual(routeOf(bad), { page: 'home' }, bad);
});

test('an alert opens what it was about, or the page that says it is over', () => {
  const snapshot = {
    needs: [
      { id: 'need-q', kind: 'question' }, { id: 'need-t', kind: 'terminal', agent: 'pig' }, { id: 'need-h', kind: 'held', agent: 'a b' }
    ],
    jobs: [{ id: 'job-1' }]
  };
  const to = (opened) => openTarget({ alert: 'x', ...opened }, snapshot);
  assert.equal(to({ need: 'need-q', job: 'job-1' }), '#/question/need-q');
  assert.equal(to({ need: 'need-t' }), '#/agent/pig');
  assert.equal(to({ need: 'need-h' }), '#/agent/a%20b');
  assert.equal(to({ job: 'job-1' }), '#/job/job-1');
  // Answered by now: the job says how it went.
  assert.equal(to({ need: 'need-gone', job: 'job-1' }), '#/job/job-1');
  assert.equal(to({ need: 'need-gone' }), '#/question/need-gone');
  assert.equal(to({ job: 'job-gone' }), '#/job/job-gone');
  assert.equal(to({}), '#/');
});

// ── The page ─────────────────────────────────────────────────────────────────

test('the settings show a switch for each kind, what went wrong, and the steps for it', () => {
  const words = { t: (key) => key, i18n: { language: 'en' } };
  const { Settings } = loadTs('src/phone/screens/Settings.tsx', { 'react-i18next': { useTranslation: () => words }, '../text': { Said: () => null } });
  const view = { name: 'Phone', can: [], link: 'connected', alerts: { key: 'k', kinds: ['decision'], stopped: false } };
  const render = (state, kind = 'android') => renderToStaticMarkup(React.createElement(Settings, {
    view, kind, forget() {}, alerts: { state: () => state, subscribe: () => () => {}, set() {} }
  }));
  const page = render({ busy: false, on: ['decision'], stopped: false, problem: null });
  assert.equal(page.match(/role="switch"/g).length, 3);
  assert.match(page, /aria-checked="true"[^>]*>.*?phone\.alerts\.decision/);
  assert.doesNotMatch(page, /phone\.alerts\.(failed|stopped|denied)/);
  assert.match(render({ busy: false, on: [], stopped: true, problem: null }), /phone\.alerts\.stopped/);
  const refused = render({ busy: false, on: [], stopped: false, problem: { why: 'denied', steps: ['android.alerts'] } });
  assert.match(refused, /phone\.alerts\.denied.*native\.phone\.steps\.android\.alerts/);
  assert.match(render({ busy: true, on: [], stopped: false, problem: null }), /disabled=""/);
  // Android doesn't tell a page that its notifications were turned off in Settings.
  const on = { busy: false, on: ['decision'], stopped: false, problem: null };
  assert.match(render(on), /phone\.alerts\.androidOff/);
  assert.doesNotMatch(render({ ...on, on: [] }), /androidOff/);
  assert.doesNotMatch(render(on, 'ios'), /androidOff/);
});

// ── The service worker ───────────────────────────────────────────────────────

function worker(windows = []) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/phone/sw.js'), 'utf8').replace('__CACHE__', '"c"').replace('__FILES__', '["/"]');
  const on = {};
  const env = { shown: [], badges: [], opened: [] };
  const self = {
    addEventListener: (name, cb) => { on[name] = cb; },
    registration: { showNotification: async (title, options) => { env.shown.push([title, options]); } },
    navigator: { setAppBadge: async (n) => { env.badges.push(n); }, clearAppBadge: async () => { env.badges.push(0); } },
    clients: { matchAll: async () => windows, openWindow: async (url) => { env.opened.push(url); } }
  };
  new Function('self', 'caches', 'fetch', 'location', 'setTimeout', 'clearTimeout', 'Response', src)(
    self, {}, async () => {}, { origin: 'https://x' }, setTimeout, clearTimeout, {});
  env.send = async (name, more) => {
    let done;
    on[name]({ ...more, waitUntil: (p) => { done = p; } });
    await done;
  };
  return env;
}

const DECLARED = {
  web_push: 8030,
  notification: { title: 'Office Species', body: 'Someone needs an answer', tag: 'alert-12345', navigate: 'https://x/#/open/alert-12345', lang: 'en' },
  app_badge: 2
};

test('a push is shown under its tag, so a copy replaces it without a sound, and the badge follows', async () => {
  const env = worker();
  await env.send('push', { data: { json: () => DECLARED } });
  assert.deepEqual(env.shown, [['Office Species', {
    body: 'Someone needs an answer', tag: 'alert-12345', lang: 'en', icon: '/icon.png', data: { navigate: DECLARED.notification.navigate }
  }]]);
  assert.deepEqual(env.badges, [2]);
});

test('a push that can\'t be read still shows something, as the browser requires', async () => {
  const env = worker();
  await env.send('push', { data: { json: () => { throw new Error('not JSON'); } } });
  assert.equal(env.shown.length, 1);
  assert.equal(env.shown[0][0], 'Office Species');
});

test('a tap brings the open app to the page, or opens it there', async () => {
  const said = [];
  const open = worker([{ postMessage: (m) => said.push(m), focus: async () => said.push('focus') }]);
  let closed = 0;
  const tap = (navigate) => ({ notification: { data: { navigate }, close: () => closed++ } });
  await open.send('notificationclick', tap('https://x/#/open/alert-12345'));
  assert.deepEqual(said, [{ open: '#/open/alert-12345' }, 'focus']);
  const shut = worker();
  await shut.send('notificationclick', tap('https://x/#/open/alert-12345'));
  await shut.send('notificationclick', tap('https://elsewhere.example/#/open/alert-12345'));
  // Shown by the system itself, with no data of ours.
  await shut.send('notificationclick', { notification: { navigate: 'https://x/#/open/alert-6789', close() {} } });
  assert.deepEqual(shut.opened, ['/#/open/alert-12345', '/#/', '/#/open/alert-6789']);
  assert.equal(closed, 3);
});
