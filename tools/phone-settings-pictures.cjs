'use strict';
// Pictures of Settings → Phone in the real built app, over the stand-in relay, to look at: no phone, the code, the six
// digits, a phone in each mode, a pairing that failed, and a phone with an old app. No agent, model or money.
//
//   npm run build && node tools/phone-settings-pictures.cjs <en|ja>     into out/phone-settings-<language>
//
// The phones are the phone apps' own client in Node, with keys in software that say what their level is.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocket } = require('ws');
const { words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');
const { runLimit } = require('./limits.cjs');
const { readQr } = require('./read-qr.cjs');
const loadTs = require('../test/load-ts.cjs');
const { softwareKeys } = require('../test/phone-keys.cjs');
const { memoryStorage } = require('../test/phone-parts.cjs');
const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const { readInvitation } = loadTs('src/shared/phone/relayProtocol.ts');

const LANG = process.argv[2];
const NAMES = { en: ['New phone', 'Phone without a fingerprint', 'Old tablet'], ja: ['新しいスマホ', '指紋のないスマホ', '古いタブレット'] }[LANG];
assert.ok(NAMES, 'the language is en or ja');
const OUT = path.join(__dirname, '..', 'out', `phone-settings-${LANG}`);
const ORIGIN = 'http://127.0.0.1:8788';
/** An opening of version 1, which this desktop no longer speaks. */
const OLD_OPENING = [0x4f, 0x53, 1, 1, 1];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// As in demo-phone.cjs: a stand-in for the keyring, which Linux without a desktop doesn't have.
const watch = () => `const { safeStorage } = require('electron'); const crypto = require('node:crypto');
  const aes = (make, bytes) => { const c = crypto[make]('aes-256-cbc', Buffer.alloc(32, 7), Buffer.alloc(16, 7)); return Buffer.concat([c.update(bytes), c.final()]); };
  safeStorage.isEncryptionAvailable = () => true;
  safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
  safeStorage.encryptString = (text) => aes('createCipheriv', Buffer.from(text, 'utf8'));
  safeStorage.decryptString = (bytes) => aes('createDecipheriv', bytes).toString('utf8');`;

function openPhone(relayOrigin, keys, { old = false } = {}) {
  return new PhoneConnection({
    keys, storage: memoryStorage(), relayOrigin, kind: 'ios', defaultLang: LANG,
    socket: (url, protocols) => {
      const ws = Object.assign(new WebSocket(url, protocols, { origin: ORIGIN }), { binaryType: 'arraybuffer' });
      if (old) {
        const send = ws.send.bind(ws);
        ws.send = (data) => send(typeof data === 'string' ? data : Uint8Array.from([...OLD_OPENING, ...new Uint8Array(data).subarray(OLD_OPENING.length)]));
      }
      return ws;
    },
    fetch: (url, init = {}) => fetch(url, { ...init, headers: { ...init.headers, Origin: ORIGIN } }),
    clock: { now: Date.now, setTimeout, clearTimeout }
  });
}

async function main() {
  runLimit('phone-settings-pictures', 4 * 60_000).at('the pictures');
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const relay = await startStandinRelay({ allowedPwaOrigin: ORIGIN });
  const text = words(LANG);
  const ui = await office({
    code: LANG, out: OUT, seconds: 220, workers: ['pig'], watch,
    env: { OFFICE_SPECIES_RELAY_ORIGIN: relay.relayOrigin }, config: { keepWorkingOnClose: true, autoUpdate: false }
  });
  const has = (selector) => ui.until(selector, () => ui.run(`!!document.querySelector(${JSON.stringify(selector)})`));
  const click = (selector) => ui.until(`to press ${selector}`, () => ui.run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled) return false; e.click(); return true; })()`));
  const pressNamed = (name) => ui.until(name, () => ui.run(`(() => { const b = [...document.querySelectorAll('button, [role=tab]')].find((e) => [e.textContent.trim(), e.getAttribute('aria-label'), e.getAttribute('title')].includes(${JSON.stringify(name)})); b?.click(); return !!b; })()`));
  /** With this part in the middle of the window. */
  const picture = async (name, selector) => {
    await has(selector);
    await ui.run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
    await sleep(300);
    await ui.shot(name);
  };
  const phones = [];
  const scan = async (keys, options) => {
    await click('[data-phone-pair-box] button');
    await has('[data-phone-qr]');
    const found = readInvitation(await readQr(ui), 'd');
    assert.ok(found.ok, `the code can't be used: ${found.why}`);
    const phone = openPhone(relay.relayOrigin, keys, options);
    phones.push(phone);
    await phone.start({ invitation: found.value });
    phone.confirmConnect();
  };

  try {
    await pressNamed(text.shell.settings);
    await pressNamed(text.settings.nav.phone);
    await picture('1-off', '[data-phone-connect-box]');
    await click('[data-phone-connect-box] button');
    await picture('2-code', '[data-phone-qr]');
    await click('[data-phone-pair-box] button:last-of-type');

    const levels = [softwareKeys(), softwareKeys({ level: 'trusted-environment', authorize: null }), softwareKeys({ level: 'software' })];
    for (const [i, keys] of levels.entries()) {
      await scan(keys);
      await picture(`3-digits-${i + 1}`, '[data-phone-check]');
      await ui.run(`(() => { const box = document.querySelector('[data-phone-name]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, ${JSON.stringify(NAMES[i])}); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await click('[data-phone-pair] button');
      await ui.until('the phone in the list', () => ui.run(`document.querySelectorAll('[data-phone-row]').length === ${i + 1}`));
    }
    await picture('4-modes', '[data-phone-row]:nth-of-type(3)');

    const wrong = softwareKeys();
    const { signIdentity } = wrong;
    wrong.signIdentity = (id, data) => signIdentity.call(wrong, id, Uint8Array.from(data, (b) => b ^ 1));
    await scan(wrong);
    await picture('5-failed', '[data-phone-pairing-failed]');
    await scan(softwareKeys(), { old: true });
    await picture('6-old-app', '[data-phone-old-app]');
    assert.deepEqual(ui.errors, [], 'the app reported errors');
    console.log(OUT);
  } finally {
    for (const phone of phones) phone.stop();
    await ui.close();
    await relay.close();
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
