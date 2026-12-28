'use strict';
// The certificates a phone is asked to trust, checked with Node's own TLS on loopback.

const { spawnSync } = require('node:child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPrivateKey, createPublicKey, webcrypto, X509Certificate: NodeCertificate } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
require('reflect-metadata');
const x509 = require('@peculiar/x509');
const loadTs = require('./load-ts.cjs');

const { makeChain, renewServer, readOwnCertificate, fingerprint, daysLeft } = loadTs('src/main/phone/cert.ts');

const DAY = 86_400_000;
const NOW = Date.now();
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGNING = { name: 'ECDSA', hash: 'SHA-256' };

const asPem = (der) => new x509.X509Certificate(der).toString('pem');
const newKeys = () => webcrypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify']);
const keyPem = async (key) => x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', key), 'PRIVATE KEY');

/** A certificate signed by the chain's intermediate, or by `issuer`, made the way an attacker with its key would. */
async function forge(chain, { names = [], ca = false, issuer, subject = 'CN=Forged' } = {}) {
  const parent = issuer ?? {
    name: new x509.X509Certificate(chain.intermediate).subject,
    key: await webcrypto.subtle.importKey('pkcs8', createPrivateKey(chain.intermediateKey).export({ type: 'pkcs8', format: 'der' }), ALGORITHM, false, ['sign'])
  };
  const keys = await newKeys();
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: '01', subject, issuer: parent.name,
    notBefore: new Date(NOW - DAY), notAfter: new Date(NOW + 30 * DAY),
    signingAlgorithm: SIGNING, publicKey: keys.publicKey, signingKey: parent.key,
    extensions: [
      new x509.BasicConstraintsExtension(ca, undefined, true),
      // Apple wants this of a server certificate, and an attacker would put it in.
      ...(ca ? [] : [new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth])]),
      ...(names.length ? [new x509.SubjectAlternativeNameExtension(names)] : [])
    ]
  });
  return { pem: `${cert.toString('pem')}\n`, key: await keyPem(keys.privateKey), name: cert.subject, signingKey: keys.privateKey };
}

/** Connect over TLS 1.3 to a server with this chain, trusting only the root. Resolves to the error, or null. */
async function connect({ cert, key, root, address = '127.0.0.1', check }) {
  const server = tls.createServer({ cert, key, minVersion: 'TLSv1.3' }, (socket) => socket.on('error', () => {}).end());
  server.on('tlsClientError', () => {});
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, address, resolve));
  try {
    return await new Promise((resolve) => {
      const socket = tls.connect({
        host: address, port: server.address().port, ca: [asPem(root)], minVersion: 'TLSv1.3',
        ...(check ? { checkServerIdentity: check } : {})
      }, () => { socket.destroy(); resolve(null); });
      socket.on('error', resolve);
    });
  } finally {
    server.close();
  }
}

const served = (chain, server = chain) => ({ cert: server.server + chain.intermediate, key: server.serverKey, root: chain.root });
const anyName = () => undefined;

