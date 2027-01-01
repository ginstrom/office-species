'use strict';
// The app's texts are cut from src/locales exactly as the phone web app's are (tools/phone-texts.cjs).
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { write } = require('../tools/phone-texts.cjs');

const ROOT = path.join(__dirname, '..');
const json = (...p) => JSON.parse(fs.readFileSync(path.join(...p), 'utf8'));

/** The object vite.phone.config.ts keeps of an app.json, run from its own source. */
function webSelection() {
  const source = fs.readFileSync(path.join(ROOT, 'vite.phone.config.ts'), 'utf8');
  const kept = /return JSON\.stringify\((\{\n[\s\S]*?\n {6}\})\);/.exec(source);
  assert.ok(kept, 'vite.phone.config.ts no longer has the selection where this test looks');
  return new Function('all', `return ${kept[1]};`);
}

test('every language is written with the same selection as the phone web app', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-texts-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  write(out);
  const select = webSelection();
  const codes = fs.readdirSync(path.join(ROOT, 'src/locales'));
  assert.ok(codes.includes('ja') && codes.includes('en'));
  const index = fs.readFileSync(path.join(out, 'index.ts'), 'utf8');
  for (const code of codes) {
    const source = path.join(ROOT, 'src/locales', code);
    assert.deepStrictEqual(json(out, code, 'app.json'), JSON.parse(JSON.stringify(select(json(source, 'app.json')))), code);
    assert.deepStrictEqual(json(out, code, 'locale.json'), json(source, 'locale.json'), code);
    const flavor = path.join(source, 'flavor.json');
    assert.deepStrictEqual(json(out, code, 'flavor.json'), fs.existsSync(flavor) ? json(flavor) : {}, code);
    assert.ok(index.includes(`'./${code}/app.json'`), code);
  }
});

test('a second run leaves unchanged files alone, so Metro sees no change', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-texts-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  write(out);
  const file = path.join(out, 'en/app.json');
  fs.utimesSync(file, new Date(0), new Date(0));
  write(out);
  assert.strictEqual(fs.statSync(file).mtimeMs, 0);
});
