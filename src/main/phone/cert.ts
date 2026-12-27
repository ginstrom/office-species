/**
 * The certificates a phone is asked to trust (design 5.3).
 *
 * The root goes on the phone. Its key signs the intermediate and is then dropped,
 * so nothing can make another. The intermediate's key signs the server
 * certificate. The root and the intermediate both permit one IP address, no real
 * DNS name and server use only, so a stolen key can't pose as anybody else.
 */

// tsyringe, under @peculiar/x509, needs this loaded first.
import 'reflect-metadata';
import * as x509 from '@peculiar/x509';
import { GeneralName, GeneralSubtree, GeneralSubtrees, NameConstraints } from '@peculiar/asn1-x509';
import { AsnConvert } from '@peculiar/asn1-schema';
import { createPrivateKey, createPublicKey, randomBytes, webcrypto, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';

export interface MadeChain { root: Uint8Array /* DER */; intermediate: string /* PEM */; intermediateKey: string; server: string; serverKey: string }

const DAY = 86_400_000;
const CA_DAYS = 5 * 365 + 1;
const SERVER_DAYS = 90;
/** A phone's clock can be a little behind. */
const BACKDATE = 3_600_000;
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGNING = { name: 'ECDSA', hash: 'SHA-256' } as const;
const NAME_CONSTRAINTS = '2.5.29.30';

type Key = webcrypto.CryptoKey;
type KeyPair = webcrypto.CryptoKeyPair;

// The DOM's and Node's WebCrypto types differ only on paper.
const provider = webcrypto as unknown as Crypto;
/** Certificates hold whole seconds. Rounding up keeps a new one at its full number of days. */
const daysAfter = (now: number, days: number): number => Math.ceil(now / 1000) * 1000 + days * DAY;
const newKeys = (extractable: boolean): Promise<KeyPair> =>
  webcrypto.subtle.generateKey(ALGORITHM, extractable, ['sign', 'verify']) as Promise<KeyPair>;
const keyPem = async (key: Key): Promise<string> =>
  createPrivateKey({ key: Buffer.from(await webcrypto.subtle.exportKey('pkcs8', key)), format: 'der', type: 'pkcs8' })
    .export({ type: 'pkcs8', format: 'pem' }) as string;

async function sign(o: {
  subject: string; issuer: string; publicKey: Key; signingKey: Key;
  from: number; until: number; extensions: x509.Extension[];
}): Promise<x509.X509Certificate> {
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, and always 16 bytes
  return x509.X509CertificateGenerator.create({
    serialNumber: serial.toString('hex'),
    subject: o.subject,
    issuer: o.issuer,
    notBefore: new Date(o.from),
    notAfter: new Date(o.until),
    signingAlgorithm: SIGNING,
    publicKey: o.publicKey as unknown as CryptoKey,
    signingKey: o.signingKey as unknown as CryptoKey,
    extensions: o.extensions
  }, provider);
}

/**
 * The names an authority for `address` allows: that address, and no DNS name anybody has.
 *
 * Leaving names out of the permitted list doesn't limit them, and verifiers
 * disagree about an excluded empty name. OpenSSL reads it as every DNS name, but
 * Apple's, which an iPhone uses, ignores it. So one DNS name is permitted too,
 * under `.invalid`, which can never exist: every other name is then outside the
 * list. The empty exclusion stays for the verifiers that honor it.
 */
function nameConstraints(address: string): ArrayBuffer {
  const only = `${address}/${isIP(address) === 4 ? 32 : 128}`;
  const subtree = (name: ConstructorParameters<typeof GeneralName>[0]) => new GeneralSubtree({ base: new GeneralName(name) });
  return AsnConvert.serialize(new NameConstraints({
    permittedSubtrees: new GeneralSubtrees([subtree({ iPAddress: only }), subtree({ dNSName: 'office-species.invalid' })]),
    excludedSubtrees: new GeneralSubtrees([subtree({ dNSName: '' })])
  }));
}

/** What makes a certificate one of our two authorities: it can sign, but only for `address`. */
function authority(address: string, pathLength: number): x509.Extension[] {
  return [
    new x509.BasicConstraintsExtension(true, pathLength, true),
    new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
    new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
    new x509.Extension(NAME_CONSTRAINTS, true, nameConstraints(address))
  ];
}

const identifiers = async (subject: Key, issuer: Key): Promise<x509.Extension[]> => [
  await x509.SubjectKeyIdentifierExtension.create(subject as unknown as CryptoKey, false, provider),
  await x509.AuthorityKeyIdentifierExtension.create(issuer as unknown as CryptoKey, false, provider)
];

function checkAddress(address: string): void {
  if (!isIP(address) || address.includes('%')) throw new Error(`Not an IP address a certificate can name: ${JSON.stringify(address)}`);
}

export async function makeChain(address: string, now: number): Promise<MadeChain> {
  checkAddress(address);
  const rootName = `CN=Office Species ${address}`;
  const intermediateName = `CN=Office Species ${address} (server issuer)`;
  const from = now - BACKDATE, until = daysAfter(now, CA_DAYS);
  // Not extractable, and gone when this returns: the root signs these two and nothing else.
  const root = await newKeys(false);
  const own = await newKeys(true);
  const rootCert = await sign({
    subject: rootName, issuer: rootName, publicKey: root.publicKey, signingKey: root.privateKey, from, until,
    extensions: [...authority(address, 1), ...await identifiers(root.publicKey, root.publicKey)]
  });
  const intermediateCert = await sign({
    subject: intermediateName, issuer: rootName, publicKey: own.publicKey, signingKey: root.privateKey, from, until,
    extensions: [...authority(address, 0), ...await identifiers(own.publicKey, root.publicKey)]
  });
  const intermediate = `${intermediateCert.toString('pem')}\n`;
  const intermediateKey = await keyPem(own.privateKey);
  return {
    root: new Uint8Array(rootCert.rawData),
    intermediate,
    intermediateKey,
    ...await renewServer({ intermediate, intermediateKey }, address, now)
  };
}

export async function renewServer(c: Pick<MadeChain, 'intermediate' | 'intermediateKey'>, address: string, now: number): Promise<{ server: string; serverKey: string }> {
  checkAddress(address);
  const issuer = new x509.X509Certificate(c.intermediate);
  // Phones would refuse it, and the failure would only show up on them. A new address needs a new chain.
  const permitted = issuer.getExtension(NAME_CONSTRAINTS);
  if (!permitted || !Buffer.from(permitted.value).equals(Buffer.from(nameConstraints(address)))) {
    throw new Error(`The intermediate certificate is for another address than ${address}`);
  }
  const signingKey = await webcrypto.subtle.importKey(
    'pkcs8', createPrivateKey(c.intermediateKey).export({ type: 'pkcs8', format: 'der' }), ALGORITHM, false, ['sign']);
  const issuerKey = await issuer.publicKey.export(ALGORITHM, ['verify'], provider);
  const keys = await newKeys(true);
  const cert = await sign({
    // Spaces keep the name from being read as a host name; the address counts only as an IP, below.
    subject: `CN=Office Species server ${address}`,
    issuer: issuer.subject,
    publicKey: keys.publicKey,
    signingKey,
    from: now - BACKDATE,
    until: Math.min(daysAfter(now, SERVER_DAYS), issuer.notAfter.getTime()),
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([{ type: 'ip', value: address }]),
      ...await identifiers(keys.publicKey, issuerKey as unknown as Key)
    ]
  });
  return { server: `${cert.toString('pem')}\n`, serverKey: await keyPem(keys.privateKey) };
}