for (const address of ['127.0.0.1', '::1']) {
  test(`a client with only the root accepts the server at ${address}, over TLS 1.3`, async () => {
    const chain = await makeChain(address, NOW);
    assert.equal(await connect({ ...served(chain), address }), null);
    assert.ok(new NodeCertificate(chain.server).checkIP(address), 'the address is named as an IP');
    assert.equal(new NodeCertificate(chain.server).checkHost(address, { subject: 'never' }), undefined, 'and not as a DNS name');
  });

  test(`at ${address}, the intermediate can't speak for another address, a DNS name or a second CA`, async () => {
    const chain = await makeChain(address, NOW);
    const other = address === '::1' ? '::2' : '127.0.0.2';
    const attempts = {
      'another address': [{ type: 'ip', value: other }],
      'a DNS name': [{ type: 'dns', value: 'bank.example' }],
      'a DNS name beside the right address': [{ type: 'ip', value: address }, { type: 'dns', value: 'bank.example' }],
      'a wildcard': [{ type: 'dns', value: '*.com' }]
    };
    for (const [what, names] of Object.entries(attempts)) {
      const forged = await forge(chain, { names });
      const error = await connect({ cert: forged.pem + chain.intermediate, key: forged.key, root: chain.root, address, check: anyName });
      assert.match(String(error?.message), /subtree violation/, what);
    }
    // The same forger with the permitted address gets through, so the refusals above are the constraint's.
    const allowed = await forge(chain, { names: [{ type: 'ip', value: address }] });
    assert.equal(await connect({ cert: allowed.pem + chain.intermediate, key: allowed.key, root: chain.root, address }), null);

    const second = await forge(chain, { ca: true, subject: 'CN=Second CA' });
    const leaf = await forge(chain, { names: [{ type: 'ip', value: address }], issuer: { name: second.name, key: second.signingKey } });
    const error = await connect({ cert: leaf.pem + second.pem + chain.intermediate, key: leaf.key, root: chain.root, address });
    assert.match(String(error?.message), /path length/, 'a second CA under it');
  });
}

test('the root and the intermediate are limited to one address and to server use', async () => {
  for (const [address, permitted] of [['192.168.1.5', '192.168.1.5/32'], ['fd00::5', 'fd00::5/128']]) {
    const chain = await makeChain(address, NOW);
    const root = new x509.X509Certificate(chain.root);
    const intermediate = new x509.X509Certificate(chain.intermediate);
    for (const ca of [root, intermediate]) {
      const constraint = ca.getExtension('2.5.29.30');
      assert.equal(constraint.critical, true);
      const value = require('@peculiar/asn1-schema').AsnConvert.parse(constraint.value, require('@peculiar/asn1-x509').NameConstraints);
      assert.deepEqual([...value.permittedSubtrees].map((s) => s.base.iPAddress ?? s.base.dNSName), [permitted, 'office-species.invalid']);
      assert.deepEqual([...value.excludedSubtrees].map((s) => s.base.dNSName), ['']);
      assert.deepEqual([...ca.getExtension(x509.ExtendedKeyUsageExtension).usages].map(String), ['1.3.6.1.5.5.7.3.1']);
      assert.ok(ca.subject.includes(address), ca.subject);
    }
    assert.equal(intermediate.getExtension(x509.BasicConstraintsExtension).pathLength, 0);
    assert.equal(root.getExtension(x509.BasicConstraintsExtension).ca, true);
  }
});

// Apple's verifier, which an iPhone uses, ignores an excluded empty DNS name, so Node's TLS can't stand in for it.
// `-r` trusts the root for this one call, and no keychain is changed.
test('Apple\'s verifier holds the intermediate to the one address', { skip: process.platform !== 'darwin' && 'needs macOS' }, async (t) => {
  for (const address of ['127.0.0.1', '::1']) {
    const chain = await makeChain(address, NOW);
    const at = folder(t, { 'root.pem': asPem(chain.root), 'intermediate.pem': chain.intermediate });
    const accepts = (leaf, host) => {
      fs.writeFileSync(at('leaf.pem'), leaf);
      const { status, error } = spawnSync('/usr/bin/security',
        ['verify-cert', '-L', '-c', at('leaf.pem'), '-c', at('intermediate.pem'), '-r', at('root.pem'), '-p', 'ssl', '-s', host]);
      if (error) throw error;
      return status === 0;
    };
    assert.equal(accepts(chain.server, address), true, `the real server at ${address}`);
    // A forgery for the permitted address gets through, so the refusals below are the constraint's.
    assert.equal(accepts((await forge(chain, { names: [{ type: 'ip', value: address }] })).pem, address), true, `a forgery for ${address}`);
    const other = address === '::1' ? '::2' : '127.0.0.2';
    const forged = [
      [other, [{ type: 'ip', value: other }]],
      ['bank.example', [{ type: 'dns', value: 'bank.example' }]],
      ['bank.example', [{ type: 'ip', value: address }, { type: 'dns', value: 'bank.example' }]],
      ['www.bank.example', [{ type: 'dns', value: '*.bank.example' }]],
      ['localhost', [{ type: 'dns', value: 'localhost' }]]
    ];
    for (const [host, names] of forged) {
      assert.equal(accepts((await forge(chain, { names })).pem, host), false, `${JSON.stringify(names)} at ${address}`);
    }
  }
});

