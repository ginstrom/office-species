'use strict';

// The iPhone track's tests: the certificate profile, and what `ios.ts` says of a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { ios } = loadTs('src/phone/platform/ios.ts');
const { iosTrust } = loadTs('src/shared/phone/trust-ios.ts');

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
const SAFARI = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
const window = (standalone) => ({ matchMedia: () => ({ matches: standalone }), PushManager: function () {} });
const refused = {
  window: window(true),
  navigator: { serviceWorker: {} },
  Notification: { requestPermission: async () => 'denied' }
};

// A stand-in for the root's DER: the profile carries the bytes, it doesn't read them.
const ROOT = Uint8Array.from({ length: 700 }, (_, i) => (i * 7 + 48) % 256);
const profile = (root = ROOT) => Buffer.from(iosTrust.file.body(root)).toString('utf8');
const all = (xml, key) => [...xml.matchAll(new RegExp(`<key>${key}</key><(?:string|integer)>([^<]*)<`, 'g'))].map((m) => m[1]);
const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

test('the certificate is offered as a configuration profile', () => {
  assert.equal(iosTrust.file.name, 'office-species.mobileconfig');
  assert.equal(iosTrust.file.type, 'application/x-apple-aspen-config');
});

test('the profile installs the root as a certificate authority, and nothing else', () => {
  const xml = profile();
  // The profile itself, and one thing in it.
  assert.deepEqual(all(xml, 'PayloadType'), ['Configuration', 'com.apple.security.root']);
  const data = [...xml.matchAll(/<data>([^<]*)<\/data>/g)];
  assert.equal(data.length, 1);
  assert.deepEqual(new Uint8Array(Buffer.from(data[0][1], 'base64')), ROOT);
  assert.deepEqual(all(xml, 'PayloadDisplayName'), ['Office Species', 'Office Species']);
});

test('the same root makes the same profile, and another root another one', () => {
  assert.equal(profile(), profile());
  const other = profile(Uint8Array.from(ROOT, (b, i) => (i === 699 ? b ^ 1 : b)));
  const ids = (xml) => [...all(xml, 'PayloadUUID'), ...all(xml, 'PayloadIdentifier')];
  // iOS replaces a profile with the same identifier: two offices must not.
  assert.equal(new Set([...ids(profile()), ...ids(other)]).size, 8);
  for (const uuid of all(profile(), 'PayloadUUID')) assert.match(uuid, UUID);
});

test('Apple\'s own tool reads the profile', { skip: process.platform !== 'darwin' }, () => {
  execFileSync('plutil', ['-lint', '-'], { input: profile() });
});

test('the steps cover installing, trusting, adding the app and taking it all away', () => {
  assert.deepEqual(iosTrust.steps, ['ios.download', 'ios.install', 'ios.trust', 'ios.home', 'ios.open', 'ios.scan', 'ios.alerts']);
  assert.deepEqual(iosTrust.removeSteps, ['ios.alertsOff', 'ios.removeApp', 'ios.removeTrust']);
});

test('an iPhone tells its Home Screen app from a Safari tab', async () => {
  const tab = { state: 'needs-install', steps: ['ios.home', 'ios.open', 'ios.scan'] };
  const app = { state: 'ready', steps: [] };
  await inBrowser({ window: window(false), navigator: { userAgent: SAFARI } }, () => assert.deepEqual(ios.install(), tab));
  await inBrowser({ window: window(true), navigator: {} }, () => assert.deepEqual(ios.install(), app));
  await inBrowser({ window: window(false), navigator: { standalone: true } }, () => assert.deepEqual(ios.install(), app));
});

test('a refusal comes with the iPhone\'s steps', async () => {
  await inBrowser(refused, async () => {
    assert.deepEqual(await ios.askForAlerts('key'), { ok: false, why: 'denied', steps: ['ios.alerts'] });
  });
  // A Safari tab has no push at all, and the way there is to add the app.
  await inBrowser({ window: window(false), navigator: { userAgent: SAFARI } }, async () => {
    assert.deepEqual(await ios.askForAlerts('key'), { ok: false, why: 'needs-install', steps: ['ios.home', 'ios.open', 'ios.scan'] });
  });
});

const WEBKIT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const inTab = (userAgent) => inBrowser({ window: window(false), navigator: { userAgent } }, () => ios.install());

test('Safari, and the browsers that can add to the Home Screen as it does, are asked to add the app', async () => {
  for (const userAgent of [
    `${WEBKIT} Version/27.0 Mobile/15E148 Safari/604.1`,
    `${WEBKIT} CriOS/140.0.0.0 Mobile/15E148 Safari/604.1`,
    `${WEBKIT} FxiOS/140.0 Mobile/15E148 Safari/605.1.15`,
    `${WEBKIT} EdgiOS/140.0 Mobile/15E148 Safari/604.1`
  ]) assert.equal((await inTab(userAgent)).state, 'needs-install', userAgent);
});

test('a browser inside another app can\'t be used, and is told the way through Safari', async () => {
  for (const userAgent of [
    // A plain web view names no browser.
    `${WEBKIT} Mobile/15E148`,
    `${WEBKIT} Mobile/15E148 Safari Line/15.0.0`,
    `${WEBKIT} Mobile/15E148 [FBAN/FBIOS;FBAV/500.0]`,
    `${WEBKIT} Mobile/15E148 Instagram 390.0.0 (iPhone17,1)`,
    `${WEBKIT} Mobile/15E148 MicroMessenger/8.0.50 Safari/604.1`
  ]) assert.deepEqual(await inTab(userAgent), { state: 'unsupported', steps: ['ios.home', 'ios.open', 'ios.scan'] }, userAgent);
});

