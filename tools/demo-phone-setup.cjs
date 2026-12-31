'use strict';
// The guided phone setup in the real app, in Japanese with an iPhone and in English with an Android phone: from the
// button in the title bar to a connected phone. NetBird, the phone, the push service and the keyring are played by this script. It
// looks for no real NetBird, listens only on this computer, and sends nothing to Apple or Google. No agent or money.
//
// It fails if anything listens before a phone is chosen, if a screen doesn't go on by itself when it should, if a
// signal lets a phone in, if a screen is wider than its window, or if a word is missing.
//
//   npm run build && node tools/demo-phone-setup.cjs [ja|en]
//
// The pictures go in out/phone-setup-demo.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { generateKeyPairSync, sign } = require('node:crypto');
const WebSocket = require('ws');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');
const { runLimit } = require('./limits.cjs');
const { standIns } = require('./phone-stand-ins.cjs');
const { createPushService } = require('./phone-fixture/push.cjs');
const loadTs = require('../test/load-ts.cjs');

const { signedText } = loadTs('src/shared/phone/protocol.ts');
const OUT = path.join(ROOT, 'out', 'phone-setup-demo');

/** A phone, as far as the office can tell. */
function createPhoneClient(kind) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  let device = null;
  let socket = null;
  const heard = [];
  const until = async (type) => {
    for (let i = 0; i < 200; i++) {
      const at = heard.findIndex((m) => m.t === type);
      if (at >= 0) return heard.splice(at, 1)[0];
      await sleep(50);
    }
    throw new Error(`the phone never heard “${type}”, only ${heard.map((m) => m.t)}`);
  };
  const say = (m) => socket.send(JSON.stringify(m));
  const connect = async (url) => {
    heard.length = 0;
    socket = new WebSocket(`${url.replace('https', 'wss')}/office`, { origin: url, rejectUnauthorized: false });
    socket.on('message', (data) => heard.push(JSON.parse(data)));
    socket.on('error', () => {});
    return until('hello');
  };
  return {
    say,
    async pair(url, code) {
      await connect(url);
      say({ t: 'pair', code, publicKey: key, platform: kind });
      return (await until('pairing')).check;
    },
    async paired() { device = (await until('paired')).device; },
    async signIn(url) {
      const hello = await connect(url);
      const text = signedText({ office: hello.office, run: hello.run, nonce: hello.nonce, device, origin: url });
      say({ t: 'auth', device, sig: sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') });
      await until('welcome');
    },
    leave: () => socket?.terminate()
  };
}

const ask = (url) => new Promise((resolve, reject) => {
  (url.startsWith('https') ? https : http).get(url, { rejectUnauthorized: false, agent: false }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; }).on('end', () => resolve({ status: res.statusCode, body }));
  }).on('error', reject);
});

