'use strict';
// The packages phone support adds are in the credits, with their licences in full.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const { PACKAGES } = loadTs('src/renderer/src/components/credits.ts');
const page = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/CreditsPage.tsx'), 'utf8');
const installed = (name) => require(path.join(ROOT, 'node_modules', name, 'package.json'));

test('each package is credited under its own licence, whose text the page shows', () => {
  assert.deepEqual(PACKAGES.map((p) => p.name).sort(),
    ['@peculiar/asn1-schema', '@peculiar/asn1-x509', '@peculiar/x509', 'jsqr', 'qrcode', 'reflect-metadata', 'web-push']);
  for (const { name, license, source } of PACKAGES) {
    assert.equal(license, installed(name).license, name);
    assert.match(source, /^https:\/\/github\.com\//, name);
    const imported = page.match(new RegExp(`from '\\.\\./\\.\\./\\.\\./\\.\\./node_modules/${name}/(LICENSE|license)\\?raw'`));
    assert.ok(imported, `${name}: its licence isn't imported`);
    const text = fs.readFileSync(path.join(ROOT, 'node_modules', name, imported[1]), 'utf8');
    // web-push's file only points at mozilla.org, so the MPL itself is kept here.
    if (license !== 'MPL-2.0') assert.ok(text.length > 500, name);
    else {
      assert.match(page, /from '\.\.\/\.\.\/\.\.\/\.\.\/LICENSE-MPL-2\.0\?raw'/);
      assert.match(fs.readFileSync(path.join(ROOT, 'LICENSE-MPL-2.0'), 'utf8'), /^Mozilla Public License Version 2\.0[\s\S]*3\.2\. Distribution of Executable Form/);
    }
  }
});

test('the MPL asks for the source: the link is to the version we ship', () => {
  const webPush = PACKAGES.find((p) => p.name === 'web-push');
  assert.equal(webPush.source, `https://github.com/web-push-libs/web-push/tree/v${installed('web-push').version}`);
});