/**
 * The server certificate and whichever in the file signed it, and signed that one.
 * Others in the file, such as a leftover, decide nothing.
 */
function usedChain([server, ...others]: X509Certificate[]): X509Certificate[] {
  const chain = [server];
  for (let last = server; !last.checkIssued(last);) {
    // Where two signed it, as with a cross-signed authority, the one that lasts longer.
    const [issuer] = others.filter((c) => !chain.includes(c) && last.checkIssued(c) && last.verify(c.publicKey))
      .sort((a, b) => Date.parse(b.validTo) - Date.parse(a.validTo));
    if (!issuer) break;
    chain.push(last = issuer);
  }
  return chain;
}

/** A certificate you made yourself, for the name your phones use. Read only: nothing is copied. */
export function readOwnCertificate(o: { name: string; chainFile: string; keyFile: string }, now: number): { chain: string; key: string; until: number } | { error: 'unreadable' | 'mismatch' | 'name' | 'expired' } {
  let chain: string, key: string, certs: X509Certificate[], matches: boolean;
  try {
    chain = readFileSync(o.chainFile, 'utf8');
    key = readFileSync(o.keyFile, 'utf8');
    certs = (chain.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? []).map((pem) => new X509Certificate(pem));
    if (!certs.length) return { error: 'unreadable' };
    // An encrypted key fails here: there's nobody to ask for its password when the app starts.
    matches = certs[0].publicKey.equals(createPublicKey(createPrivateKey(key)));
  } catch {
    return { error: 'unreadable' };
  }
  if (!matches) return { error: 'mismatch' };
  const [server] = certs;
  // Only the alternative names count, as they do for a phone.
  if (!(isIP(o.name) ? server.checkIP(o.name) : server.checkHost(o.name, { subject: 'never' }))) return { error: 'name' };
  const used = usedChain(certs);
  const until = Math.min(...used.map((c) => Date.parse(c.validTo)));
  if (until <= now || used.some((c) => Date.parse(c.validFrom) > now)) return { error: 'expired' };
  return { chain, key, until };
}

/** SHA-256, as "AB:CD:…", the way phones show it. */
export function fingerprint(der: Uint8Array): string {
  return new X509Certificate(Buffer.from(der)).fingerprint256;
}

/** Whole days until the certificate expires. Below zero once it has. */
export function daysLeft(pem: string, now: number): number {
  return Math.floor((Date.parse(new X509Certificate(pem).validTo) - now) / DAY);
}