async function setup(code, kind) {
  const text = words(code);
  const say = text.phoneSetup;
  const out = path.join(OUT, code);
  fs.mkdirSync(out, { recursive: true });
  const push = await createPushService();
  const phone = createPhoneClient(kind);
  const ui = await office({
    code, out, seconds: 170, workers: ['pig'], env: { MD_PHONE_LOOPBACK: '1' }, config: { autoUpdate: false, appTheme: 'light' },
    watch: (at) => standIns({ netbird: at('netbird'), push: push.url, keyring: true })
  });
  const netbird = (status) => fs.writeFileSync(ui.at('netbird'), JSON.stringify(status));
  const run = (js) => ui.run(js);
  const has = (selector) => ui.until(selector, () => run(`!!document.querySelector(${JSON.stringify(selector)})`));
  const click = (selector) => ui.until(`to press ${selector}`, () => run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled) return false; e.click(); return true; })()`));
  const press = (name) => ui.until(`“${name}”`, () => run(`(() => { const b = [...document.querySelectorAll('[data-phone-guide] button, [data-phone-list] button')].find((e) => !e.disabled && [e.textContent.trim(), e.getAttribute('title'), e.getAttribute('aria-label')].includes(${JSON.stringify(name)})); b?.click(); return !!b; })()`));
  const read = (selector) => ui.until(selector, () => run(`document.querySelector(${JSON.stringify(selector)})?.textContent`));
  const at = (step) => has(`[data-phone-guide="${step}"]`);
  const part = (id) => has(`[data-phone-part="${id}"]`);
  const button = (state) => has(`[data-phone-button="${state}"]`);
  const look = async (name) => {
    await sleep(250);
    const problems = await run(`(() => {
      const found = [];
      const box = document.querySelector('[data-phone-guide], [data-phone-list]');
      const inner = box?.getBoundingClientRect();
      if (!box) found.push('nothing to see');
      else if (inner.left < 0 || inner.right > innerWidth || inner.top < 0 || inner.bottom > innerHeight) found.push('it does not fit in the window');
      for (const e of box?.querySelectorAll('*') ?? []) if (e.getBoundingClientRect().right > inner.right + 1) found.push('too wide: ' + e.tagName + ' ' + e.textContent.slice(0, 50));
      for (const key of box?.innerText.match(/\\b(phoneSetup|settings|native|common)\\.[a-zA-Z][\\w.]*/g) ?? []) found.push('a key with no text: ' + key);
      return found;
    })()`);
    await ui.picture(path.join(out, `${name}.png`));
    assert.deepEqual(problems, [], `${name}, in ${code}`);
  };
  const folder = ui.at('user', 'data', 'phone');

  try {
    // The button, from the keyboard. Looking starts nothing.
    await button('none');
    assert.equal(await run(`document.querySelector('[data-phone-button]').getAttribute('aria-label')`), say.connect);
    await run(`(document.querySelector('[data-phone-button]').focus(), true)`);
    for (const type of ['rawKeyDown', 'char', 'keyUp']) await ui.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'char' ? { text: '\r' } : {}) });
    await at('phone');
    await look('1-phone');
    await click(`[data-phone-kind="${kind}"] button`);

    // No NetBird: the steps for it. Still nothing listens, and there is no folder.
    await at('network');
    await has('[data-phone-netbird="missing"]');
    await has('[data-phone-qr]');
    await look('2-network');
    assert.equal(fs.existsSync(folder), false, 'the phone folder was made before there was a network');
    netbird({ daemonStatus: 'NeedsLogin', netbirdIp: '' });
    await has('[data-phone-netbird="installed"]');
    // It connects, and its address is taken without asking.
    netbird({ daemonStatus: 'Connected', netbirdIp: '127.0.0.1/16' });
    await part('scan');
    assert.ok((await read('[data-phone-using]')).startsWith(say.usingNetBird));
    const page = await read('[data-phone-setup-url]');
    await look('3-certificate-scan');

    // The phone opens the page and downloads the file, and the setup follows.
    const shown = await ask(`${page}${kind}`);
    assert.equal(shown.status, 200);
    assert.ok(shown.body.includes(text.native.phone.labels[kind === 'ios' ? 'trustSettings' : 'caCertificate']));
    fs.writeFileSync(path.join(out, 'setup-page.html'), shown.body);
    await part('download');
    await look('3-certificate-download');
    await ask(`${page}${kind === 'ios' ? 'office-species.mobileconfig' : 'office-species.crt'}`);
    await part('install');
    await look('3-certificate-install');

    // Closed halfway, and gone on with: the page closes, and the place is kept.
    await press(say.later);
    await button('partway');
    await ask(page).then(() => assert.fail('the setup page stayed open'), () => {});
    await click('[data-phone-button]');
    await part('scan');
    for (const id of kind === 'ios' ? ['download', 'install', 'trust', 'check'] : ['download', 'install', 'check']) {
      await click('[data-phone-part-next] button');
      await part(id);
      if (id === 'trust' || id === 'check') await look(`3-certificate-${id}`);
    }

    // It gets here without trust, and the setup says what was missed. Then with.
    const codeShown = (await read('[data-phone-code]')).replaceAll(' ', '');
    const url = await ui.until('the address', () => run(`window.cth.phoneState().then((s) => s.url)`));
    await ask(`${url}/`);
    await has('[data-phone-trouble="not-trusted"]');
    await look('3-certificate-not-trusted');
    await ask(`${url}/sw.js`);
    await at('pair');
    assert.equal((await read('[data-phone-code]')).replaceAll(' ', ''), codeShown, 'the code was replaced while the phone may have had it');
    assert.equal(await run(`window.cth.phoneState().then((s) => s.phones.length)`), 0, 'a signal let a phone in');
    await look('4-pair');

    // The code, four digits and a name.
    const check = await phone.pair(url, codeShown);
    await at('confirm');
    assert.equal(await read('[data-phone-check]'), check);
    await look('4-confirm');
    await run(`(() => { const box = document.querySelector('[data-phone-name]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, ${JSON.stringify(code === 'ja' ? 'わたしのスマホ' : 'My phone')}); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click('[data-phone-pair] button');
    await phone.paired();
    await at('permissions');
    assert.equal(await run(`document.querySelector('[data-phone-can="look"]').checked`), true, 'more than looking was chosen already');
    await click('[data-phone-can="approve"]');
    await look('5-permissions');
    await click('[data-phone-guide-next] button');

    // Alerts: on from the phone, a test, and the phone opens it.
    await has('[data-phone-alerts="off"]');
    assert.deepEqual(await run(`window.cth.phoneState().then((s) => s.phones[0].can)`), ['command', 'approve']);
    phone.say({ t: 'alerts', kinds: ['decision'], subscription: push.subscription('web.push.apple.com') });
    await has('[data-phone-alerts="on"]');
    await look('6-alerts');
    await click('[data-phone-test-send] button');
    await has('[data-phone-test="sent"]');
    assert.equal(push.received.length, 1);
    const { message } = push.received[0];
    assert.equal(message.notification.body, text.native.phone.alerts.test);
    await look('6-alerts-sent');
    phone.say({ t: 'opened', alert: message.notification.tag });
    await has('[data-phone-test="opened"]');
    await click('[data-phone-guide-next] button');

    // The rule in NetBird: with the ports the app really uses, and the phone coming back.
    await at('limit');
    assert.equal(await read('[data-phone-ports]'), `${new URL(url).port}, 47821`);
    await look('7-limit');
    await press(say.limit.made);
    await click('[data-phone-confirm] button');
    await has('[data-phone-limit="waiting"]');
    phone.leave();
    await ui.until('the phone to be gone', () => run(`window.cth.phoneState().then((s) => !s.phones[0].connected)`));
    await sleep(500);
    await phone.signIn(url);
    await has('[data-phone-limit="worked"]');
    await click('[data-phone-guide-next] button');
    await at('done');
    await look('8-done');
    await click('[data-phone-guide-finish] button');

    // The button has a list now, and nothing is left to go on with.
    await button('connected');
    assert.equal(await run(`window.cth.getConfig().then((c) => c.phoneGuide ?? null)`), null);
    await click('[data-phone-button]');
    await has('[data-phone-listed="connected"]');
    await look('9-list');
    await press(say.add);
    await at('phone');
    await click(`[data-phone-kind="${kind}"] button`);
    // The network is known already.
    await part('scan');
    assert.deepEqual(ui.errors, [], 'the app reported errors');
    assert.ok(!ui.log().includes('127.0.0.1/16'), 'what NetBird said is in the log');
    console.log(`the phone setup, in ${code}: done`);
  } catch (error) {
    await ui.picture(path.join(out, 'failed.png')).catch(() => {});
    throw error;
  } finally {
    phone.leave();
    await ui.close();
    await push.close();
  }
}

async function main() {
  assert.ok(fs.existsSync(path.join(ROOT, 'out/phone/index.html')), 'build the app first: npm run build');
  const only = process.argv[2];
  fs.rmSync(OUT, { recursive: true, force: true });
  runLimit('demo-phone-setup', 4 * 60_000).at('the setup');
  // Side by side: each has its own app and folder.
  await Promise.all([['ja', 'ios'], ['en', 'android']].filter(([code]) => !only || code === only).map(([code, kind]) => setup(code, kind)));
  console.log(OUT);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
