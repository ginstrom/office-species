'use strict';
// Pairs a phone with the real built app, in Japanese or English, over the stand-in relay. The phone is the phone apps' own client
// (src/shared/phoneClient) in Node, with keys in software that say they are hardware (test/phone-keys.cjs).
//
// It reads the QR code on the app's screen, compares the digits at both ends, confirms, and sees the office's job. It
// disconnects and connects again, also after the app was killed, and goes on following with the app's window closed.
// A copy of its pairing without its keys is refused. In this build it may only look: an instruction is refused, and a
// permission request stays in the terminal. Last it is removed, and phone access turned off. No agent, model or money.
//
//   npm run build && node tools/demo-phone.cjs
//   node tools/demo-phone.cjs --lang en           in English; Japanese without it
//   node tools/demo-phone.cjs --stand-in-seal     with a stand-in for the system's keyring, as always on Linux
//
// The pictures go in out/phone-demo, and in out/phone-demo-en for English. Every wait has a limit, and so has the whole run.

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocket } = require('ws');
const { words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');
const { within, runLimit } = require('./limits.cjs');
const loadTs = require('../test/load-ts.cjs');
const { softwareKeys } = require('../test/phone-keys.cjs');
const { memoryStorage } = require('../test/phone-parts.cjs');
const { PhoneConnection } = loadTs('src/shared/phoneClient/connection.ts');
const { readInvitation } = loadTs('src/shared/phone/relayProtocol.ts');

const LANG = process.argv.includes('--lang') ? process.argv[process.argv.indexOf('--lang') + 1] : 'ja';
/** What the person and the office write. */
const SAID = {
  ja: {
    phone: 'わたしのスマホ', instruction: '請求書をまとめて', approval: '月次の資料を送る',
    job: 'ログインページの不具合を直して', later: 'リリースノートを書いて'
  },
  en: {
    phone: 'My phone', instruction: 'Put the invoices together', approval: 'Send the monthly report',
    job: 'Fix the bug on the sign-in page', later: 'Write the release notes'
  }
}[LANG];
assert.ok(SAID, '--lang is ja or en');
const OUT = path.join(__dirname, '..', 'out', LANG === 'ja' ? 'phone-demo' : `phone-demo-${LANG}`);
/** CI's limit for the job leaves room for this one (ci.yml). */
const LIMIT = 5 * 60_000;
const ORIGIN = 'http://127.0.0.1:8788';
/** CI's Linux has no keyring, and without one phone access can't be turned on. */
const STAND_IN_SEAL = process.platform === 'linux' || process.argv.includes('--stand-in-seal');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A phone app that was just opened, with what it has saved and the keys in its chip. */
function openPhone(relayOrigin, storage, keys) {
  const connection = new PhoneConnection({
    keys, storage, relayOrigin, kind: 'ios', defaultLang: LANG,
    socket: (url, protocols) => Object.assign(new WebSocket(url, protocols, { origin: ORIGIN }), { binaryType: 'arraybuffer' }),
    fetch: (url, init = {}) => fetch(url, { ...init, headers: { ...init.headers, Origin: ORIGIN } }),
    clock: { now: Date.now, setTimeout, clearTimeout }
  });
  const until = async (what, check, ms = 30_000) => {
    for (const end = Date.now() + ms; ; await sleep(50)) {
      const got = check(connection.view());
      if (got) return got;
      const { link, pairing } = connection.view();
      assert.ok(Date.now() < end, `the phone never had ${what}: ${JSON.stringify({ link, pairing })}`);
    }
  };
  return {
    connection, until,
    connects: () => until('a connection', (v) => v.link === 'connected' && v.snapshot),
    sees: (title) => until(`the job ${title}`, (v) => v.link === 'connected' && v.snapshot?.jobs.some((j) => j.title === title))
  };
}

/** Loaded before the app: closes its window when a file says so, as its close button would, and says if it can be seen. */
const watch = (at) => `const { powerMonitor, safeStorage } = require('electron');
  // Nobody is at the desk while a file is there.
  powerMonitor.getSystemIdleState = () => 'active';
  powerMonitor.getSystemIdleTime = () => (require('node:fs').existsSync(${JSON.stringify(at('away'))}) ? 600 : 0);
  if (${STAND_IN_SEAL}) {
    const crypto = require('node:crypto');
    // The same bytes each time, as a keyring's: the app checks that.
    const aes = (make, bytes) => { const c = crypto[make]('aes-256-cbc', Buffer.alloc(32, 7), Buffer.alloc(16, 7)); return Buffer.concat([c.update(bytes), c.final()]); };
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
    safeStorage.encryptString = (text) => aes('createCipheriv', Buffer.from(text, 'utf8'));
    safeStorage.decryptString = (bytes) => aes('createDecipheriv', bytes).toString('utf8');
  }
  setInterval(() => {
    const fs = require('node:fs');
    const win = require('electron').BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (fs.existsSync(${JSON.stringify(at('close'))})) { fs.rmSync(${JSON.stringify(at('close'))}); win.close(); }
    fs.writeFileSync(${JSON.stringify(at('visible'))}, String(win.isVisible()));
  }, 200).unref();`;

async function main() {
  const limit = runLimit('demo-phone', LIMIT);
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const relay = await startStandinRelay({ allowedPwaOrigin: ORIGIN });
  const text = words(LANG);
  const setup = {
    code: LANG, out: OUT, seconds: 270, workers: ['pig'], watch,
    env: { OFFICE_SPECIES_RELAY_ORIGIN: relay.relayOrigin }, config: { keepWorkingOnClose: true, autoUpdate: false }
  };
  let ui = await office(setup);
  const hook = (id, event, more) => within(`the app to answer ${id}'s ${event}`, ui.hook(id, event, more));
  const here = (selector) => ui.until(selector, () => ui.run(`!!document.querySelector(${JSON.stringify(selector)})`));
  const click = (selector) => ui.until(`to press ${selector}`, () => ui.run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e?.click(); return !!e && !e.disabled; })()`));
  /** By its words, or by the name an icon has. */
  const pressNamed = (name) => ui.until(`“${name}”`, () => ui.run(`(() => { const b = [...document.querySelectorAll('button, [role=tab]')].find((e) => [e.textContent.trim(), e.getAttribute('aria-label'), e.getAttribute('title')].includes(${JSON.stringify(name)})); b?.click(); return !!b; })()`));
  const settings = async () => {
    await pressNamed(text.shell.settings);
    await pressNamed(text.settings.nav.phone);
    await here('[data-phone-section]');
  };
  /** The text of the QR code on the desktop, read from its picture as a phone's camera would. */
  async function readQr() {
    await here('[data-phone-qr]');
    const size = 600;
    const pixels = await ui.run(`(async () => {
      const img = document.querySelector('[data-phone-qr]');
      await img.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} });
      const picture = canvas.getContext('2d');
      picture.fillStyle = '#fff';
      picture.fillRect(0, 0, ${size}, ${size});
      picture.drawImage(img, 20, 20, ${size - 40}, ${size - 40});
      const { data } = picture.getImageData(0, 0, ${size}, ${size});
      let dark = '';
      for (let i = 0; i < data.length; i += 4) dark += data[i] < 128 ? 1 : 0;
      return dark;
    })()`);
    const rgba = Uint8ClampedArray.from({ length: size * size * 4 }, (_, i) => (i % 4 < 3 && pixels[i >> 2] === '1' ? 0 : 255));
    const jsqr = require('jsqr');
    const read = (jsqr.default ?? jsqr)(rgba, size, size);
    assert.ok(read, 'the QR code on the desktop cannot be read');
    return read.data;
  }
  const away = (yes) => (yes ? fs.writeFileSync(ui.at('away'), '') : fs.rmSync(ui.at('away'), { force: true }));
  /** The command line the app registered for the pig's `PermissionRequest`, in the hive's private folder. */
  function hookLine(agent) {
    const settings = JSON.parse(fs.readFileSync(path.join(ui.own, 'agents', agent, 'settings.json'), 'utf8'));
    const line = settings.hooks?.PermissionRequest?.[0]?.hooks?.[0]?.command;
    assert.ok(line, 'the app registered no PermissionRequest hook for the pig');
    assert.ok(line.includes(path.join(ui.own, 'bin')), `the hook runs from outside the private folder: ${line}`);
    return line;
  }
  /** The pig asks, through the script, as Claude Code would run it. `printed` is all it said when it ended. With
   *  `helper`, one of its sub agents asks. */
  function ask(command, helper = null) {
    const input = { command, description: SAID.approval };
    const child = spawn('/bin/sh', ['-c', hookLine('pig')], { env: { PATH: process.env.PATH, HOME: ui.at(), AGENT_ID: 'pig', HIVE_SOCK: ui.sock }, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const ended = new Promise((resolve, reject) => child.on('close', (code, signal) => (code === 0 ? resolve(out) : reject(new Error(`the hook ended with ${code ?? signal}`)))));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'demo-pig', cwd: ui.at('office'), tool_name: 'Bash', tool_input: input, ...(helper ? { agent_id: helper } : {}) }));
    return { printed: () => within(`the hook to end for “${command}”`, ended, 30_000) };
  }
  /** A job for the bear, which he gives to the pig. */
  const job = async (id, title) => {
    await hook('god', 'UserPromptSubmit', { prompt: title });
    ui.mail('god', { to: 'pig', act: 'request', subject: title, job: id });
    await ui.reaches(id, 'assigned');
  };
  const storage = memoryStorage();
  const keys = softwareKeys();
  let phone = openPhone(relay.relayOrigin, storage, keys);
  const reopen = async () => {
    phone.connection.stop();
    phone = openPhone(relay.relayOrigin, storage, keys);
    await phone.connection.start();
    await phone.connects();
  };

  try {
    limit.at('turning phone access on');
    assert.ok(!fs.existsSync(ui.at('user', 'data', 'phone')), 'phone access made its folder while off');
    await settings();
    await here('[data-phone-connect-box], [data-phone-unsealed]');
    await ui.shot('phone-off');
    assert.equal(await ui.run(`!!document.querySelector('[data-phone-unsealed]')`), false, 'this computer cannot encrypt: try --stand-in-seal');
    await click('[data-phone-connect-box] button');
    await here('[data-phone-qr], [data-phone-error]');
    assert.equal(await ui.run(`document.querySelector('[data-phone-error]')?.textContent ?? ''`), '', 'phone access was not turned on');
    await ui.until('the relay', () => ui.run(`document.querySelector('[data-phone-relay-status]')?.dataset.phoneRelayStatus === 'connected'`));
    await ui.shot('phone-code');

    limit.at('pairing');
    const invitation = readInvitation(await readQr(), 'd');
    assert.ok(invitation.ok, `the phone cannot use the QR code: ${invitation.why}`);
    await phone.connection.start({ invitation: invitation.value });
    phone.connection.confirmConnect();
    const digits = (shown) => shown.replaceAll(/\D/g, '');
    const check = digits(await ui.until('the digits', () => ui.run(`document.querySelector('[data-phone-check]')?.textContent`)));
    assert.match(check, /^\d{6}$/);
    const onPhone = () => phone.until('the digits', (v) => v.pairing?.step === 'check' && digits(v.pairing.check), 1000);
    assert.equal(await onPhone(), check, 'the two ends show different digits');
    await ui.shot('phone-confirm');
    await ui.run(`(() => { const box = document.querySelector('[data-phone-name]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, ${JSON.stringify(SAID.phone)}); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    // Whatever else changes meanwhile, the name typed stays. Each of these sends the window a new state.
    const pushed = await ui.run(`(async () => {
      let states = 0;
      const stop = window.cth.onPhoneChanged(() => { states += 1; });
      await window.cth.phoneAlways(true);
      await window.cth.phoneAlways(false);
      await new Promise((resolve) => setTimeout(resolve, 500));
      stop();
      return states;
    })()`);
    assert.ok(pushed >= 2, `the window was sent ${pushed} new states`);
    assert.equal(await ui.run(`document.querySelector('[data-phone-name]').value`), SAID.phone, 'a new state erased the name typed');
    // Comparing the digits may take longer than the 15 s a handshake has.
    limit.at('20 s of comparing the digits');
    await sleep(20_000);
    assert.equal(await onPhone(), check, 'the phone gave up on the digits');
    assert.equal(storage.pairing(), null, 'the phone saved a pairing nobody confirmed');
    await click('[data-phone-pair] button');
    await here('[data-phone-row]');
    await phone.connects();
    assert.equal(phone.connection.view().mode, 'full');
    await ui.shot('phone-paired');

    limit.at('looking, and nothing else');
    await here('[data-phone-view-only]');
    const state = await ui.run('window.cth.phoneState()');
    assert.deepEqual([state.phones.map((p) => [p.name, p.mode, p.can]), state.remoteInstructions, state.remoteApprovals], [[[SAID.phone, 'full', []]], undefined, undefined]);
    assert.deepEqual(phone.connection.view().can, []);
    const refused = new Promise((resolve) => phone.connection.onOutcome(resolve));
    assert.ok(phone.connection.send({ t: 'command', id: randomUUID(), expires: Date.now() + 20_000, do: { a: 'tell-bear', text: SAID.instruction } }));
    const { stage, reason } = await within('the answer to an instruction', refused);
    assert.deepEqual([stage, reason], ['refused', 'not-permitted']);
    const offers = '[data-phone-command-switch], [data-phone-approve-switch], [data-phone-test], [data-phone-always], [data-approval-card]';
    assert.equal(await ui.run(`document.querySelectorAll(${JSON.stringify(offers)}).length`), 0, 'the desktop offers what phones can\'t do yet');
    await pressNamed(text.settings.close);

    // The same job on both screens (A2).
    limit.at('the same job at both ends');
    const title = SAID.job;
    await job('job-1', title);
    await phone.sees(title);
    await pressNamed(text.commandCenter.tabs.jobs);
    await ui.until('the job on the desktop', () => ui.run(`document.querySelector('[data-job="job-1"]')?.textContent.includes(${JSON.stringify(title)})`));
    await ui.shot('same-job');

    limit.at('a permission request, with nobody at the desk');
    away(true);
    for (const helper of [null, 'helper-1']) {
      assert.equal(await ask('git push origin reports', helper).printed(), '', 'the hook answered for the terminal');
      assert.equal(await ui.run(`document.querySelectorAll('[data-approval-card]').length`), 0, 'the desktop shows a card');
      assert.deepEqual(phone.connection.view().snapshot.approvals, [], 'the phone is offered an answer');
    }
    await hook('pig', 'Stop');
    away(false);

    limit.at('disconnecting, and connecting again');
    const shown = (yes) => ui.until(`the phone ${yes ? 'connected' : 'gone'} on the desktop`, () => ui.run(`window.cth.phoneState().then((s) => s.phones[0].connected === ${yes})`));
    await shown(true);
    phone.connection.stop();
    await shown(false);
    await reopen();
    await shown(true);
    await phone.sees(title);

    limit.at('a copied pairing');
    phone.connection.stop();
    await shown(false);
    const record = storage.pairing();
    const others = softwareKeys();
    others.make(record.pairingId);
    const copy = openPhone(relay.relayOrigin, memoryStorage(structuredClone(record)), others);
    // The desktop's `no` and a desktop that is away look the same to the phone. The same record with its keys connects below.
    const seen = new Set();
    copy.connection.subscribe(() => seen.add(copy.connection.view().link));
    await copy.connection.start();
    await copy.until('an end', (v) => v.link === 'desktop-unavailable');
    assert.ok(!seen.has('connected'), 'a copied pairing connected');
    assert.equal(copy.connection.view().snapshot, null, 'a copied pairing saw the office');
    copy.connection.stop();
    await reopen();

    // With the app's window closed, the phone still follows.
    limit.at('the window closed');
    fs.writeFileSync(ui.at('close'), '');
    await ui.until('the window to close', async () => fs.readFileSync(ui.at('visible'), 'utf8') === 'false');
    const later = SAID.later;
    await hook('god', 'Stop');
    await job('job-2', later);
    await phone.sees(later);
    assert.equal(fs.readFileSync(ui.at('visible'), 'utf8'), 'false', 'the window came back');

    limit.at('the app killed and started again');
    const home = ui.at();
    await ui.close(true);
    await phone.until('the connection lost', (v) => v.link !== 'connected');
    ui = await office({ ...setup, home });
    await phone.until('a connection to the app started again', (v) => v.link === 'connected', 60_000);

    limit.at('removing the phone');
    await settings();
    await click('[data-phone-remove] button');
    await click('[data-phone-confirm] button');
    await phone.until('word that it was removed', (v) => v.link === 'removed');
    await phone.until('its pairing deleted', () => storage.pairing() === null);
    assert.equal(await ui.run(`document.querySelectorAll('[data-phone-row]').length`), 0);

    // Turning it off.
    await click('[data-phone-switch] button');
    await here('[data-phone-connect-box]');
    await ui.shot('phone-off-again');
    assert.equal(JSON.parse(fs.readFileSync(ui.at('user', 'data', 'phone', 'office.json'), 'utf8')).on, false);
    assert.deepEqual(ui.errors, [], 'the app reported errors');
    console.log(`a phone pairs with the real app${STAND_IN_SEAL ? ', with a stand-in for the keyring' : ''}\n${OUT}`);
  } finally {
    phone.connection.stop();
    await ui.close();
    await relay.close();
  }
}

main().then(() => process.exit(0), (e) => {
  console.error(e);
  process.exit(1);
});