test('the app on the Home Screen is ready, though it names no browser either', async () => {
  await inBrowser({ window: window(true), navigator: { userAgent: `${WEBKIT} Mobile/15E148`, standalone: true } },
    () => assert.deepEqual(ios.install(), { state: 'ready', steps: [] }));
});

test('asking for alerts inside another app says it can\'t be done there', async () => {
  await inBrowser({ window: window(false), navigator: { userAgent: `${WEBKIT} Mobile/15E148` } }, async () => {
    assert.deepEqual(await ios.askForAlerts('key'), { ok: false, why: 'unsupported', steps: ['ios.home', 'ios.open', 'ios.scan'] });
  });
});

/**
 * A page as `ios.onFront` sees it: the row of an approval's buttons so far down the document, in a
 * window 800 high. `change` is what a redraw does: the row moves, and the browser may have pulled
 * the scroll back already, as it does when the page gets shorter.
 */
function approvalPage({ top = 1000, scrollY = 600 } = {}) {
  const page = { top, scrollY, hash: '#/approval/a', listeners: {}, observers: [] };
  const row = {
    getBoundingClientRect: () => ({ top: page.top - page.scrollY, bottom: page.top - page.scrollY + 100 })
  };
  const deny = { closest: () => row };
  class Observer {
    constructor(cb) { this.cb = cb; this.on = false; page.observers.push(this); }
    observe() { this.on = true; }
    disconnect() { this.on = false; }
  }
  page.globals = {
    window: {
      innerHeight: 800,
      scrollX: 0,
      get scrollY() { return page.scrollY; },
      scrollTo: (x, y) => { page.scrollY = y; },
      addEventListener: (name, cb) => { page.listeners[name] = cb; },
      removeEventListener: (name) => { delete page.listeners[name]; }
    },
    document: {
      body: {},
      querySelector: (selector) => (selector === '[data-deny]' ? deny : null),
      addEventListener() {},
      removeEventListener() {}
    },
    location: { get hash() { return page.hash; } },
    MutationObserver: Observer,
    ResizeObserver: Observer
  };
  page.change = (to, clamped) => {
    page.top = to;
    if (clamped !== undefined) page.scrollY = clamped;
    for (const observer of page.observers) if (observer.on) observer.cb();
  };
  page.scroll = (to) => { page.scrollY = to; page.listeners.scroll?.(); };
  /** Where on the screen the buttons are. */
  page.onScreen = () => row.getBoundingClientRect().top;
  return page;
}

/** Start the app on such a page, and look at it. */
function watched(options, run) {
  const page = approvalPage(options);
  return inBrowser(page.globals, () => {
    const stop = ios.onFront(() => {});
    page.change(page.top);
    return run(page, stop);
  });
}

// Without this, what arrives above pushes the buttons out from under a finger.
test('the buttons of an approval stay where they are on screen when the page above them changes', async () => {
  await watched({}, (page) => {
    assert.equal(page.onScreen(), 400);
    page.change(2000);
    assert.equal(page.onScreen(), 400);
    page.change(1800);
    assert.equal(page.onScreen(), 400);
  });
});

test('they stay there when the browser has already pulled the scroll back, as for a shorter page', async () => {
  await watched({}, (page) => {
    page.change(800, 450);
    assert.equal(page.onScreen(), 400);
  });
});

test('it is where the person last scrolled them to that they stay', async () => {
  await watched({}, (page) => {
    page.scroll(900);
    page.change(1300);
    assert.equal(page.onScreen(), 100);
  });
});

test('nothing is scrolled while the buttons are off screen, or for another request\'s page', async () => {
  await watched({ scrollY: 0 }, (page) => {
    page.change(2000);
    assert.equal(page.scrollY, 0);
  });
  await watched({}, (page) => {
    page.hash = '#/approval/b';
    page.change(2000);
    assert.equal(page.scrollY, 600);
  });
});

test('stopping stops the watching', async () => {
  await watched({}, (page, stop) => {
    stop();
    page.change(2000);
    assert.equal(page.scrollY, 600);
  });
});

// What a stylesheet does is seen on the simulator. This holds what a later edit could lose unnoticed.
test('the iPhone\'s styles touch no other phone, and follow the system\'s text size', () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/phone/platform/ios.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].flatMap((m) => m[1].split(/,(?![^(]*\))/));
  assert.ok(selectors.length > 0);
  for (const selector of selectors) assert.match(selector.trim(), /^:root\[data-platform='ios'\]/, selector);
  // Safari takes the phone's text size only from one of Apple's text styles.
  assert.match(css, /font:\s*-apple-system-body/);
  // Only one of the two may move the page when something changes: ios.ts.
  const unanchored = [...css.matchAll(/([^{}]+)\{[^}]*overflow-anchor:\s*none/g)].flatMap((m) => m[1].trim().split(/,\s*/));
  assert.ok(unanchored.length > 0);
  // Only where ios.ts takes over: every other page keeps what WebKit does for it.
  for (const selector of unanchored) assert.ok(selector.includes(':has([data-deny])'), selector);
  // At the largest sizes a rem is over 50px: what surrounds a command must not grow with it, or
  // a narrow phone shows three letters of it to a line.
  assert.match(css, /\.numbered \.ln\s*\{[^}]*padding-left:\s*min\(2\.5rem,\s*\d+vw\)/);
  assert.match(css, /\.numbered \.ln::before\s*\{[^}]*font-size:\s*min\(1em,\s*\d+vw\)/);
});
