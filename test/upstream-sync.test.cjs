'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bannedBlobs, isIncluded, rename, transform } = require('../tools/upstream/filter.cjs');
const { importCommit } = require('../tools/upstream/sync.cjs');

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1'
};
Object.assign(process.env, ENV);

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: ENV, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  const commit = (files) => {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(dir, name);
      if (content === null) fs.rmSync(file);
      else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
  };
  return { dir, git, commit };
}

const BASE = {
  LICENSE: 'MIT License\n\nCopyright (c) 2026 Chaitanya Giri\n',
  'src/a.ts': "export const NAME = 'Munder Difflin';\n",
  'docs/logo.png': 'art'
};

test('only listed paths come in, and never art, analytics or marketing', () => {
  for (const file of ['src/main/index.ts', 'test/hive.test.cjs', 'package.json', 'resources/kg.cjs']) assert.ok(isIncluded(file), file);
  for (const file of [
    'src/renderer/src/assets/tilesets/interiors.png', 'src/renderer/src/assets/maps/office.tmj', 'tools/mapgen/original-office.tmj',
    'docs/logo.png', 'build/icon.png', 'src/main/analytics.ts', 'src/main/hero.ts', 'src/renderer/src/scene/office/portraitArt.ts', '.github/workflows/ci.yml', 'README.md', 'brand-new/x.ts'
  ]) assert.ok(!isIncluded(file), file);
});

test('the app is renamed wherever a user or another app would meet the name', () => {
  assert.equal(rename('Munder Difflin 2, munderdifflin://hire, ~/.codex/munder-difflin/x, ~/HarnessAgents'), 'Office Species 2, officespecies://hire, ~/.codex/office-species/x, ~/OfficeSpecies');
  assert.equal(rename("'munder-hive' munder-${id} munder_custom_x /invite @MunderDifflin"), "'species-hive' species-${id} species_custom_x /invite @OfficeSpecies");
});

test('text about upstream itself stays true', () => {
  for (const text of [
    'Copyright (c) 2026 Chaitanya Giri',
    'see HarnessMD/munder-difflin#980',
    'https://munderdiffl.in/blog/run-munder-difflin-on-a-mac-mini/',
    'munder-difflin/hire@1',
    '// Ported from shahar061/the-office (office/engine/camera.ts).',
    'window.cth md-memory'
  ]) assert.equal(rename(text), text);
});

test('the licence file holds both notices in full', () => {
  const mit = 'MIT License\n\nCopyright (c) 2026 Chaitanya Giri\n\nPermission is hereby granted';
  const out = transform('LICENSE', Buffer.from(mit));
  assert.equal(out.path, 'LICENSE-UPSTREAM');
  const text = out.content.toString();
  assert.ok(text.includes(mit));
  assert.ok(text.includes('ISC License\n\nCopyright (c) 2026 shahar061'));
});

test('package.json gets our identity and a blank version', () => {
  const pkg = JSON.parse(transform('package.json', Buffer.from('{"name":"munder-difflin","version":"0.6.1","homepage":"https://munderdiffl.in/"}')).content);
  assert.deepEqual([pkg.name, pkg.version, pkg.homepage], ['office-species', '0.0.0', 'https://github.com/ginstrom/office-species']);
});

test('a sync adds one commit to upstream and leaves the working tree alone', (t) => {
  const from = repo(t), to = repo(t);
  from.commit(BASE);
  to.commit({ 'mine.txt': 'mine' });
  const head = to.git('rev-parse', 'HEAD');

  const first = importCommit({ repo: to.dir, source: from.dir, ref: 'main' });
  assert.equal(to.git('ls-tree', '-r', '--name-only', 'upstream'), 'LICENSE-UPSTREAM\nsrc/a.ts');
  assert.equal(to.git('show', 'upstream:src/a.ts'), "export const NAME = 'Office Species';");
  assert.match(to.git('log', '-1', '--format=%B', 'upstream'), new RegExp(`Upstream-commit: ${first.commit}`));
  assert.equal(to.git('rev-parse', 'HEAD'), head);
  assert.equal(to.git('status', '--porcelain'), '');

  from.commit({ 'docs/logo.png': 'other' });
  assert.equal(importCommit({ repo: to.dir, source: from.dir, ref: 'main' }).imported, null);

  from.commit({ 'src/a.ts': null, 'src/b.ts': 'b' });
  const second = importCommit({ repo: to.dir, source: from.dir, ref: 'main' });
  assert.equal(to.git('rev-parse', 'upstream^'), first.imported);
  assert.equal(to.git('rev-parse', 'upstream'), second.imported);
  assert.equal(to.git('ls-tree', '-r', '--name-only', 'upstream'), 'LICENSE-UPSTREAM\nsrc/b.ts');
});

test('a later sync merges without a conflict when we changed the same file elsewhere', (t) => {
  const from = repo(t), to = repo(t);
  const body = (first, last) => [first, ...Array.from({ length: 20 }, (_, i) => `line ${i}`), last, ''].join('\n');
  from.commit({ ...BASE, 'src/a.ts': body('Munder Difflin', 'old') });
  to.commit({ 'mine.txt': 'mine' });
  importCommit({ repo: to.dir, source: from.dir, ref: 'main' });
  to.git('merge', '-q', '--allow-unrelated-histories', '-m', 'm', 'upstream');
  to.commit({ 'src/a.ts': body('Office Species', 'ours') });
  from.commit({ 'src/a.ts': body('Munder Difflin, new', 'old') });
  importCommit({ repo: to.dir, source: from.dir, ref: 'main' });
  to.git('merge', '-q', '-m', 'm', 'upstream');
  assert.equal(fs.readFileSync(path.join(to.dir, 'src/a.ts'), 'utf8'), body('Office Species, new', 'ours'));
});

test('a new binary file stops the sync', (t) => {
  const from = repo(t), to = repo(t);
  from.commit({ ...BASE, 'src/new.png': 'png', 'src/blob.ts': 'a\0b' });
  assert.throws(() => importCommit({ repo: to.dir, source: from.dir, ref: 'main' }), /src\/blob\.ts: a new binary file[\s\S]*src\/new\.png: a new binary file/);
  assert.throws(() => to.git('rev-parse', '--verify', 'upstream'));
});

test('the banned list has every LimeZu tileset we know of', () => {
  const banned = bannedBlobs();
  assert.ok(banned.size >= 15);
  for (const id of banned.keys()) assert.match(id, /^[0-9a-f]{40}$/);
  for (const id of ['3a203b0b84d873b198eedcfe7a621d8a5d202e21', '9a7cffbcfa2095a24830ab4a73b09ce40978e01a', '047534134f5fe61fd98e953567f046395f958392']) {
    assert.ok(banned.has(id), id);
  }
});

test("upstream's translations land in our language folders", () => {
  const [file] = [].concat(transform('src/renderer/src/i18n/locales/pt-BR.json', Buffer.from('{}')));
  assert.equal(file.path ?? file, 'src/locales/pt-BR/app.json');
});
