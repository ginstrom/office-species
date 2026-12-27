#!/usr/bin/env node
'use strict';
/**
 * Read and press our emulator's screen by the words on it.
 *
 *   node tools/phone-android/ui.cjs list
 *   node tools/phone-android/ui.cjs tap "Install anyway" ["next words" …]
 *   node tools/phone-android/ui.cjs shot <file.png>
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const adb = (...args) => execFileSync('adb', ['-s', 'emulator-5590', ...args], { maxBuffer: 64 * 1024 * 1024 });
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** What's on the screen: each thing with words, and its middle. */
function screen() {
  adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml');
  const xml = adb('exec-out', 'cat', '/sdcard/ui.xml').toString('utf8');
  return [...xml.matchAll(/<node [^>]*>/g)].flatMap(([node]) => {
    const get = (name) => (node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? '').replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&#10;/g, ' ');
    const words = get('text') || get('content-desc');
    const at = get('bounds').match(/\d+/g)?.map(Number);
    return words && at ? [{ words, x: Math.round((at[0] + at[2]) / 2), y: Math.round((at[1] + at[3]) / 2) }] : [];
  });
}

/** Press the first thing whose words are `words`, or else contain them, waiting up to 20 seconds for it. */
function tap(words) {
  for (let tries = 0; tries < 10; tries++) {
    const on = screen();
    const want = words.toLowerCase();
    const found = on.find((n) => n.words.toLowerCase() === want) ?? on.find((n) => n.words.toLowerCase().includes(want));
    if (found) {
      adb('shell', 'input', 'tap', String(found.x), String(found.y));
      wait(1500);
      return;
    }
    wait(1000);
  }
  throw new Error(`Not on the screen: ${words}\n${screen().map((n) => n.words).join(' | ')}`);
}

const [command, ...args] = process.argv.slice(2);
if (command === 'list') console.log(screen().map((n) => `${n.x},${n.y} ${n.words}`).join('\n'));
else if (command === 'tap' && args.length) args.forEach(tap);
else if (command === 'shot' && args[0]) fs.writeFileSync(args[0], adb('exec-out', 'screencap', '-p'));
else {
  console.error('Usage: node tools/phone-android/ui.cjs list | tap <words>… | shot <file>');
  process.exit(2);
}
