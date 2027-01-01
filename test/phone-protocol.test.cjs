'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { readFromPhone, readFromOffice, signedText, PHONE_PROTOCOL } = loadTs('src/shared/phone/protocol.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');

const clone = (v) => JSON.parse(JSON.stringify(v));
const b64 = (n) => 'A'.repeat(n);
const ref = { q: 'Ship it?', askedAt: '2026-12-26T00:00:00Z', nth: 0, labels: ['yes', 'no'] };
const subscription = { endpoint: 'https://web.push.apple.com/abc', expirationTime: null, keys: { p256dh: b64(87), auth: b64(22) } };
const ID = 'cmd-0001_abc';

const command = (doIt) => ({ t: 'command', id: ID, expires: 1_000, do: doIt });

/** Every message the phone can send, with every optional field. */
const FROM_PHONE = {
  auth: { t: 'auth', device: 'device-01', sig: b64(86) },
  tellBear: command({ a: 'tell-bear', text: 'おはよう' }),
  answer: command({ a: 'answer', taskId: 't1', ref, text: 'yes', chosen: [0, 3] }),
  steer: command({ a: 'steer', agent: 'agent-1', start: 'pty-1', text: 'go left' }),
  pause: command({ a: 'pause', agent: 'agent-1', start: 'pty-1' }),
  resume: command({ a: 'resume', agent: 'agent-1', start: 'pty-1' }),
  stop: command({ a: 'stop', agent: 'agent-1', start: 'pty-1' }),
  goOn: command({ a: 'go-on', job: 'job-3', stoppedSeq: 12, fresh: ['agent-1'] }),
  approve: command({ a: 'approve', approval: 'approval-1', digest: b64(43), decision: 'allow' }),
  ask: { t: 'ask', ids: [ID] },
  alerts: { t: 'alerts', n: 1, kinds: ['decision', 'failure', 'delivery'], subscription },
  alertsOff: { t: 'alerts', n: 2, kinds: [], subscription: null },
  opened: { t: 'opened', alert: 'alert-0001' },
  front: { t: 'front', visible: false }
};

const job = {
  id: 'job-1', title: 'Fix it', state: 'open', stage: 'working', openedAt: 'x', closedAt: 'y', result: 'r', link: 'https://a.example',
  joined: 'job-2', by: 'agent-1', names: { 'agent-1': 'Ann' }, stopped: { agents: ['agent-1'], seq: 4 }, sent: ID,
  pieces: [{ id: 'p1', title: 't', owner: 'agent-1', state: 'working', attempt: 1, question: false }],
  events: [{ seq: 1, at: 'x', job: 'job-1', kind: 'requested', piece: 'p1', agent: 'a', from: 'b', attempt: 1 }]
};
const need = { id: 'n1', kind: 'question', agent: 'a', job: 'job-1', since: 5, approval: 'ap', question: { taskId: 't1', ref }, why: 'at-desk' };
const question = {
  taskId: 't1', ref, card: 'Card', agent: 'a', q: 'Ship it?', options: [{ label: 'yes', detail: 'now' }], recommended: 0, multi: true,
  earlier: [{ q: 'q', a: 'a', answeredAt: 'x' }]
};
const approval = {
  id: 'ap', agent: 'a', helper: 'h', engine: 'codex', tool: 'shell', at: 1, until: 2, same: 2,
  action: { digest: 'd', cwd: '/w', input: { command: ['ls'] }, reason: 'why' }
};
const agent = { id: 'a', name: 'Ann', character: 'bear', title: 'Lead', engine: 'claude', state: 'idle', bear: true, start: 'pty-1', work: 'w' };
const control = { agent: 'a', paused: true, stopping: false, steers: 2 };
const answer = (state, reason) => (reason ? { state, reason } : { state });
const engine = { resume: answer('available'), background: answer('unknown', 'no-answer'), computer: answer('unavailable', 'os'), approvals: answer('needs-setup', 'sign-in'), stop: answer('available') };
const features = { claude: engine, codex: null };
const snapshot = {
  office: { name: 'Mac', lang: 'ja', left: 2 }, people: 1, needs: [need], questions: [question], approvals: [approval], jobs: [job],
  agents: [agent, { ...agent, id: 'b', start: null }], controls: [control], features
};

const update = (change) => ({ t: 'update', n: 3, change });
const outcome = (detail) => ({ t: 'outcome', id: ID, stage: 'refused', reason: 'problems', detail });

