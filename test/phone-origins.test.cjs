'use strict';
// Which relay and phone app the desktop uses (src/main/phone/origins.ts). The pairing QR code opens the phone
// app's origin with the pairing secret, so a packaged app must not take it from its environment.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const phoneOrigins = (...args) => loadTs('src/main/phone/origins.ts').phoneOrigins(...args);

const PRODUCTION = { relayOrigin: 'https://relay.officespecies.com', pwaOrigin: 'https://phone.officespecies.com' };
const STAGING = { relayOrigin: 'https://relay-staging.officespecies.com', pwaOrigin: 'https://phone-staging.officespecies.com' };
const both = (origin) => ({ OFFICE_SPECIES_RELAY_ORIGIN: origin, OFFICE_SPECIES_PWA_ORIGIN: origin });

test('a packaged app uses the production origins, whatever its environment says', () => {
  for (const env of [{}, both(''), both('https://evil.example'), both('http://127.0.0.1:8788'), both(STAGING.pwaOrigin), both('nonsense')]) {
    assert.deepEqual(phoneOrigins(true, env), { ...PRODUCTION, builtIn: true }, JSON.stringify(env));
  }
});

test('an unpackaged app uses staging, or an https: or loopback http: override, each on its own', () => {
  assert.deepEqual(phoneOrigins(false, {}), STAGING);
  for (const origin of ['https://relay.example.test', 'https://relay.example.test:8443', 'http://127.0.0.1:8787', 'http://localhost:8787', 'http://[::1]:8787']) {
    assert.deepEqual(phoneOrigins(false, both(origin)), { relayOrigin: origin, pwaOrigin: origin });
  }
  assert.deepEqual(phoneOrigins(false, { OFFICE_SPECIES_RELAY_ORIGIN: 'http://127.0.0.1:1' }), { ...STAGING, relayOrigin: 'http://127.0.0.1:1' });
  assert.deepEqual(phoneOrigins(false, { OFFICE_SPECIES_PWA_ORIGIN: 'http://127.0.0.1:1' }), { ...STAGING, pwaOrigin: 'http://127.0.0.1:1' });
});

test('an unpackaged app takes no other override', () => {
  for (const bad of ['', 'nonsense', 'http://evil.example', 'http://192.168.1.2:8787', 'http://0.0.0.0:8787', 'http://127.0.0.1.evil.example', 'http://localhost.evil.example',
    'http://127.0.0.1@evil.example', 'ftp://127.0.0.1', 'ws://127.0.0.1:8787', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'blob:https://evil.example/1']) {
    assert.deepEqual(phoneOrigins(false, both(bad)), STAGING, bad);
  }
});

test('the app hands both origins to phone access from there, and nothing else in the main process reads them', () => {
  const main = read('src/main/index.ts');
  const from = main.indexOf('createPhone({');
  assert.ok(from > 0);
  const host = main.slice(from, main.indexOf('\n});', from));
  assert.match(host, /^ {2}\.\.\.phoneOrigins\(app\.isPackaged, process\.env\),?$/m);
  assert.doesNotMatch(host, /relayOrigin|pwaOrigin/, 'nothing replaces them');

  const naming = fs.readdirSync(path.join(ROOT, 'src/main'), { recursive: true })
    .filter((file) => /\.(ts|cjs|js)$/.test(file) && /OFFICE_SPECIES_(RELAY|PWA)_ORIGIN/.test(read(path.join('src/main', file))));
  assert.deepEqual(naming, [path.join('phone', 'origins.ts')]);
  assert.doesNotMatch(read('src/main/phone/index.ts'), /process\.env/);
});