test('the root\'s key is not in what comes back', async () => {
  const chain = await makeChain('127.0.0.1', NOW);
  assert.deepEqual(Object.keys(chain).sort(), ['intermediate', 'intermediateKey', 'root', 'server', 'serverKey']);
  const rootKey = new NodeCertificate(Buffer.from(chain.root)).publicKey;
  for (const pem of [chain.intermediateKey, chain.serverKey]) assert.equal(createPublicKey(pem).equals(rootKey), false);
  assert.equal(createPublicKey(chain.serverKey).asymmetricKeyDetails.namedCurve, 'prime256v1');
});

test('the root and intermediate last five years and the server 90 days', async () => {
  const chain = await makeChain('127.0.0.1', NOW);
  assert.equal(daysLeft(chain.server, NOW), 90);
  for (const pem of [asPem(chain.root), chain.intermediate]) assert.ok([1825, 1826].includes(daysLeft(pem, NOW)), String(daysLeft(pem, NOW)));
});

test('daysLeft counts whole days, and goes below zero once expired', async () => {
  const { server } = await makeChain('127.0.0.1', NOW);
  const end = Date.parse(new NodeCertificate(server).validTo);
  assert.equal(daysLeft(server, end - 30 * DAY), 30);
  assert.equal(daysLeft(server, end - 30 * DAY + 1), 29);
  assert.equal(daysLeft(server, end), 0);
  assert.equal(daysLeft(server, end + 1), -1);
});

test('renewing the server certificate keeps the root, and an old client still connects', async () => {
  const chain = await makeChain('127.0.0.1', NOW - 60 * DAY);
  const renewed = await renewServer(chain, '127.0.0.1', NOW);
  assert.notEqual(renewed.server, chain.server);
  assert.notEqual(renewed.serverKey, chain.serverKey);
  assert.equal(daysLeft(renewed.server, NOW), 90);
  assert.equal(await connect(served(chain, renewed)), null);
});

test('a server certificate never outlasts its intermediate', async () => {
  const chain = await makeChain('127.0.0.1', NOW - 1800 * DAY);
  const renewed = await renewServer(chain, '127.0.0.1', NOW);
  assert.equal(new NodeCertificate(renewed.server).validTo, new NodeCertificate(chain.intermediate).validTo);
});

test('a server certificate is made only for the address the chain permits', async () => {
  for (const [address, same, other] of [['192.168.1.5', '192.168.1.5', '192.168.1.6'], ['fd00::5', 'FD00:0:0::5', 'fd00::6']]) {
    const chain = await makeChain(address, NOW);
    await assert.rejects(renewServer(chain, other, NOW), /another address/);
    assert.ok((await renewServer(chain, same, NOW)).server);
  }
});

test('only an IP address gets a chain', async () => {
  for (const address of ['office.example', '192.168.1.5/24', 'fe80::1%en0', '']) await assert.rejects(makeChain(address, NOW), /IP address/, address);
});