const FROM_OFFICE = {
  hello: { t: 'hello', v: 3, office: 'o', run: 'r', nonce: b64(43), lang: 'en' },
  no: { t: 'no', why: 'declined' },
  welcome: { t: 'welcome', time: 9, can: ['command', 'approve'], n: 0, snapshot, alerts: { key: 'k', kinds: ['decision'], stopped: false, n: 0 } },
  alerts: { t: 'alerts', alerts: { key: 'k', kinds: ['failure'], stopped: true, n: 3 } },
  job: update({ job }),
  dropJob: update({ dropJob: 'job-1' }),
  office: update({ office: { name: 'Mac', lang: 'en' } }),
  officeLeft: update({ office: { name: 'Mac', lang: 'en', left: 48 } }),
  needs: update({ needs: [need], people: 2 }),
  questions: update({ questions: [question] }),
  approvals: update({ approvals: [approval] }),
  agents: update({ agents: [agent] }),
  controls: update({ controls: [control] }),
  features: update({ features }),
  beat: { t: 'beat', time: 1 },
  outcome: outcome({
    handed: true, by: 'desktop', at: 'x',
    problems: [
      { agent: 'a', kind: 'running', pid: 1 }, { agent: 'a', kind: 'gone', path: '/p' },
      { agent: 'a', kind: 'changed', path: '/p', was: 'x', now: 'y' }, { agent: 'a', kind: 'session' }, { agent: 'a', kind: 'failed', why: 'no' }
    ]
  }),
  outcomes: { t: 'outcomes', outcomes: [
    { id: ID, stage: 'refused', reason: 'problems', detail: { problems: [{ agent: 'a', kind: 'session' }] } },
    { id: ID, stage: 'acknowledged', detail: { handed: true, by: 'phone', at: 'x' } }
  ] },
  open: { t: 'open', alert: 'alert-0001', need: 'n1', job: 'job-1' },
  bye: { t: 'bye', why: 'replaced' }
};

test('every message a phone sends comes out equal', () => {
  for (const [name, message] of Object.entries(FROM_PHONE)) {
    assert.deepEqual(readFromPhone(clone(message)), message, name);
  }
});

test('every message the office sends comes out equal', () => {
  for (const [name, message] of Object.entries(FROM_OFFICE)) {
    assert.deepEqual(readFromOffice(clone(message)), message, name);
  }
});

/** Fields that may be left out, by the name of the field. */
const OPTIONAL = new Set([
  'chosen', 'fresh', 'askedAt', 'nth', 'labels', 'expirationTime', 'closedAt', 'result', 'link', 'joined', 'by', 'names', 'stopped',
  'sent', 'owner', 'question', 'piece', 'agent', 'from', 'attempt', 'job', 'approval', 'why', 'options', 'detail', 'recommended', 'multi',
  'answeredAt', 'helper', 'same', 'action', 'reason', 'work', 'handed', 'at', 'problems', 'need', 'left'
]);
/** The same names where they are required. */
const REQUIRED_HERE = [
  /\.do\.agent$/, /\.do\.job$/, /\.do\.approval$/, /^opened/, /\.action\.(digest|cwd|input)$/,
  /(controls|approvals)\.\d+\.agent$/, /(events)\.\d+\.(at|job)$/, /approvals\.\d+\.at$/, /problems\.\d+\.(agent|why)$/,
  /pieces\.\d+\.attempt$/, /^no\.why$/, /^bye\.why$/, /alerts\.stopped$/, /^welcome\.alerts$/, /^job\.change\.job$/,
  /change\.(job|questions|approvals)$/, /\.question\.(taskId|ref)$/
];

/** Every place in a message: its path and the object that holds it. */
function places(value, path, out) {
  if (!value || typeof value !== 'object') return out;
  for (const [key, child] of Object.entries(value)) {
    out.push({ path: [...path, key], array: Array.isArray(value) });
    // What an engine was asked to do is any JSON, so nothing inside it can be wrong.
    if (key !== 'input') places(child, [...path, key], out);
  }
  return out;
}
function changed(message, path, act) {
  const copy = clone(message);
  const parent = path.slice(0, -1).reduce((o, k) => o[k], copy);
  act(parent, path[path.length - 1]);
  return copy;
}
const wrong = (v) => (typeof v === 'string' ? 7 : typeof v === 'number' ? 'seven' : typeof v === 'boolean' ? 'yes' : Array.isArray(v) ? {} : []);

