'use strict';
// The rest of the phone app: what the screens ask of the platform (rendered on a stub), the storage on a
// stand-in for IndexedDB, and the service worker with a network that never answers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

// ── Screens ──────────────────────────────────────────────────────────────────

const words = { t: (key) => key, i18n: { language: 'en' } };
const snapshot = { office: { name: 'Made-up Office', lang: 'en' }, people: 0, needs: [], questions: [], approvals: [], jobs: [], agents: [], controls: [], features: {} };

function render(install, view, { hash = '', commands } = {}) {
  globalThis.location = { hash };
  const { App } = loadTs('src/phone/App.tsx', {
    'react-i18next': { useTranslation: () => words },
    './faces': { Face: () => null },
    '../faces': { Face: () => null },
    './i18n': { speak: async () => {}, setBear() {}, flavorNow: () => ({}) },
    '../i18n': { flavorNow: () => ({}) },
    './platform': { platform: { kind: 'android', install: () => install } }
  });
  const state = { ready: true, device: 'd1', name: 'Phone', storage: 'ok', link: 'connected', closed: null, lastContact: 0, snapshot, can: [], lang: 'en', offset: 0, pairing: null, ...view };
  return renderToStaticMarkup(React.createElement(App, { connection: { view: () => state, subscribe: () => () => {} }, commands: commands?.(state) }));
}
const unpaired = { device: null, link: 'idle', snapshot: null };

test('after pairing, a browser that could install the app shows how', () => {
  const page = render({ state: 'optional', steps: ['android.app'] }, {});
  assert.match(page, /native\.phone\.steps\.android\.app/);
  assert.doesNotMatch(render({ state: 'optional', steps: [] }, {}), /native\.phone\.setup\.title/);
  assert.doesNotMatch(render({ state: 'ready', steps: [] }, {}), /native\.phone\.setup\.title/);
});

test('a browser that can\'t be used is told so, and isn\'t offered pairing', () => {
  const page = render({ state: 'unsupported', steps: [] }, unpaired);
  assert.match(page, /phone\.pair\.unsupported/);
  assert.doesNotMatch(page, /<input|phone\.pair\.scan/);
});

test('saved data that couldn\'t be deleted is reported', () => {
  assert.match(render({ state: 'optional', steps: [] }, { storage: 'kept' }), /phone\.forgetFailed/);
});

// ── What a phone with permission can press ───────────────────────────────────

const { PhoneCommands } = loadTs('src/phone/commands.ts');
const ref = { q: 'Which one?', askedAt: 'then', labels: ['A', 'B'] };
const office = {
  ...snapshot,
  agents: [{ id: 'pig', name: 'Pig', character: 'pig', title: '', engine: 'claude', state: 'idle', bear: false, start: 's1' }],
  jobs: [{ id: 'job-1', title: 'Invoices', state: 'open', stage: 'working', openedAt: '2026-12-26T00:00:00Z', stopped: { agents: ['pig'], seq: 4 }, pieces: [], events: [] }],
  needs: [{ id: 'need-1', kind: 'question', since: 0, question: { taskId: 't', ref } }, { id: 'need-2', kind: 'question', since: 0, question: { taskId: 'u', ref: { q: '' } } }],
  questions: [
    { taskId: 't', ref, card: 'Ship', q: 'Which one?', options: [{ label: 'A' }, { label: 'B' }], earlier: [] },
    { taskId: 'u', ref: { q: '' }, card: 'Hidden', q: '[redacted]', earlier: [] }
  ],
  features: { claude: { stop: { state: 'available' } }, codex: { stop: { state: 'unavailable', reason: 'turned-off' } } }
};

/** A page of a phone that may give instructions, with what it has sent. */
function page(hash, view = {}, sent = []) {
  let commands;
  const html = render({ state: 'optional', steps: [] }, { snapshot: office, can: ['command'], ...view }, {
    hash,
    commands: (state) => (commands = new PhoneCommands({
      connection: { view: () => state, subscribe: () => () => {}, onOutcome: () => () => {}, send: () => true, kept: () => sent, keepOpen: async () => {} },
      now: () => 0, newId: () => 'made-up-id'
    }))
  });
  return { html, commands };
}
const buttons = (html) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attrs, words]) => ({ words: words.replace(/<[^>]+>/g, ''), off: attrs.includes('disabled') }));
const button = (html, words) => buttons(html).find((b) => b.words === words);
const HOME = '#/', AGENT = '#/agent/pig', QUESTION = '#/question/need-1', JOB = '#/job/job-1';

test('the bear can be asked from Home, an agent steered and stopped, a question answered, a job gone on with', () => {
  assert.ok(button(page(HOME).html, 'phone.command.tell.send'));
  const agent = page(AGENT).html;
  for (const words of ['phone.command.pause', 'phone.command.stop', 'phone.command.steer.send']) assert.ok(button(agent, words), words);
  const question = page(QUESTION).html;
  for (const words of ['A', 'B', 'phone.command.answer.send']) assert.ok(button(question, words), words);
  assert.doesNotMatch(question, /phone\.atComputer/);
  assert.ok(button(page(JOB).html, 'jobs.stopped.goOn'));
});

