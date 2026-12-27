#!/usr/bin/env node
'use strict';
/**
 * Tap around a simulator of your own.
 *
 *   node tools/phone-ios/drive/drive.cjs start --device office-species-ios   # stays running
 *   node tools/phone-ios/drive/drive.cjs tree  com.apple.springboard
 *   node tools/phone-ios/drive/drive.cjs tap   com.apple.mobilesafari Share [index]
 *   node tools/phone-ios/drive/drive.cjs home | rotate left|right|portrait
 *     | activate|terminate|up|down|left <app> | at <app> <x> <y> | quit
 *   node tools/phone-ios/drive/drive.cjs up|down <app> <times>    # fast flings, for a very long page
 *   node tools/phone-ios/drive/drive.cjs pinch <app> <scale>      # more than 1 zooms in
 *
 * A Home Screen web app is com.apple.webapp. DRIVE_DIR names the folder the two ends share.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = process.env.DRIVE_DIR ?? path.join(os.tmpdir(), 'office-species-drive');
const [verb, ...args] = process.argv.slice(2);
const file = (name) => path.join(dir, name);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

fs.mkdirSync(dir, { recursive: true });
if (verb === 'start') {
  const device = args[args.indexOf('--device') + 1];
  if (!args.includes('--device') || !device) throw new Error('start needs --device <name of your own simulator>');
  for (const name of ['ready', 'in', 'out']) fs.rmSync(file(name), { force: true });
  const run = spawnSync('xcodebuild', ['test', '-project', path.join(__dirname, 'Drive.xcodeproj'), '-scheme', 'Drive',
    '-destination', `platform=iOS Simulator,name=${device}`, '-derivedDataPath', path.join(dir, 'build')],
  { stdio: 'inherit', env: { ...process.env, TEST_RUNNER_DRIVE_DIR: dir } });
  process.exit(run.status ?? 1);
}

fs.rmSync(file('out'), { force: true });
fs.writeFileSync(file('in.tmp'), [verb, ...args].join('\t'));
fs.renameSync(file('in.tmp'), file('in'));
if (verb === 'quit') process.exit(0);
const until = Date.now() + 90_000;
while (!fs.existsSync(file('out'))) {
  if (Date.now() > until) {
    console.error('No answer. Is `drive.cjs start` running?');
    process.exit(1);
  }
  sleep(200);
}
sleep(100);
console.log(fs.readFileSync(file('out'), 'utf8'));
