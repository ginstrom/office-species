#!/usr/bin/env node
'use strict';
/**
 * The S2 test page, for an Android phone:
 *
 *   node tools/phone-android/s2/serve.cjs --address <this Mac's address>
 *     [--bind <ip>] [--port 47832] [--state <folder>]
 *
 * The certificates are kept in --state (default ~/.office-species-s2), so the
 * phone trusts them once. Delete the folder afterwards.
 */

const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const QRCode = require('qrcode');
const { createS2 } = require('./server.cjs');

async function main() {
  const { values: o } = parseArgs({
    options: Object.fromEntries(['address', 'bind', 'port', 'state'].map((name) => [name, { type: 'string' }]))
  });
  if (!o.address) {
    console.error('Usage: node tools/phone-android/s2/serve.cjs --address <ip> [--bind <ip>] [--port 47832] [--state <folder>]');
    process.exit(2);
  }
  const stateDir = path.resolve(o.state ?? path.join(os.homedir(), '.office-species-s2'));
  const s2 = await createS2({ address: o.address, bind: o.bind, port: o.port ? Number(o.port) : 47832, stateDir });
  const png = path.join(stateDir, 'qr.png');
  await QRCode.toFile(png, s2.qrText, { width: 600 });

  console.log(await QRCode.toString(s2.qrText, { type: 'terminal', small: true }));
  console.log(`アドレス / Address:              ${s2.url}`);
  console.log(`QR (画像 / image):               ${png}`);
  console.log(`証明書 / Certificate file:       ${s2.certFile}`);
  console.log(`  SHA-256 ${s2.fingerprint}`);
  console.log(`結果 / Results are also kept in: ${s2.resultsFile}`);
  console.log('\nCtrl+C で終了 / Ctrl+C to stop. ここにスマホの結果が出ます / The phone\'s results appear below.\n');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
