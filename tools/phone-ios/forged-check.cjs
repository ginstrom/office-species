#!/usr/bin/env node
'use strict';
/**
 * With our root trusted, does iOS refuse what a stolen intermediate key could sign?
 * Makes a throwaway root, trusts it on a simulator, and asks twice: Safari, over
 * TLS, and the system's own verifier (for names that can't be resolved here).
 *
 *   node tools/phone-ios/forged-check.cjs --device office-species-ios --address <this Mac's address>
 *
 * Use a simulator of your own: it's left trusting two throwaway roots until
 * `xcrun simctl keychain <device> reset`.
 */

const { execFileSync, spawn } = require('node:child_process');
const { createPrivateKey, webcrypto, X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
require('reflect-metadata');
const x509 = require('@peculiar/x509');
const loadTs = require('../../test/load-ts.cjs');

const { makeChain } = loadTs('src/main/phone/cert.ts');

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGNING = { name: 'ECDSA', hash: 'SHA-256' };
const DAY = 86_400_000;
const NOW = Date.now();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const newKeys = () => webcrypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify']);
const keyPem = async (key) => x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', key), 'PRIVATE KEY');

async function certificate({ subject, issuer, publicKey, signingKey, extensions }) {
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: `01${Math.floor(Math.random() * 1e12)}0`.slice(0, 14), subject, issuer,
    notBefore: new Date(NOW - DAY), notAfter: new Date(NOW + 30 * DAY),
    signingAlgorithm: SIGNING, publicKey, signingKey, extensions
  });
  return `${cert.toString('pem')}\n`;
}

/** A server certificate for `names`, the way somebody holding the issuer's key would make it. */
async function forge(issuer, names) {
  const keys = await newKeys();
  const pem = await certificate({
    subject: 'CN=Forged', issuer: issuer.name, publicKey: keys.publicKey, signingKey: issuer.key,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension(names)
    ]
  });
  return { cert: pem + issuer.pem, key: await keyPem(keys.privateKey), leaf: pem, issuer: issuer.pem };
}

/** An authority with no name limit, to show that a refusal is the limit's doing. */
async function unconstrained() {
  const keys = await newKeys();
  const name = 'CN=Office Species forged-check control';
  const pem = await certificate({
    subject: name, issuer: name, publicKey: keys.publicKey, signingKey: keys.privateKey,
    extensions: [new x509.BasicConstraintsExtension(true, 0, true), new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true)]
  });
  return { name, key: keys.privateKey, pem };
}

const VERIFIER = `
import Foundation
import Security
var a = Array(CommandLine.arguments.dropFirst())
func cert(_ p: String) -> SecCertificate { SecCertificateCreateWithData(nil, NSData(contentsOfFile: p)!)! }
while a.count >= 4 {
  let (label, host, leaf, ca) = (a[0], a[1], a[2], a[3]); a.removeFirst(4)
  var trust: SecTrust?
  SecTrustCreateWithCertificates([cert(leaf), cert(ca)] as CFArray, SecPolicyCreateSSL(true, host as CFString), &trust)
  var error: CFError?
  let ok = SecTrustEvaluateWithError(trust!, &error)
  print("\\(ok ? "TRUSTED" : "refused")\\t\\(label)\\t\\(host)\\t\\(error.map { CFErrorCopyDescription($0) as String } ?? "")")
}
`;

