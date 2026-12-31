'use strict';
// The words the app gives the phone parts: every one the setup page and the alerts ask for is found.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { phoneText } = loadTs('src/main/phone/text.ts');
const { iosTrust } = loadTs('src/shared/phone/trust-ios.ts');
const { androidTrust } = loadTs('src/shared/phone/trust-android.ts');
const english = require('../src/locales/en/app.json').native.phone;

test('the setup page and the alerts are shown words, not the names of words', () => {
  const keys = [
    'setup.title', 'setup.download', 'setup.fingerprint', 'setup.other.ios', 'setup.other.android',
    ...[...iosTrust.steps, ...androidTrust.steps].map((id) => `steps.${id}`),
    ...Object.keys(english.labels).map((id) => `labels.${id}`),
    ...Object.keys(english.alerts).map((kind) => `alerts.${kind}`)
  ];
  for (const key of keys) {
    const said = phoneText(key);
    assert.equal(typeof said, 'string', key);
    assert.ok(said && !said.endsWith(key), `${key} has no words: ${said}`);
  }
});

test('the app gives the phone parts those words', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/index.ts'), 'utf8');
  assert.match(main, /createPhone\(\{[\s\S]*?\n {2}text: phoneText,/);
});