for (const [side, read, messages] of [['phone', readFromPhone, FROM_PHONE], ['office', readFromOffice, FROM_OFFICE]]) {
  test(`a field from the ${side} that is missing or wrong gives null`, () => {
    for (const [name, message] of Object.entries(messages)) {
      for (const { path, array } of places(message, [], [])) {
        const key = path[path.length - 1];
        const where = `${name}.${path.join('.')}`;
        if (key === 'input') continue;
        const value = path.reduce((o, k) => o[k], message);
        assert.equal(read(changed(message, path, (o, k) => { o[k] = wrong(value); })), null, `wrong ${where}`);
        const optional = OPTIONAL.has(key) && !REQUIRED_HERE.some((r) => r.test(where));
        // Records keyed by an ID, and lists, may be shorter.
        if (array || path[path.length - 2] === 'names') continue;
        const without = read(changed(message, path, (o, k) => { delete o[k]; }));
        if (optional) assert.notEqual(without, null, `without ${where}`);
        else assert.equal(without, null, `without ${where}`);
      }
    }
  });
}

test('an input has to be there, and can be anything', () => {
  for (const input of [null, 'text', 3, [1], { deep: { er: 1 } }]) {
    const message = update({ approvals: [{ ...approval, action: { digest: 'd', cwd: '/w', input } }] });
    assert.deepEqual(readFromOffice(clone(message)), message);
  }
  assert.equal(readFromOffice(update({ approvals: [{ ...approval, action: { digest: 'd', cwd: '/w' } }] })), null);
});

test('what the phone adds is dropped, and the input is never passed on', () => {
  const sent = clone(FROM_PHONE.answer);
  sent.extra = 1;
  sent.do.extra = 1;
  sent.do.ref.extra = 1;
  const read = readFromPhone(sent);
  assert.deepEqual(read, FROM_PHONE.answer);
  assert.notEqual(read, sent);
  assert.notEqual(read.do, sent.do);
  assert.notEqual(read.do.ref, sent.do.ref);
  assert.notEqual(read.do.chosen, sent.do.chosen);
});

test('the number of jobs left out is a whole number', () => {
  for (const left of [-1, 1.5, '2', null]) assert.equal(readFromOffice(update({ office: { name: 'Mac', lang: 'en', left } })), null, String(left));
});

test('unknown types, commands and shapes give null', () => {
  for (const v of [null, undefined, 1, 'auth', [], [FROM_PHONE.front], {}, { t: 'nope' }, { t: 'constructor' }, { t: '__proto__' },
    command({ a: 'rm' }), command({ a: 'toString' }), update({}), update({ job, dropJob: 'job-1' }), update({ other: 1 })]) {
    assert.equal(readFromPhone(v), null, JSON.stringify(v));
    assert.equal(readFromOffice(v), null, JSON.stringify(v));
  }
});

test('__proto__ neither supplies a field nor changes what comes out', () => {
  assert.equal(readFromPhone(JSON.parse('{"__proto__":{"t":"front","visible":true}}')), null);
  assert.equal(readFromPhone(Object.create(FROM_PHONE.front)), null);
  const read = readFromPhone(JSON.parse('{"t":"front","visible":true,"__proto__":{"polluted":1}}'));
  assert.deepEqual(read, { t: 'front', visible: true });
  assert.equal(Object.getPrototypeOf(read), Object.prototype);
  const named = clone(job);
  named.names = JSON.parse('{"__proto__":"x"}');
  const out = readFromOffice(update({ job: named }));
  assert.equal(Object.getPrototypeOf(out.change.job.names), Object.prototype);
  assert.equal({}.polluted, undefined);
});

test('very deep objects, long text and arrays in the wrong place give null', () => {
  let deep = {};
  for (let i = 0; i < 100_000; i++) deep = { do: deep, ref: deep, t: deep };
  assert.equal(readFromPhone(deep), null);
  assert.equal(readFromPhone(command(deep)), null);
  assert.equal(readFromOffice(deep), null);
  const long = 'a'.repeat(65_536);
  for (const [name, message] of Object.entries(FROM_PHONE)) {
    for (const { path } of places(message, [], [])) {
      if (typeof path.reduce((o, k) => o[k], message) !== 'string') continue;
      assert.equal(readFromPhone(changed(message, path, (o, k) => { o[k] = long; })), null, `${name}.${path.join('.')}`);
    }
  }
  assert.equal(readFromPhone(command([FROM_PHONE.pause.do])), null);
  assert.equal(readFromPhone({ ...FROM_PHONE.alerts, subscription: [subscription] }), null);
});

