'use strict';
// The guide the app sends people to: it has to be there, under the heading the app's link names, and the links
// between the pages about phones have to lead somewhere.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
/** A heading as GitHub names it in an address. */
const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-');
const headings = (file) => read(file).replace(/^```[\s\S]*?^```/gm, '').split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, '')));

test('the app\'s NetBird link leads to a heading of the guide if still present', () => {
  const match = /blob\/main\/([^#']+)#([\w-]+)'/.exec(read('src/renderer/src/components/settings/PhoneSection.tsx'));
  if (!match) return;
  const [, file, anchor] = match;
  assert.ok(headings(file).includes(anchor), `${file} has no heading for #${anchor}`);
});

test('the links in the pages about phones lead somewhere', () => {
  for (const file of ['docs/phone.md', 'docs/phone-iphone.md', 'docs/phone-android.md', 'docs/releasing.md', 'docs/roadmap.md', 'README.md', 'docs/designs/phone.md', 'docs/designs/office-species.md', 'docs/implementation-plans/phone/real-phones.md']) {
    const text = read(file);
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)|(?:src)="([^"]+)"/g)].map((m) => m[1] ?? m[2]);
    for (const target of targets.filter((t) => !/^[a-z]+:/i.test(t))) {
      const [to, anchor] = target.split('#');
      const found = to ? path.join(path.dirname(file), to) : file;
      assert.ok(fs.existsSync(path.join(ROOT, found)), `${file}: ${target} is not there`);
      if (anchor && found.endsWith('.md')) assert.ok(headings(found).includes(anchor), `${file}: ${target} has no such heading`);
    }
  }
  assert.match(read('docs/phone.md'), /\(phone-iphone\.md\)/);
  assert.match(read('docs/phone.md'), /\(phone-android\.md\)/);
});