test('without the permission there is nothing to press', () => {
  for (const hash of [HOME, AGENT, QUESTION, JOB]) {
    const { html } = page(hash, { can: [] });
    assert.doesNotMatch(html, /<textarea|phone\.command\./, hash);
  }
  assert.match(page(QUESTION, { can: [] }).html, /phone\.atComputer/);
});

test('a question shown without its own words gets no answer controls', () => {
  const { html } = page('#/question/need-2');
  assert.doesNotMatch(html, /<textarea|phone\.command\./);
  assert.match(html, /phone\.atComputer/);
});

test('when it is not connected every button is off', () => {
  for (const hash of [HOME, AGENT, QUESTION, JOB]) {
    const { html } = page(hash, { link: 'offline' });
    const commands = buttons(html).filter((b) => !b.words.startsWith('jobs.show'));
    assert.ok(commands.length && commands.every((b) => b.off), hash);
  }
});

test('stop, pause and notes are offered only where the engine can, and the reason shows otherwise', () => {
  const codex = { ...office, agents: [{ ...office.agents[0], engine: 'codex' }] };
  const { html } = page(AGENT, { snapshot: codex });
  assert.equal(button(html, 'phone.command.stop'), undefined);
  assert.equal(button(html, 'phone.command.pause'), undefined);
  assert.match(html, /engineFeatures\.reason\.turned-off/);
  assert.doesNotMatch(html, /<textarea/);
});

test('how far a command got is shown, also after its question is gone', () => {
  const sent = (stage, more = {}) => [{ id: 'c1', a: 'answer', slot: 'answer t ["Which one?","then",null]', page: 'need-9', at: 0, stage, ...more }];
  for (const stage of ['sending', 'acknowledged', 'applied', 'unknown']) {
    assert.match(page('#/question/need-9', {}, sent(stage)).html, new RegExp(`phone\\.command\\.stage\\.${stage}`), stage);
  }
  const refused = page('#/question/need-9', {}, sent('refused', { reason: 'answered', detail: { by: 'desktop', at: '2026-12-26T09:00:00Z' } })).html;
  assert.match(refused, /phone\.command\.answeredDesktop/);
  assert.doesNotMatch(refused, /phone\.gone/);
  const stop = [{ id: 'c2', a: 'stop', slot: 'stop pig', at: 0, stage: 'acknowledged' }];
  assert.match(page(AGENT, {}, stop).html, /phone\.command\.nextTurn/);
});

test('a new session is asked for only by the tap that confirms it, for this cut-off only', () => {
  const React = require('react');
  const cells = [];
  let cell = 0;
  const sent = [];
  const last = { id: 'c', a: 'go-on', stage: 'refused', reason: 'problems', detail: { problems: [{ agent: 'pig', kind: 'session' }, { agent: 'frog', kind: 'session' }] } };
  const commands = { list: () => [], subscribe: () => () => {}, busy: () => false, latest: () => last, send: (c) => { sent.push(c.fresh); return true; } };
  const { GoOnControls } = loadTs('src/phone/screens/Commands.tsx', {
    react: {
      ...React,
      useContext: () => ({ commands, view: { can: ['command'], link: 'connected' } }),
      useSyncExternalStore: (_, get) => get(),
      useState: (first) => { const i = cell++; if (!(i in cells)) cells[i] = first; return [cells[i], (next) => { cells[i] = next; }]; }
    },
    'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } }) }
  });
  const found = (node, out = []) => {
    if (Array.isArray(node)) for (const child of node) found(child, out);
    else if (node?.props) { if (node.type === 'button') out.push(node); found(node.props.children, out); }
    return out;
  };
  const press = (seq, words, nth = 0) => {
    cell = 0;
    const job = { id: 'j', state: 'open', stopped: { agents: ['pig', 'frog'], seq }, names: {} };
    found(GoOnControls({ job, snapshot: { agents: [] } })).filter((b) => b.props.children === words)[nth].props.onClick();
  };
  const fresh = (seq, nth = 0) => { press(seq, 'jobs.stopped.fresh', nth); press(seq, 'jobs.stopped.fresh', nth); };
  press(4, 'jobs.stopped.goOn');
  fresh(4);
  fresh(4, 1);
  press(4, 'jobs.stopped.goOn');
  fresh(9, 1);
  assert.deepEqual(sent, [undefined, ['pig'], ['pig', 'frog'], undefined, ['frog']]);
});

test('nothing sends on Enter, so the Enter that picks a kanji never does', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/phone/screens/Commands.tsx'), 'utf8');
  assert.doesNotMatch(src, /onKey|<form|<input/);
});

// ── What the app decides ─────────────────────────────────────────────────────

const model = loadTs('src/phone/model.ts');

test('a code is used only where the app can be', () => {
  assert.deepEqual(['ready', 'optional', 'needs-install', 'unsupported'].map((state) => model.mayPair({ state, steps: [] })), [true, true, false, false]);
});