test('text is limited where the contract says', () => {
  const cases = [
    [PHONE_LIMITS.tellChars, (text) => command({ a: 'tell-bear', text })],
    [PHONE_LIMITS.steerChars, (text) => command({ a: 'steer', agent: 'a', start: 's', text })],
    [PHONE_LIMITS.answerChars, (text) => command({ a: 'answer', taskId: 't', ref: { q: 'q' }, text })]
  ];
  for (const [max, message] of cases) {
    assert.notEqual(readFromPhone(message('あ'.repeat(max))), null);
    assert.equal(readFromPhone(message('あ'.repeat(max + 1))), null);
    assert.equal(readFromPhone(message('')), null);
    assert.equal(readFromPhone(message('  \n')), null);
  }
});

test('IDs, numbers and choices from a phone are checked for range', () => {
  const withId = (id) => readFromPhone({ ...FROM_PHONE.pause, id });
  assert.notEqual(withId('a'.repeat(8)), null);
  assert.notEqual(withId('a'.repeat(64)), null);
  for (const id of ['a'.repeat(7), 'a'.repeat(65), 'abcdefg/', 'abcdefg.', 'abcdefgあ', 'abcdefgh\n']) {
    assert.equal(withId(id), null, id);
    assert.equal(readFromPhone({ t: 'ask', ids: [id] }), null, id);
  }
  for (const expires of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2, Infinity, NaN]) {
    assert.equal(readFromPhone({ ...FROM_PHONE.pause, expires }), null, String(expires));
  }
  const chosen = (list) => readFromPhone(command({ ...FROM_PHONE.answer.do, chosen: list }));
  assert.notEqual(chosen([]), null);
  assert.notEqual(chosen([63]), null);
  for (const list of [[-1], [64], [0.5], ['0'], Array(9).fill(0)]) assert.equal(chosen(list), null, JSON.stringify(list));
  assert.equal(readFromPhone(command({ ...FROM_PHONE.goOn.do, stoppedSeq: -1 })), null);
  assert.equal(readFromPhone({ t: 'ask', ids: Array(101).fill(ID) }), null);
  assert.equal(readFromPhone({ ...FROM_PHONE.alerts, subscription: { ...subscription, endpoint: 'http://web.push.apple.com/a' } }), null);
});

test('askedAt is whatever string the card holds, blank included', () => {
  const asked = (askedAt) => readFromPhone(command({ ...FROM_PHONE.answer.do, ref: { q: 'q', askedAt } }));
  for (const askedAt of ['', '  ', 'yesterday', 'a'.repeat(200)]) assert.equal(asked(askedAt)?.do.ref.askedAt, askedAt, JSON.stringify(askedAt));
  assert.equal(asked('a'.repeat(201)), null);
  assert.equal(asked(5), null);
});

test('the signed text is fixed', () => {
  // 5: a page from before the reasons `paused` and `gated` can't read an outcome that has one.
  assert.equal(PHONE_PROTOCOL, 6);
  assert.equal(
    signedText({ office: 'office-1', run: 'run-2', nonce: 'nonce-3', device: 'device-4', origin: 'https://phone.example' }),
    'office-species-phone-1\noffice-1\nrun-2\nnonce-3\ndevice-4\nhttps://phone.example'
  );
});

test('the limits are the ones in the contract', () => {
  assert.deepEqual(PHONE_LIMITS, {
    fromPhoneBytes: 65536, phones: 5, codeMs: 120_000, nonceMs: 30_000,
    commandMs: 30_000, beatMs: 15_000, staleMs: 30_000, retryMs: [1000, 2000, 4000, 8000, 15000], connectsPerMinute: 20,
    messageBurst: 30, messagesPerSecond: 2, failedTries: 5, failedWaitMs: 60_000, tellChars: 4000, steerChars: 2000, answerChars: 4000, actionBytes: 16384,
    recordDays: 30, recordMax: 1000, recordRefusedMax: 200, holdMs: 540_000, awayMs: 120_000,
    relayFrameBytes: 65_608, officeMessageBytes: 1_048_576, wholeMessageMs: 30_000, relayBackoffMinMs: 1_000, relayFirstWaitMaxMs: 5_000, relayBackoffMaxMs: 60_000, relayPendingBytes: 2_097_152
  });
});

