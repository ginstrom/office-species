'use strict';
// The phone's side of alerts: the switches (src/phone/alerts.ts) on a made-up platform, end-to-end
// Web Push over the Cloudflare relay stand-in, where a tapped alert leads, and the service worker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const WebSocket = require('ws');
const loadTs = require('./load-ts.cjs');
const { softwareKeys } = require('./phone-keys.cjs');
/** The secure chip of every phone here: keys go by pairing, so they never meet. */
const HARDWARE = softwareKeys();
const { scan } = require('./phone-pairing.cjs');
const { createPushService, toStandIn } = require('../tools/phone-fixture/push.cjs');

const { PhoneAlerts } = loadTs('src/phone/alerts.ts');
const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const { openTarget } = loadTs('src/shared/phoneClient/model.ts');
const { routeOf } = loadTs('src/shared/phoneClient/routes.ts');
const { createAlertOutbox, makePushKeys, takeAlertMessage } = loadTs('src/main/phone/alerts.ts');
const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
const { createRelayClient } = loadTs('src/main/phone/relayClient.ts');
const { createSessions } = loadTs('src/main/phone/sessions.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');

const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p', auth: 'a' } };
const tick = () => new Promise((resolve) => setImmediate(resolve));

// ── The switches ─────────────────────────────────────────────────────────────