test('the badge follows the office, and goes with it', () => {
  assert.equal(model.badgeFor({ ready: true, device: 'd', link: 'connected', snapshot: { people: 3 } }), 3);
  assert.equal(model.badgeFor({ ready: true, device: null, link: 'idle', snapshot: null }), 0);
  assert.equal(model.badgeFor({ ready: true, device: null, link: 'removed', snapshot: null }), 0);
  assert.equal(model.badgeFor({ ready: true, device: 'd', link: 'offline', snapshot: { people: 3 } }), null);
  assert.equal(model.badgeFor({ ready: false, device: null, link: 'idle', snapshot: null }), null);
});

test('a need finds its own agent\'s question', () => {
  const ref = { n: 1 };
  const questions = [{ taskId: 't', ref, agent: 'a', q: 'first' }, { taskId: 't', ref, agent: 'b', q: 'second' }];
  assert.equal(model.questionOf(questions, { agent: 'b', question: { taskId: 't', ref } }).q, 'second');
});

// ── Storage ──────────────────────────────────────────────────────────────────

/** Just enough of IndexedDB. `dead` connections throw as a closed one does. */
function fakeIndexedDB() {
  let value;
  const opened = [];
  const later = (request, result) => queueMicrotask(() => { request.result = result; request.onsuccess?.(); });
  return {
    opened,
    open() {
      const db = {
        dead: false,
        createObjectStore() {},
        close() { this.dead = true; },
        transaction() {
          if (this.dead) throw Object.assign(new Error('closing'), { name: 'InvalidStateError' });
          const transaction = {};
          const store = {
            get() { const r = {}; later(r, value); setImmediate(() => transaction.oncomplete?.()); return r; },
            put(v) { value = v; },
            delete() { value = undefined; }
          };
          transaction.objectStore = () => store;
          return transaction;
        }
      };
      opened.push(db);
      const request = {};
      later(request, db);
      return request;
    }
  };
}

test('a database the browser closed is opened again', async (t) => {
  const indexed = fakeIndexedDB();
  globalThis.indexedDB = indexed;
  t.after(() => { delete globalThis.indexedDB; });
  const storage = loadTs('src/phone/storage.ts').createStorage();
  await storage.save({ device: 'd1' });
  indexed.opened[0].onclose();
  indexed.opened[0].close();
  assert.deepEqual(await storage.load(), { device: 'd1' });
  // Closed without saying so.
  indexed.opened[1].close();
  assert.deepEqual(await storage.load(), { device: 'd1' });
  assert.equal(indexed.opened.length, 3);
  assert.equal(await storage.forget('other'), false);
  assert.equal(await storage.forget(), true);
  assert.equal(await storage.load(), null);
});

test('open commands are kept with their own device only', async (t) => {
  globalThis.indexedDB = fakeIndexedDB();
  t.after(() => { delete globalThis.indexedDB; });
  const storage = loadTs('src/phone/storage.ts').createStorage();
  await storage.save({ device: 'd1' });
  await storage.keepOpen('d2', [{ id: 'other' }]);
  assert.deepEqual(await storage.load(), { device: 'd1' });
  await storage.keepOpen('d1', [{ id: 'mine' }]);
  await storage.keep('d1', { at: 1 });
  assert.deepEqual(await storage.load(), { device: 'd1', open: [{ id: 'mine' }], view: { at: 1 } });
});

// ── The service worker ───────────────────────────────────────────────────────

/** The worker's answer to a request for "/", and the delays it asked for. */
function worker({ fetch, copy }) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/phone/sw.js'), 'utf8').replace('__CACHE__', '"c"').replace('__FILES__', '["/"]');
  const on = {};
  const timers = [];
  new Function('self', 'caches', 'fetch', 'location', 'setTimeout', 'clearTimeout', 'Response', src)(
    { addEventListener: (name, cb) => { on[name] = cb; } },
    { match: async () => copy, open: async () => ({ put: async () => {} }) },
    fetch, { origin: 'https://x' }, (cb, ms) => timers.push({ cb, ms }), () => {}, { error: () => 'error' });
  let answer;
  on.fetch({ request: { url: 'https://x/', method: 'GET' }, respondWith: (p) => { answer = p; } });
  return { answer, timers };
}
const soon = () => new Promise((resolve) => setImmediate(resolve));

test('the worker gives its copy when the office doesn\'t answer for about three seconds', async () => {
  const { answer, timers } = worker({ fetch: () => new Promise(() => {}), copy: 'saved page' });
  assert.deepEqual(timers.map((x) => x.ms), [3000]);
  timers[0].cb();
  assert.equal(await Promise.race([answer, soon().then(soon).then(() => 'still waiting')]), 'saved page');
});

test('the worker with no copy waits for the office, and takes its answer when there is one', async () => {
  let arrive;
  const slow = worker({ fetch: () => new Promise((resolve) => { arrive = resolve; }), copy: undefined });
  slow.timers[0].cb();
  await soon();
  const page = { ok: false };
  arrive(page);
  assert.equal(await slow.answer, page);
  assert.equal(await worker({ fetch: async () => page, copy: 'saved page' }).answer, page);
  assert.equal(await worker({ fetch: async () => { throw new Error('no'); }, copy: 'saved page' }).answer, 'saved page');
});
