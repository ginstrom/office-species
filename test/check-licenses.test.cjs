'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkAssets, checkHistory } = require('../tools/check-licenses.cjs');

function repo(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'licenses-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  git('init', '-q', '-b', 'main');
  for (const [name, text] of Object.entries(files)) write(name, text);
  git('add', '-A'); git('commit', '-q', '-m', 'x');
  return { dir, git, write };
}
const register = (...files) => JSON.stringify({ entries: files.map((f) => ({ files: [f], what: 'x', author: 'x', license: 'MIT' })) });

test("this repo's assets all have an entry", () => {
  assert.deepEqual(checkAssets(path.join(__dirname, '..')).problems, []);
});

test('an asset without an entry fails, wherever it is', (t) => {
  const { dir, write } = repo(t, { 'assets/LICENSES.json': register('assets/a/*'), 'assets/a/ok.svg': 'x', 'src/code.ts': 'x' });
  assert.deepEqual(checkAssets(dir), { count: 1, problems: [] });
  write('assets/new.svg', 'x');
  write('src/hidden.png', 'x');
  assert.deepEqual(checkAssets(dir).problems.sort(), ['assets/new.svg: no entry', 'src/hidden.png: no entry']);
});

test('an entry that is doubled or left behind fails', (t) => {
  const { dir } = repo(t, { 'assets/LICENSES.json': register('assets/*', 'assets/a.svg', 'assets/gone.svg'), 'assets/a.svg': 'x' });
  assert.deepEqual(checkAssets(dir).problems.sort(), ['assets/a.svg: more than one entry', 'assets/gone.svg: matches no file']);
});

test('banned art is found on another branch, after it was deleted', (t) => {
  const { dir, git, write } = repo(t, { 'a.txt': 'a' });
  git('checkout', '-q', '-b', 'side');
  write('art.png', 'theirs'); git('add', '-A'); git('commit', '-q', '-m', 'add');
  const banned = new Map([[git('rev-parse', 'HEAD:art.png'), 'their art']]);
  git('rm', '-q', 'art.png'); git('commit', '-q', '-m', 'remove');
  git('checkout', '-q', 'main');
  assert.deepEqual(checkHistory(dir, banned).problems, ['art.png: their art']);
  assert.deepEqual(checkHistory(dir, new Map()).problems, []);
});

test('banned art is caught before it is committed', (t) => {
  const { dir, git, write } = repo(t, { 'a.txt': 'a' });
  write('art.png', 'theirs'); git('add', '-A');
  assert.deepEqual(checkHistory(dir, new Map([[git('hash-object', 'art.png'), 'their art']])).problems, ['art.png: their art']);
});
