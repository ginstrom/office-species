#!/usr/bin/env node
'use strict';
/**
 * The S1 test page, for a real iPhone:
 *
 *   node tools/phone-ios/s1/serve.cjs --address <this Mac's address>
 *     [--port 47831] [--state <folder>] [--cert <chain.pem> --key <key.pem> [--name <host>]]
 *
 * The certificates are kept in --state (default ~/.office-species-s1), so the
 * phone trusts them once. Delete the folder afterwards.
 */

const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const QRCode = require('qrcode');
const { createS1 } = require('./server.cjs');

async function main() {
  const { values: o } = parseArgs({
    options: Object.fromEntries(['address', 'port', 'state', 'cert', 'key', 'name'].map((name) => [name, { type: 'string' }]))
  });
  if (!o.address || !o.cert !== !o.key) {
    console.error('Usage: node tools/phone-ios/s1/serve.cjs --address <ip> [--port 47831] [--state <folder>] [--cert <chain> --key <key> [--name <host>]]');
    process.exit(2);
  }
  const stateDir = path.resolve(o.state ?? path.join(os.homedir(), '.office-species-s1'));
  const s1 = await createS1({
    address: o.address, port: o.port ? Number(o.port) : 47831, stateDir,
    own: o.cert ? { certFile: o.cert, keyFile: o.key, name: o.name } : undefined
  });
  const png = path.join(stateDir, 'qr.png');
  await QRCode.toFile(png, s1.qrText, { width: 600 });

  console.log(await QRCode.toString(s1.qrText, { type: 'terminal', small: true }));
  console.log(`アドレス / Address:  ${s1.url}`);
  console.log(`QR (画像 / image):   ${png}`);
  if (s1.profileFile) {
    console.log(`証明書 / Certificate file (AirDrop): ${s1.profileFile}`);
    console.log(`  SHA-256 ${s1.fingerprint}`);
  }
  console.log('\nCtrl+C で終了 / Ctrl+C to stop. ここに iPhone の結果が出ます / The phone\'s results appear below.\n');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