// ── The seam the two tracks build on ─────────────────────────────────────────

const load = (file, name) => loadTs(`src/${file}.ts`)[name];
const platforms = () => ({
  other: load('phone/platform/browser', 'browser'),
  ios: load('phone/platform/ios', 'ios'),
  android: load('phone/platform/android', 'android')
});

/** Run with a stand-in for what a browser has. */
async function inBrowser(globals, run) {
  const before = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    return await run();
  } finally {
    for (const [key, was] of before) {
      if (was) Object.defineProperty(globalThis, key, was);
      else delete globalThis[key];
    }
  }
}
const window = (standalone) => ({ matchMedia: () => ({ matches: standalone }) });

test('every step has its words in Japanese and English', () => {
  const STEPS = load('phone/steps', 'STEPS');
  for (const lang of ['ja', 'en']) {
    const words = require(`../src/locales/${lang}/app.json`).native.phone.steps;
    for (const [kind, { setup, remove }] of Object.entries(STEPS)) {
      // And no words are left for a step nobody is shown.
      assert.deepEqual(Object.keys(words[kind]).map((id) => `${kind}.${id}`).sort(), [...setup, ...remove].sort(), lang);
    }
  }
});

test('each platform says which it is', () => {
  for (const [kind, platform] of Object.entries(platforms())) assert.equal(platform.kind, kind);
});

test('a plain browser needs nothing installed', () => {
  assert.deepEqual(platforms().other.install(), { state: 'optional', steps: [] });
});

test('asking for alerts: what a browser can answer', async () => {
  const { other } = platforms();
  const sub = { toJSON: () => ({ endpoint: 'https://push.example/1' }) };
  const world = (permission) => {
    const asked = [];
    const registration = { pushManager: {
      subscribe: async (o) => { asked.push(o); return sub; },
      getSubscription: async () => (asked.length ? sub : null)
    } };
    return {
      asked,
      globals: {
        window: { ...window(true), PushManager: function () {} },
        navigator: { serviceWorker: { ready: Promise.resolve(registration) } },
        Notification: { requestPermission: async () => permission }
      }
    };
  };
  const yes = world('granted');
  await inBrowser(yes.globals, async () => {
    assert.equal(await other.currentSubscription(), null);
    assert.deepEqual(await other.askForAlerts('key'), { ok: true, subscription: { endpoint: 'https://push.example/1' } });
    assert.deepEqual(yes.asked, [{ userVisibleOnly: true, applicationServerKey: 'key' }]);
    assert.deepEqual(await other.currentSubscription(), { endpoint: 'https://push.example/1' });
  });
  await inBrowser(world('denied').globals, async () => {
    assert.deepEqual(await other.askForAlerts('key'), { ok: false, why: 'denied', steps: [] });
  });
  await inBrowser({ window: window(true), navigator: {} }, async () => {
    assert.deepEqual(await other.askForAlerts('key'), { ok: false, why: 'unsupported', steps: [] });
    assert.equal(await other.currentSubscription(), null);
  });
});

test('the badge is set and cleared where there is one, and coming to the front is told', async () => {
  const { other } = platforms();
  const calls = [];
  const navigator = { setAppBadge: async (n) => calls.push(n), clearAppBadge: async () => { calls.push('clear'); throw new Error('no'); } };
  let listener = null;
  const document = {
    visibilityState: 'visible',
    addEventListener: (type, cb) => { assert.equal(type, 'visibilitychange'); listener = cb; },
    removeEventListener: (type, cb) => { if (cb === listener) listener = null; }
  };
  await inBrowser({ navigator, document }, async () => {
    other.setBadge(3);
    other.setBadge(0);
    const seen = [];
    const off = other.onFront((visible) => seen.push(visible));
    listener();
    document.visibilityState = 'hidden';
    listener();
    off();
    assert.equal(listener, null);
    assert.deepEqual(seen, [true, false]);
  });
  await inBrowser({ navigator: {} }, () => other.setBadge(1));
  assert.deepEqual(calls, [3, 'clear']);
});