function switches(over = {}) {
  let view = { link: 'idle', alerts: null };
  const listeners = new Set();
  const replaced = new Set();
  const timers = new Map();
  let next = 0;
  const env = {
    sent: [], n: 0, asked: [], cleared: 0, dropped: 0, subscription: null, visible: true,
    platform: {
      askForAlerts: async (key) => { env.asked.push(key); return { ok: true, subscription: SUB }; },
      currentSubscription: async () => env.subscription,
      ...over
    },
    set(changes) {
      view = { ...view, ...changes };
      for (const cb of [...listeners]) cb();
    },
    /** Paired with another computer in place of this one. */
    replaced() { env.set({ link: 'connecting', alerts: null }); for (const cb of [...replaced]) cb(); },
    /** What the office has, having taken all that was sent, or as far as `n`. */
    welcome(kinds = [], stopped = false, n = env.n) { env.set({ link: 'connected', alerts: { key: 'office-key', kinds, stopped, n } }); },
    timePasses() { for (const [id, cb] of [...timers]) if (timers.delete(id)) cb(); }
  };
  env.alerts = new PhoneAlerts({
    connection: {
      view: () => view,
      subscribe: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
      onReplaced: (cb) => { replaced.add(cb); return () => replaced.delete(cb); },
      setAlerts: (kinds, subscription) => { env.sent.push([kinds, subscription]); return ++env.n; }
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

test('an answer to an earlier change, or a new welcome without the last one, doesn\'t end the wait for it', async () => {
  const env = switches();
  env.welcome();
  env.alerts.set('decision', true);
  await tick();
  env.alerts.set('failure', true);
  await tick();
  env.welcome(['decision'], false, 1);
  env.welcome(['decision'], false, 1);
  assert.equal(env.state().problem, null, 'the second has not failed');
  env.alerts.set('delivery', true);
  await tick();
  assert.deepEqual(env.sent.at(-1)[0], ['decision', 'failure', 'delivery']);
  // The answer to the last one, and it has less: now something did fail, and the next change goes on from there.
  env.welcome(['decision'], false, 3);
  assert.deepEqual(env.state().problem, { why: 'failed', steps: [] });
  env.alerts.set('delivery', true);
  await tick();
  assert.deepEqual(env.sent.at(-1)[0], ['decision', 'delivery']);
});

test('the first welcome of a new connection ends the wait, whatever number it has', async () => {
  const env = switches();
  env.welcome(['decision']);
  await tick();
  env.alerts.set('failure', true);
  await tick();
  env.set({ link: 'connecting' });
  env.subscription = SUB;
  env.welcome(['decision'], false, 0);
  assert.deepEqual([env.state().on, env.state().problem], [['decision'], { why: 'failed', steps: [] }]);
  await tick();
  assert.deepEqual(env.sent.at(-1)[0], ['decision'], 'what was lost is not sent again');
});

test('forgetting the office drops the subscription, and a phone that can\'t still forgets', async () => {
  const env = switches();
  await env.alerts.forget();
  assert.equal(env.dropped, 1);
  env.unsubscribe = async () => { throw new Error('x'); };
  await env.alerts.forget();
});

test('another computer in place of this one drops the subscription before alerts can be turned on for it', async () => {
  for (const end of ['resolve', 'reject', 'throws', 'never']) {
    const env = switches();
    env.welcome(['decision']);
    let finish;
    env.unsubscribe = () => {
      env.dropped++;
      if (end === 'throws') throw new Error('x');
      return new Promise((resolve, reject) => { finish = { resolve, reject }[end]; });
    };
    env.replaced();
    assert.equal(env.dropped, 1, end);
    env.welcome();
    if (end !== 'throws') {
      // One made now would be dropped with the old one.
      env.alerts.set('delivery', true);
      assert.deepEqual(env.asked, [], end);
      if (finish) finish(new Error('x'));
      else env.timePasses();
    }
    await tick();
    await tick();
    assert.equal(env.state().busy, false, end);
    env.alerts.set('delivery', true);
    await tick();
    assert.deepEqual(env.sent, [[['delivery'], SUB]], end);
  }
});

test('an answer to turning alerts on for the last computer isn\'t sent to the next', async () => {
  let answer;
  const env = switches({ askForAlerts: () => new Promise((resolve) => { answer = resolve; }) });
  env.welcome();
  env.alerts.set('decision', true);
  env.replaced();
  env.welcome();
  answer({ ok: true, subscription: SUB });
  await tick();
  assert.deepEqual(env.sent, []);
});

test('alerts offer dismissal persists and resets on forget, and set() ignores offline clicks', async () => {
  let stored;
  const env = switches({
    // extra deps wired via new PhoneAlerts directly
  });
  const prefsAlerts = new PhoneAlerts({
    connection: {
      view: () => ({ link: 'offline', alerts: { key: 'k', kinds: [], stopped: false } }),
      subscribe: () => () => {},
      onReplaced: () => () => {},
      setAlerts: () => { env.sent.push('unexpected'); }
    },
    platform: env.platform,
    clock: { setTimeout: () => 1, clearTimeout: () => {} },
    visible: () => true,
    clear: () => {},
    unsubscribe: async () => {},
    prefs: { get: () => stored, set: (v) => { stored = v; } }
  });
  prefsAlerts.set('decision', true);
  assert.equal(env.sent.length, 0);
  assert.equal(prefsAlerts.state().offerDismissed, false);
  prefsAlerts.dismissOffer();
  assert.equal(prefsAlerts.state().offerDismissed, true);
  assert.equal(stored, false);
  await prefsAlerts.forget();
  assert.equal(prefsAlerts.state().offerDismissed, false);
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

const PWA_ORIGIN = 'https://phone.officespecies.com';

async function until(what, check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = check();
    if (got) return got;
    assert.ok(Date.now() < end, `never happened: ${what}`);
    await wait(10);
  }
}

function memoryStorage() {
  let pairing = null;
  let view = null;
  let open = null;
  let prefs = {};
  return {
    peek: () => ({ pairing, view, open, prefs }),
    async load() {
      if (!pairing) return null;
      return {
        pairing: structuredClone(pairing),
        ...(view ? { view: structuredClone(view) } : {}),
        ...(open ? { open: structuredClone(open) } : {})
      };
    },
    async save(next) {
      pairing = structuredClone(next);
      view = null;
      open = null;
      delete prefs.alertsOptIn;
    },
    async keep(pairingId, nextView) {
      if (pairing?.pairingId === pairingId) view = structuredClone(nextView);
    },
    async spendTicket(pairingId) {
      if (pairing?.pairingId !== pairingId) return;
      delete pairing.channelTicket;
      delete pairing.channelTicketExpiresAt;
    },
    async keepOpen(pairingId, nextOpen) {
      if (pairing?.pairingId === pairingId) open = structuredClone(nextOpen);
    },
    async forget(pairingId) {
      if (pairingId !== undefined && pairing && pairing.pairingId !== pairingId) return false;
      pairing = null;
      view = null;
      open = null;
      delete prefs.alertsOptIn;
      return true;
    },
    async loadPrefs() { return structuredClone(prefs); },
    async savePrefs(patch) { prefs = { ...prefs, ...patch }; }
  };
}

function relayPhoneHarness(t, relayOrigin, { pushService, kind = 'android', platformOver = {}, unsubscribe } = {}) {
  const sockets = [];
  const storage = memoryStorage();
  const sentFrames = [];
  const cleared = [];
  const trackedFetch = async (url, init = {}) => {
    const headers = new Headers(init.headers ?? {});
    headers.set('Origin', PWA_ORIGIN);
    return fetch(url, { ...init, headers });
  };
  const socket = (url, protocols) => {
    const ws = new WebSocket(url, protocols, { headers: { Origin: PWA_ORIGIN } });
    const link = {
      binaryType: 'arraybuffer',
      get protocol() { return ws.protocol; },
      send(data) {
        sentFrames.push(data);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(data, { binary: typeof data !== 'string' });
        }
      },
      close(code, reason) {
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(code, reason);
          }
        } catch { /* ignore */ }
      },
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null
    };
    ws.on('open', () => link.onopen?.());
    ws.on('message', (data, isBinary) => {
      link.onmessage?.({ data: isBinary ? new Uint8Array(data) : data.toString('utf8') });
    });
    ws.on('close', (code, reason) => link.onclose?.({ code, reason: reason?.toString('utf8') }));
    ws.on('error', (err) => link.onerror?.(err));
    sockets.push(ws);
    return link;
  };
  const connection = new PhoneConnection({
    keys: HARDWARE,
    socket,
    fetch: trackedFetch,
    clock: { now: Date.now, setTimeout: (cb, ms) => { const h = setTimeout(cb, ms); h.unref(); return h; }, clearTimeout },
    storage,
    relayOrigin,
    kind,
    defaultLang: 'en',
    random: () => 0.5,
    isOnline: () => true
  });
  let dropped = 0;
  let sub = pushService.subscription(kind === 'ios' ? 'web.push.apple.com' : 'fcm.googleapis.com');
  const alerts = new PhoneAlerts({
    connection,
    platform: {
      askForAlerts: async () => ({ ok: true, subscription: sub }),
      currentSubscription: async () => sub,
      ...platformOver
    },
    clock: { setTimeout: (cb, ms) => { const h = setTimeout(cb, ms); h.unref(); return h; }, clearTimeout },
    visible: () => true,
    clear: () => cleared.push(Date.now()),
    unsubscribe: () => { dropped++; return (unsubscribe ?? (async () => { sub = null; }))(); }
  });
  t.after(() => {
    connection.stop();
    for (const ws of sockets) ws.terminate();
  });
  return {
    connection,
    alerts,
    storage,
    sentFrames,
    cleared,
    sub: () => sub,
    dropped: () => dropped,
    async pairFromUrl(url) {
      const invitation = scan(url);
      await connection.start({ invitation });
      connection.confirmConnect();
      return until('phone check code', () => (connection.view().pairing?.step === 'check' ? connection.view().pairing.check : null));
    }
  };
}

test('pairing with another computer unsubscribes from the first one\'s alerts, and goes on if that fails', async (t) => {
  const service = await createPushService();
  t.after(() => service.close());
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const relay = await startStandinRelay({ allowedPwaOrigin: PWA_ORIGIN });
  t.after(() => relay.close());

  const desktop = async (name) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-app-replace-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
    const key = createKeyCipher(randomBytes(32));
    const store = createDeviceStore({ dir, cipher: () => key, now: Date.now, log: () => {} });
    store.setKeys({ push: makePushKeys() });
    const sessions = createSessions({
      store, office: () => name, run: 'run-1', lang: () => 'en',
      snapshotFor: () => ({ n: 1, snapshot: { office: { name, lang: 'en' }, people: 0, needs: [], questions: [], approvals: [], jobs: [], agents: [], controls: [], features: { claude: null, codex: null } } }),
      now: Date.now, log: () => {}
    });
    t.after(sessions.attach());
    const client = createRelayClient({ store, sessions, pingIntervalMs: 0, now: Date.now, log: () => {} });
    t.after(() => client.stop('quit'));
    assert.equal((await client.register({ relayOrigin: relay.relayOrigin })).ok, true);
    await client.start();
    await until('desktop connected', () => client.status() === 'connected');
    return {
      async pair(phone) {
        const { url } = await client.createInvitation('en');
        await phone.pairFromUrl(url);
        store.confirm((await until('waiting', () => store.waiting())).request, 'Phone');
        await until(`connected to ${name}`, () => phone.connection.view().link === 'connected' && phone.connection.view().snapshot?.office.name === name);
      }
    };
  };
  const a = await desktop('office-a');
  const b = await desktop('office-b');
  for (const unsubscribe of [undefined, async () => { throw new Error('x'); }, () => { throw new Error('x'); }]) {
    const phone = relayPhoneHarness(t, relay.relayOrigin, { pushService: service, unsubscribe });
    await a.pair(phone);
    assert.equal(phone.dropped(), 0, 'a first pairing replaces nothing');
    await b.pair(phone);
    assert.equal(phone.dropped(), 1);
    if (!unsubscribe) assert.equal(phone.sub(), null);
  }
});

test('relay Web Push flow: encrypted subscription exchange, fixed PWA origin, stale alert, removal stop, and iOS replace flow', async (t) => {
  const service = await createPushService();
  t.after(() => service.close());
  const webpush = await import('web-push');
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const relay = await startStandinRelay({ allowedPwaOrigin: PWA_ORIGIN });
  t.after(() => relay.close());

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-app-alerts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

  let nowMs = Date.now();
  const key = createKeyCipher(randomBytes(32));
  const store = createDeviceStore({ dir, cipher: () => key, now: () => nowMs, log: () => {} });
  store.setKeys({ push: makePushKeys() });

  const needs = [];
  const snapshot = () => ({
    office: { name: 'Relay Office', lang: 'en' },
    people: needs.length,
    needs: structuredClone(needs),
    questions: needs.map((n) => ({ taskId: n.question.taskId, ref: n.question.ref, card: 'Auth', q: n.question.ref.q, earlier: [] })),
    approvals: [],
    jobs: [{ id: 'job-1', title: 'Fix bug', state: 'delivered', stage: 'delivered', openedAt: '2026-12-31T00:00:00Z', closedAt: '2026-12-31T00:05:00Z', pieces: [], events: [] }],
    agents: [{ id: 'bear', name: 'Bear', character: 'bear', title: 'Boss', engine: 'claude', state: 'idle', bear: true, start: 's0' }],
    controls: [],
    features: { claude: null, codex: null }
  });

  let sessions;
  const outbox = createAlertOutbox({
    dir,
    store,
    needs: () => needs,
    jobs: () => [],
    people: () => needs.length,
    front: (device) => sessions.list().some((s) => s.device === device && s.front()),
    desk: () => ({ locked: true, idleMs: 600_000 }),
    origin: () => PWA_ORIGIN,
    lang: () => 'en',
    text: (k) => (k === 'alerts.decision' ? 'Someone needs an answer' : k),
    send: toStandIn(service.url, webpush.sendNotification),
    now: () => nowMs,
    log: () => {}
  });

  sessions = createSessions({
    store,
    office: () => 'office-1',
    run: 'run-1',
    origin: () => PWA_ORIGIN,
    lang: () => 'en',
    snapshotFor: () => ({ n: 1, snapshot: snapshot() }),
    now: () => nowMs,
    log: () => {}
  });
  const detachSessions = sessions.attach();
  t.after(() => detachSessions());
  sessions.onMessage((s, m) => {
    if (m.t === 'alerts' || m.t === 'opened') takeAlertMessage({ store, outbox }, s, m);
  });

  const client = createRelayClient({ store, sessions, pingIntervalMs: 0, now: () => nowMs, log: () => {} });
  t.after(() => client.stop('quit'));
  const reg = await client.register({ relayOrigin: relay.relayOrigin });
  assert.equal(reg.ok, true);
  await client.start();
  await until('desktop connected to relay', () => client.status() === 'connected');

  // 1. Android / capable PWA pairs, enables decision alerts inside Noise, and receives Web Push when backgrounded.
  const android = relayPhoneHarness(t, relay.relayOrigin, { kind: 'android', pushService: service });
  const inv1 = await client.createInvitation('en');
  assert.equal(inv1.ok, true);
  await android.pairFromUrl(inv1.url);
  const w1 = await until('android waiting', () => store.waiting());
  const d1 = store.confirm(w1.request, 'Pixel 9');
  assert.ok(d1);
  await until('android connected', () => android.connection.view().link === 'connected');
  assert.deepEqual(android.connection.view().alerts.kinds, []);

  android.alerts.set('decision', true);
  await until('alerts enabled in welcome', () => android.connection.view().alerts.kinds.includes('decision'));

  // Background phone & trigger a need (contains secret words that must NOT leak into push payload).
  android.connection.front(false);
  await until('desktop sees front=false', () => sessions.list().some((s) => s.device === d1.id && !s.front()));

  needs.push({
    id: 'need-1',
    kind: 'question',
    agent: 'bear',
    job: 'job-1',
    since: nowMs,
    question: { taskId: 't-1', ref: { q: 'SECRET_TOKEN_WORDS', askedAt: '2026-12-31T00:00:00Z', nth: 0 } }
  });
  outbox.check();
  await outbox.tick(nowMs);
  const push1 = await until('push delivered', () => service.received[0]);
  const alertId = push1.message.notification.tag;
  assert.equal(push1.message.notification.body, 'Someone needs an answer');
  assert.equal(push1.message.notification.navigate, `${PWA_ORIGIN}/#/open/${alertId}`);
  assert.equal(JSON.stringify(push1.message).includes('SECRET_TOKEN_WORDS'), false);

  // 2. Stale alert: desktop answers the need before the user taps the notification.
  needs.length = 0;
  outbox.check();
  android.connection.openAlert(alertId);
  android.connection.front(true);
  const opened = await until('opened resolved on reconnect', () => android.connection.view().opened);
  assert.equal(opened.alert, alertId);
  assert.equal(openTarget(opened, android.connection.view().snapshot), '#/job/job-1');
  assert.equal(android.connection.view().snapshot.needs.length, 0);

  // 3. Removing the phone on desktop stops all further push alerts immediately.
  store.remove(d1.id);
  outbox.dropDevice(d1.id);
  await until('android removed', () => android.connection.view().link === 'removed');
  assert.equal(android.storage.peek().pairing, null);
  needs.push({
    id: 'need-2',
    kind: 'question',
    agent: 'bear',
    job: 'job-1',
    since: nowMs + 1000,
    question: { taskId: 't-2', ref: { q: 'Another question', askedAt: '2026-12-31T00:01:00Z', nth: 0 } }
  });
  outbox.check();
  await outbox.tick(nowMs + 1000);
  assert.equal(service.received.length, 1, 'removed phone receives no further pushes');
  needs.length = 0;

  // 4. iPhone Safari -> Add to Home Screen -> fresh scan inside installed app -> Replace existing phone.
  const safari = relayPhoneHarness(t, relay.relayOrigin, { kind: 'ios', pushService: service });
  const inv2 = await client.createInvitation('en');
  await safari.pairFromUrl(inv2.url);
  const w2 = await until('safari waiting', () => store.waiting());
  const d2 = store.confirm(w2.request, 'iPhone (Safari)');
  assert.ok(d2);
  await until('safari connected', () => safari.connection.view().link === 'connected');

  const homeApp = relayPhoneHarness(t, relay.relayOrigin, { kind: 'ios', pushService: service });
  const inv3 = await client.createInvitation('en');
  await homeApp.pairFromUrl(inv3.url);
  const w3 = await until('home app waiting', () => store.waiting());
  const d3 = store.confirm(w3.request, 'iPhone', { replaceId: d2.id });
  assert.ok(d3);
  assert.equal(store.get(d2.id), undefined, 'Safari identity revoked on replace');
  await until('safari disconnected on replace', () => safari.connection.view().link === 'removed');
  await until('home app connected', () => homeApp.connection.view().link === 'connected');

  homeApp.alerts.set('decision', true);
  await until('home app alerts enabled', () => homeApp.connection.view().alerts.kinds.includes('decision'));
  homeApp.connection.front(false);
  await until('desktop sees home app front=false', () => sessions.list().some((s) => s.device === d3.id && !s.front()));

  needs.push({
    id: 'need-3',
    kind: 'question',
    agent: 'bear',
    job: 'job-1',
    since: nowMs + 2000,
    question: { taskId: 't-3', ref: { q: 'Question for installed app', askedAt: '2026-12-31T00:02:00Z', nth: 0 } }
  });
  outbox.check();
  await outbox.tick(nowMs + 2000);
  await until('push delivered to installed Home Screen app only', () => service.received.length === 2);
  assert.ok(homeApp.sub().endpoint.endsWith(service.received[1].path));
});

// ── Where a tapped alert leads ───────────────────────────────────────────────

test('the address of an alert', () => {
  assert.deepEqual(routeOf('#/open/AbC_123-xyz'), { page: 'open', id: 'AbC_123-xyz' });
  for (const bad of ['#/open', '#/open/short', '#/open/has space in it', `#/open/${'a'.repeat(65)}`]) assert.deepEqual(routeOf(bad), { page: 'home' }, bad);
});

test('an alert opens what it was about, or the page that says it is over', () => {
  const snapshot = {
    office: { name: 'Mac', lang: 'en' },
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
  // The office was too large to show every job: the job's page says so.
  const shortened = { ...snapshot, office: { name: 'Mac', lang: 'en', left: 3 } };
  assert.equal(openTarget({ alert: 'x', need: 'need-gone', job: 'job-gone' }, shortened), '#/job/job-gone');
  assert.equal(openTarget({ alert: 'x', need: 'need-gone', job: 'job-gone' }, snapshot), '#/question/need-gone');
  assert.equal(to({}), '#/');
});

// ── The page ─────────────────────────────────────────────────────────────────

test('the settings show a switch for each kind, what went wrong, the steps for it, and iOS Add-to-Home-Screen guidance', () => {
  const words = { t: (key) => key, i18n: { language: 'en' } };
  const { Settings } = loadTs('src/phone/screens/Settings.tsx', { 'react-i18next': { useTranslation: () => words }, '../text': { Said: () => null } });
  const view = { name: 'Phone', can: [], link: 'connected', alerts: { key: 'k', kinds: ['decision'], stopped: false } };
  const render = (state, kind = 'android', install) => renderToStaticMarkup(React.createElement(Settings, {
    view, kind, install, forget() {}, alerts: { state: () => state, subscribe: () => () => {}, set() {} }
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

  // Non-standalone iOS Safari explains Add to Home Screen before requesting notification permission.
  const safari = render(
    { busy: false, on: [], stopped: false, problem: null },
    'ios',
    { state: 'needs-install', steps: ['ios.home', 'ios.open', 'ios.scan'] }
  );
  assert.match(safari, /phone\.alerts\.iosInstallTitle/);
  assert.match(safari, /phone\.alerts\.iosInstallBody/);
  assert.match(safari, /native\.phone\.steps\.ios\.home/);
  assert.equal(safari.match(/role="switch"/g), null);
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