async function main() {
  const { values: o } = parseArgs({ options: { device: { type: 'string' }, address: { type: 'string' }, port: { type: 'string' }, out: { type: 'string' } } });
  if (!o.device || !o.address) throw new Error('Usage: node tools/phone-ios/forged-check.cjs --device <name> --address <ip> [--port 47831] [--out <folder>]');
  const port = Number(o.port ?? 47831);
  const out = o.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'phone-ios-forged-'));
  fs.mkdirSync(out, { recursive: true });
  const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8' });
  const save = (name, pem) => {
    const file = path.join(out, `${name}.der`);
    fs.writeFileSync(file, new X509Certificate(pem).raw);
    return file;
  };

  const chain = await makeChain(o.address, NOW);
  const ours = {
    name: new x509.X509Certificate(chain.intermediate).subject, pem: chain.intermediate,
    key: await webcrypto.subtle.importKey('pkcs8', createPrivateKey(chain.intermediateKey).export({ type: 'pkcs8', format: 'der' }), ALGORITHM, false, ['sign'])
  };
  const control = await unconstrained();
  for (const [name, der] of [['root', Buffer.from(chain.root)], ['control-root', new X509Certificate(control.pem).raw]]) {
    fs.writeFileSync(path.join(out, `${name}.der`), der);
    simctl('keychain', o.device, 'add-root-cert', path.join(out, `${name}.der`));
  }

  const dns = (value) => [{ type: 'dns', value }];
  const ip = (value) => [{ type: 'ip', value }];
  // A DNS name this Mac and its simulators can resolve, announced over mDNS for the length of the run.
  const local = 'office-species-bank.local';
  const cases = [
    { label: 'ours', trusted: true, host: o.address, leaf: { cert: chain.server + chain.intermediate, key: chain.serverKey, leaf: chain.server, issuer: chain.intermediate } },
    { label: 'control-dns', trusted: true, host: local, leaf: await forge(control, dns(local)) },
    { label: 'forged-dns', trusted: false, host: local, leaf: await forge(ours, dns(local)) },
    { label: 'forged-address', trusted: false, host: '127.0.0.1', leaf: await forge(ours, ip('127.0.0.1')) }
  ];
  const elsewhere = [
    { label: 'control-bank.example', trusted: true, host: 'bank.example', leaf: await forge(control, dns('bank.example')) },
    { label: 'forged-bank.example', trusted: false, host: 'bank.example', leaf: await forge(ours, dns('bank.example')) },
    { label: 'forged-beside-address', trusted: false, host: 'bank.example', leaf: await forge(ours, [...ip(o.address), ...dns('bank.example')]) },
    { label: 'forged-wildcard', trusted: false, host: 'bank.com', leaf: await forge(ours, dns('*.bank.com')) },
    { label: 'forged-other-ip', trusted: false, host: '192.0.2.1', leaf: await forge(ours, ip('192.0.2.1')) }
  ];

  let failed = 0;
  const source = path.join(out, 'verify.swift'), binary = path.join(out, 'verify');
  fs.writeFileSync(source, VERIFIER);
  execFileSync('xcrun', ['-sdk', 'iphonesimulator', 'swiftc', '-target', 'arm64-apple-ios17.0-simulator', source, '-o', binary], { stdio: 'inherit' });
  const all = [...cases, ...elsewhere];
  const said = simctl('spawn', o.device, binary, ...all.flatMap((c) => [c.label, c.host, save(`${c.label}-leaf`, c.leaf.leaf), save(`${c.label}-ca`, c.leaf.issuer)]));
  console.log('The system verifier:\n' + said);
  for (const c of all) {
    const line = said.split('\n').find((l) => l.split('\t')[1] === c.label);
    if (line?.startsWith('TRUSTED') !== c.trusted) { failed++; console.log(`UNEXPECTED: ${c.label}`); }
  }

  console.log('Safari:');
  const announce = spawn('dns-sd', ['-P', 'office-species-forged-check', '_https._tcp', 'local', String(port), local, o.address], { stdio: 'ignore' });
  try {
    for (const c of cases) {
      const events = [];
      const server = https.createServer({ cert: c.leaf.cert, key: c.leaf.key }, (req, res) => {
        events.push(`request ${req.url}`);
        res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<meta name="viewport" content="width=device-width"><h1>ACCEPTED ${c.label}</h1>`);
      });
      server.on('tlsClientError', (error) => events.push(`refused: ${String(error.message).trim().split(':').slice(-3).join(':')}`));
      server.on('connection', () => events.push('connection'));
      await new Promise((resolve, reject) => server.once('error', reject).listen(port, c.host === '127.0.0.1' ? '127.0.0.1' : o.address, resolve));
      simctl('openurl', o.device, `https://${c.host}:${port}/${c.label}`);
      // Until Safari has either fetched the page or broken off. Its first start is slow.
      for (let waited = 0; waited < 90_000 && !events.some((e) => /^(request|refused: .*alert)/.test(e)); waited += 500) await wait(500);
      await wait(3_000);
      simctl('io', o.device, 'screenshot', path.join(out, `safari-${c.label}.png`));
      server.close();
      server.closeAllConnections();
      const loaded = events.includes(`request /${c.label}`);
      // A refusal only means something if Safari got as far as connecting.
      const ok = events.includes('connection') && loaded === c.trusted;
      if (!ok) failed++;
      console.log(`${ok ? 'ok        ' : 'UNEXPECTED'}\t${c.label}\t${c.host}\t${loaded ? 'page loaded' : 'no page'}\t${[...new Set(events)].join('; ')}`);
    }
  } finally {
    announce.kill();
  }
  console.log(`\n${failed ? `${failed} UNEXPECTED` : 'All as expected'}. Screenshots and certificates: ${out}`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