test('the fingerprint is SHA-256 in pairs', async () => {
  const { root } = await makeChain('127.0.0.1', NOW);
  assert.equal(fingerprint(root), new NodeCertificate(Buffer.from(root)).fingerprint256);
  assert.match(fingerprint(root), /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});

function folder(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-cert-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return (name) => path.join(dir, name);
}

test('your own certificate is read when it matches, covers the name and is current', async (t) => {
  const chain = await makeChain('127.0.0.1', NOW);
  const own = await forge(chain, { names: [{ type: 'dns', value: 'office.example' }] });
  const at = folder(t, { 'chain.pem': chain.server + chain.intermediate, 'key.pem': chain.serverKey, 'dns.pem': own.pem, 'dns.key': own.key });
  const byAddress = readOwnCertificate({ name: '127.0.0.1', chainFile: at('chain.pem'), keyFile: at('key.pem') }, NOW);
  assert.deepEqual(byAddress, { chain: chain.server + chain.intermediate, key: chain.serverKey, until: Date.parse(new NodeCertificate(chain.server).validTo) });
  assert.equal(readOwnCertificate({ name: 'office.example', chainFile: at('dns.pem'), keyFile: at('dns.key') }, NOW).key, own.key);
});

test('your own certificate says what is wrong with it', async (t) => {
  const chain = await makeChain('127.0.0.1', NOW);
  const other = await makeChain('127.0.0.1', NOW);
  const encrypted = createPrivateKey(chain.serverKey).export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'secret' });
  const at = folder(t, {
    'chain.pem': chain.server + chain.intermediate, 'key.pem': chain.serverKey, 'other.key': other.serverKey,
    'junk.pem': 'not a certificate', 'broken.pem': `${chain.server}-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n`, 'locked.key': encrypted
  });
  const read = (o = {}, now = NOW) => readOwnCertificate({ name: '127.0.0.1', chainFile: at('chain.pem'), keyFile: at('key.pem'), ...o }, now).error;
  assert.equal(read(), undefined);
  assert.equal(read({ chainFile: at('absent.pem') }), 'unreadable');
  assert.equal(read({ chainFile: at('junk.pem') }), 'unreadable');
  assert.equal(read({ chainFile: at('broken.pem') }), 'unreadable');
  assert.equal(read({ keyFile: at('absent.key') }), 'unreadable');
  assert.equal(read({ keyFile: at('junk.pem') }), 'unreadable');
  assert.equal(read({ keyFile: at('locked.key') }), 'unreadable');
  assert.equal(read({ keyFile: at('other.key') }), 'mismatch');
  assert.equal(read({ name: '127.0.0.2' }), 'name');
  assert.equal(read({ name: 'office.example' }), 'name');
  assert.equal(read({}, NOW + 91 * DAY), 'expired');
  assert.equal(read({}, NOW - 3 * DAY), 'expired', 'not valid yet');
});

test('a name has to be in the certificate\'s alternative names, not only its subject', async (t) => {
  const chain = await makeChain('127.0.0.1', NOW);
  const own = await forge(chain, { subject: 'CN=office.example' });
  const at = folder(t, { 'chain.pem': own.pem, 'key.pem': own.key });
  assert.equal(readOwnCertificate({ name: 'office.example', chainFile: at('chain.pem'), keyFile: at('key.pem') }, NOW).error, 'name');
});

test('only the server certificate and those that signed it decide the expiry', async (t) => {
  const chain = await makeChain('127.0.0.1', NOW);
  const stale = await makeChain('127.0.0.1', NOW - 3650 * DAY);
  const at = folder(t, { 'chain.pem': chain.server + stale.intermediate + chain.intermediate, 'key.pem': chain.serverKey });
  const read = readOwnCertificate({ name: '127.0.0.1', chainFile: at('chain.pem'), keyFile: at('key.pem') }, NOW);
  assert.equal(read.until, Date.parse(new NodeCertificate(chain.server).validTo));

  // A certificate that did sign it still counts.
  const old = await makeChain('127.0.0.1', NOW - 1800 * DAY);
  const server = await renewServer(old, '127.0.0.1', NOW - 10 * DAY);
  const signed = folder(t, { 'chain.pem': server.server + old.intermediate, 'key.pem': server.serverKey });
  const options = { name: '127.0.0.1', chainFile: signed('chain.pem'), keyFile: signed('key.pem') };
  assert.equal(readOwnCertificate(options, NOW).until, Date.parse(new NodeCertificate(old.intermediate).validTo));
  assert.equal(readOwnCertificate(options, NOW + 30 * DAY).error, 'expired');
});
