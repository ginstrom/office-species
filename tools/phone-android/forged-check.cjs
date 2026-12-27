#!/usr/bin/env node
'use strict';
/**
 * With our root trusted, does Chrome on Android refuse what a stolen intermediate
 * key could sign?
 *
 *   node tools/phone-android/forged-check.cjs --state <folder> [--out <folder>]
 *
 * The folder is the S2 server's, or the phone fixture's `--state`: whichever
 * certificate the emulator trusts.
 *
 * Needs our emulator, with that folder's certificate installed as a CA
 * certificate and Chrome past its first run. It installs nothing. For the run it
 * makes bank.example mean this Mac in Chrome, and takes that back afterwards.
 */

const { execFileSync } = require('node:child_process');
const { createPrivateKey, webcrypto } = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
require('reflect-metadata');
const x509 = require('@peculiar/x509');
const loadTs = require('../../test/load-ts.cjs');
const chrome = require('./cdp.cjs');

const ADDRESS = '10.0.2.2'; // what the emulator calls this Mac's loopback
const PORT = 47860;
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGNING = { name: 'ECDSA', hash: 'SHA-256' };
const DAY = 86_400_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const adb = (...args) => execFileSync('adb', ['-s', 'emulator-5590', ...args], { encoding: 'utf8' });

/** What the S2 server wrote, or what the fixture sealed with the key beside it. */
function chainIn(state) {
  const s2 = path.join(state, `chain-${ADDRESS}.json`);
  if (fs.existsSync(s2)) return JSON.parse(fs.readFileSync(s2, 'utf8'));
  const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
  const { createKeyCipher } = loadTs('src/core/secrets.ts');
  const key = fs.readFileSync(path.join(state, 'fixture.key'));
  const chain = createDeviceStore({ dir: path.join(state, 'phone'), cipher: () => createKeyCipher(key) }).keys().chain;
  if (chain?.address !== ADDRESS) throw new Error(`${state} has no certificate for ${ADDRESS}`);
  return chain;
}

/** A server certificate for `names`, the way somebody holding the intermediate's key would make it. */
async function forge(chain, names) {
  const issuerKey = await webcrypto.subtle.importKey(
    'pkcs8', createPrivateKey(chain.intermediateKey).export({ type: 'pkcs8', format: 'der' }), ALGORITHM, false, ['sign']);
  const keys = await webcrypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify']);
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: `01${Date.now().toString(16)}${Math.floor(Math.random() * 256).toString(16).padStart(2, '0')}`,
    subject: 'CN=Forged', issuer: new x509.X509Certificate(chain.intermediate).subject,
    notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + 30 * DAY),
    signingAlgorithm: SIGNING, publicKey: keys.publicKey, signingKey: issuerKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension(names)
    ]
  });
  return {
    cert: `${cert.toString('pem')}\n${chain.intermediate}`,
    key: x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY')
  };
}

/** Chrome reads this file only while it's Android's debug app. */
async function startChrome(flags) {
  adb('shell', 'am', 'force-stop', 'com.android.chrome');
  if (flags) {
    adb('shell', `echo '_ ${flags}' > /data/local/tmp/chrome-command-line`);
    adb('shell', 'am', 'set-debug-app', '--persistent', 'com.android.chrome');
  } else {
    adb('shell', 'rm', '-f', '/data/local/tmp/chrome-command-line');
    adb('shell', 'am', 'clear-debug-app');
  }
  adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', 'about:blank', 'com.android.chrome');
}

async function main() {
  const { values: o } = parseArgs({ options: { state: { type: 'string' }, out: { type: 'string' } } });
  if (!o.state) throw new Error('Usage: node tools/phone-android/forged-check.cjs --state <folder> [--out <folder>]');
  const chain = chainIn(o.state);
  const out = o.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'phone-android-forged-'));
  fs.mkdirSync(out, { recursive: true });

  const dns = (value) => ({ type: 'dns', value });
  const ip = (value) => ({ type: 'ip', value });
  const forged = (...names) => forge(chain, names);
  const cases = [
    // These two must load: they show the root is trusted and the forger's certificates work.
    { label: 'ours', trusted: true, host: ADDRESS, tls: { cert: chain.server + chain.intermediate, key: chain.serverKey } },
    { label: 'forged-permitted-address', trusted: true, host: ADDRESS, tls: await forged(ip(ADDRESS)) },
    { label: 'forged-dns', trusted: false, host: 'bank.example', tls: await forged(dns('bank.example')) },
    { label: 'forged-dns-beside-address', trusted: false, host: 'bank.example', tls: await forged(ip(ADDRESS), dns('bank.example')) },
    { label: 'forged-wildcard', trusted: false, host: 'www.bank.example', tls: await forged(dns('*.bank.example')) },
    { label: 'forged-localhost', trusted: false, host: 'localhost', tls: await forged(dns('localhost')) },
    { label: 'forged-other-address', trusted: false, host: '127.0.0.1', tls: await forged(ip('127.0.0.1')) }
  ];

  let failed = 0;
  const reversed = [];
  await startChrome(`--host-resolver-rules="MAP bank.example ${ADDRESS}, MAP www.bank.example ${ADDRESS}"`);
  try {
    chrome.forward();
    // One tab for every case: Chrome restores old ones too, and a tab in the background doesn't answer.
    // Its debugging port and the tab can take a while on a busy Mac.
    let blank;
    for (let tries = 0; tries < 15 && !blank; tries++) {
      await wait(4_000);
      blank = (await chrome.pages().catch(() => [])).find((p) => p.url === 'about:blank');
    }
    if (!blank) throw new Error('Chrome did not open a blank tab. Is it past its first run?');
    const tab = await chrome.connect(blank);
    for (const [n, c] of cases.entries()) {
      const port = PORT + n;
      let requests = 0, connections = 0;
      const server = https.createServer(c.tls, (req, res) => {
        requests++;
        res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<meta name="viewport" content="width=device-width"><h1>ACCEPTED ${c.label}</h1>`);
      });
      server.on('connection', () => connections++);
      server.on('tlsClientError', () => {});
      await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
      // The emulator's own loopback is sent back here.
      if (c.host === 'localhost' || c.host === '127.0.0.1') {
        adb('reverse', `tcp:${port}`, `tcp:${port}`);
        reversed.push(port);
      }
      const { errorText } = await tab.send('Page.navigate', { url: `https://${c.host}:${port}/` });
      await wait(3_000);
      fs.writeFileSync(path.join(out, `${c.label}.png`), execFileSync('adb', ['-s', 'emulator-5590', 'exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }));
      server.close();
      server.closeAllConnections();
      // A refusal counts only if Chrome got as far as connecting and called the certificate itself bad. It
      // says ERR_CERT_INVALID for a name outside the limit. A wrong host or an unknown signer have codes of
      // their own, and the forger's certificate for the permitted address loads, so only the names differ.
      const ok = connections > 0 && (c.trusted
        ? !errorText && requests > 0
        : /^net::ERR_CERT_(INVALID|NAME_CONSTRAINT_VIOLATION)$/.test(errorText) && requests === 0);
      if (!ok) failed++;
      console.log(`${ok ? 'ok        ' : 'UNEXPECTED'}\t${c.label}\t${c.host}\t${requests ? 'page loaded' : 'no page'}\t${errorText ?? 'no error'}`);
    }
    tab.close();
  } finally {
    for (const port of reversed) adb('reverse', '--remove', `tcp:${port}`);
    await startChrome(null);
  }
  console.log(`\n${failed ? `${failed} UNEXPECTED` : 'All as expected'}. Screenshots: ${out}`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
