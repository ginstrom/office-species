'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { X509Certificate } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { android } = loadTs('src/phone/platform/android.ts');
const { androidTrust } = loadTs('src/shared/phone/trust-android.ts');
const { makeChain } = loadTs('src/main/phone/cert.ts');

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

const AGENTS = {
  chrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (Android 15; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
  insideAnApp: 'Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36'
};

/** `display`: how the page is shown, as a `display-mode` media query answers it. */
const installIn = (userAgent, display = 'browser') => inBrowser({
  navigator: { userAgent },
  window: { matchMedia: (query) => ({ matches: query === `(display-mode: ${display})` }) }
}, () => android.install());

test('the certificate is offered as the root, for the phone to install', async () => {
  const chain = await makeChain('192.168.1.20', Date.now());
  const body = androidTrust.file.body(chain.root);
  assert.deepEqual(body, chain.root);
  // Android installs it under "CA certificate" only if it says it is one.
  assert.equal(new X509Certificate(Buffer.from(body)).ca, true);
  assert.equal(androidTrust.file.name, 'office-species.crt');
  assert.equal(androidTrust.file.type, 'application/x-x509-ca-cert');
});

test('the warning comes before the step that brings it up', () => {
  const at = (id) => androidTrust.steps.indexOf(id);
  assert.ok(at('android.download') < at('android.warning'));
  assert.ok(at('android.warning') < at('android.install'));
});

test('every step has its words in Japanese and English', () => {
  for (const lang of ['ja', 'en']) {
    const words = require(`../src/locales/${lang}/app.json`).native.phone.steps.android;
    for (const id of [...androidTrust.steps, ...androidTrust.removeSteps]) assert.ok(words[id.slice('android.'.length)], `${lang} ${id}`);
  }
});

test('an Android tab can stay a tab, and is told how to make an app of it', async () => {
  assert.deepEqual(await installIn(AGENTS.chrome), { state: 'optional', steps: ['android.app', 'android.shortcut'] });
});

test('opened as an app, it is ready', async () => {
  assert.deepEqual(await installIn(AGENTS.chrome, 'standalone'), { state: 'ready', steps: [] });
});

test('Samsung Internet is told to add it to the Home screen, not where Chrome keeps the choice', async () => {
  assert.deepEqual(await installIn(AGENTS.samsung), { state: 'optional', steps: ['android.shortcut'] });
});

test('Firefox is not supported, however it is shown, and is sent to Chrome', async () => {
  for (const display of ['browser', 'standalone']) {
    assert.deepEqual(await installIn(AGENTS.firefox, display), { state: 'unsupported', steps: ['android.open'] });
  }
});

test('a browser inside another app is not used: a code spent there would be lost', async () => {
  assert.deepEqual(await installIn(AGENTS.insideAnApp), { state: 'unsupported', steps: ['android.open'] });
});

test('a refusal comes with Android\'s steps', async () => {
  const refused = {
    window: { PushManager: function () {} },
    navigator: { userAgent: AGENTS.chrome, serviceWorker: {} },
    Notification: { requestPermission: async () => 'denied' }
  };
  await inBrowser(refused, async () => {
    assert.deepEqual(await android.askForAlerts('key'), { ok: false, why: 'denied', steps: ['android.alerts'] });
  });
});
