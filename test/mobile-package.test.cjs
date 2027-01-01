'use strict';
// The app's package rules (tools/check-mobile-package.cjs) and its license list (tools/mobile-licenses.cjs).
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { problems } = require('../tools/check-mobile-package.cjs');
const { collect, own, summary } = require('../tools/mobile-licenses.cjs');

const ROOT = path.join(__dirname, '..');
const fine = { dependencies: { expo: '58.1.5', 'salty-crypto': '1.0.0-rc.4' }, devDependencies: { jest: '30.5.2' } };
const lock = (packages = {}) => ({ packages: { '': {}, ...packages } });

function folder(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, value] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  }
  return dir;
}
const run = (dir) => spawnSync(process.execPath, [path.join(ROOT, 'tools/check-mobile-package.cjs'), dir], { encoding: 'utf8' });

test('exact versions pass', () => assert.deepStrictEqual(problems(fine, lock()), []));

test('the check fails on expo-updates, asked for or brought in by another package', (t) => {
  const asked = run(folder(t, { 'package.json': { dependencies: { 'expo-updates': '58.0.0' } }, 'package-lock.json': lock() }));
  assert.strictEqual(asked.status, 1);
  assert.match(asked.stderr, /expo-updates/);
  assert.strictEqual(problems(fine, lock({ 'node_modules/a/node_modules/expo-updates': registry('expo-updates') })).length, 1);
  assert.deepStrictEqual(problems(fine, lock({ 'node_modules/expo-updates-interface': registry('expo-updates-interface') })), []);
});

test('the check fails on anything but one exact version', (t) => {
  for (const spec of ['^58.1.5', '~58.1.5', '58.x', '58', '>=1.0.0', '*', 'latest', '1.0.0 || 2.0.0', 'github:a/b', 'file:../x']) {
    for (const where of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides']) {
      assert.strictEqual(problems({ [where]: { expo: spec } }, lock()).length, 1, `${where} ${spec}`);
    }
  }
  assert.strictEqual(problems({ overrides: { a: { b: '^1.0.0' } } }, lock()).length, 1);
  const ranged = run(folder(t, { 'package.json': { dependencies: { expo: '~58.1.5' } }, 'package-lock.json': lock() }));
  assert.strictEqual(ranged.status, 1);
  assert.match(ranged.stderr, /~58\.1\.5/);
});

const registry = (name, version = '1.0.0') => ({ version, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz` });

test('expo-updates is refused under another name, and when only another package asks for it', () => {
  const aliased = { 'node_modules/u': { ...registry('expo-updates'), name: 'expo-updates' } };
  assert.match(problems(fine, lock(aliased)).join('\n'), /node_modules\/u: expo-updates may never/);
  // A hand-made entry with no name: the address says what it is.
  assert.match(problems(fine, lock({ 'node_modules/u': registry('expo-updates') })).join('\n'), /expo-updates may never/);
  assert.match(problems({ dependencies: { u: 'npm:expo-updates@1.0.0' } }, lock()).join('\n'), /"u"/);
});

test('a package from git, another host, a link or a file is refused', () => {
  for (const [what, entry] of Object.entries({
    git: { version: '1.0.0', resolved: 'git+ssh://git@github.com/a/b.git#abc' },
    host: { version: '1.0.0', resolved: 'https://registry.example.com/b/-/b-1.0.0.tgz' },
    lookalike: { version: '1.0.0', resolved: 'https://registry.npmjs.org.example.com/b.tgz' },
    file: { version: '1.0.0', resolved: 'file:../b' },
    link: { resolved: '../b', link: true },
    nowhere: { version: '1.0.0' }
  })) {
    assert.strictEqual(problems(fine, lock({ 'node_modules/b': entry })).length, 1, what);
  }
  assert.strictEqual(problems(fine, lock({ '../b': { version: '1.0.0' } })).length, 1, 'a folder outside');
  // What comes inside another package's archive has no address of its own.
  assert.deepStrictEqual(problems(fine, lock({ 'node_modules/a/node_modules/b': { version: '1.0.0', inBundle: true } })), []);
});

test("the app's own modules in mobile/modules are allowed, by name", () => {
  const local = (name) => lock({ [`node_modules/${name}`]: { resolved: `modules/${name}`, link: true }, [`modules/${name}`]: { version: '1.0.0' } });
  const asks = (name) => ({ dependencies: { [name]: `file:./modules/${name}` } });
  assert.deepStrictEqual(problems(asks('key-level'), local('key-level')), []);
  assert.strictEqual(problems(asks('other'), local('other')).length, 3);
});

test('analytics and crash reporting are refused, asked for or brought in', () => {
  for (const name of [
    '@sentry/react-native', '@sentry/core', 'sentry-expo', 'expo-insights', 'expo-observe', '@react-native-firebase/analytics',
    '@react-native-firebase/crashlytics', '@react-native-firebase/perf', 'firebase', '@firebase/analytics', '@bugsnag/react-native',
    '@datadog/mobile-react-native', '@segment/analytics-react-native', '@amplitude/analytics-react-native', 'mixpanel-react-native',
    'posthog-react-native', 'newrelic-react-native-agent', 'instabug-reactnative', 'rollbar-react-native', 'appcenter-crashes',
    'react-native-appsflyer', 'react-native-adjust', '@microsoft/react-native-clarity', '@embrace-io/react-native'
  ]) {
    assert.strictEqual(problems({ dependencies: { [name]: '1.0.0' } }, lock()).length, 1, name);
    assert.strictEqual(problems(fine, lock({ [`node_modules/${name}`]: registry(name) })).length, 1, name);
  }
  // Names that only look alike.
  for (const name of ['@react-native-firebase/app', 'expo-insights-of-my-own', 'source-map']) {
    assert.deepStrictEqual(problems(fine, lock({ [`node_modules/${name}`]: registry(name) })), [], name);
  }
});

test('expo-dev-client is refused: Expo links a development dependency into release builds too', () => {
  for (const name of ['expo-dev-client', 'expo-dev-launcher', 'expo-dev-menu']) {
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      assert.strictEqual(problems({ [section]: { [name]: '1.0.0' } }, lock()).length, 1, `${section} ${name}`);
    }
    assert.strictEqual(problems(fine, lock({ [`node_modules/${name}`]: registry(name) })).length, 1, name);
  }
});

test('the app as it is passes', () => {
  const checked = run(path.join(ROOT, 'mobile'));
  assert.strictEqual(checked.status, 0, checked.stderr);
});

test('the license list is what the lockfile ships, with each notice once', (t) => {
  const dir = folder(t, {
    'package-lock.json': lock({
      'node_modules/a': { version: '1.0.0', license: 'MIT' },
      'node_modules/b': { version: '2.0.0', license: '(BSD-3-Clause OR GPL-2.0)' },
      'node_modules/dev': { version: '1.0.0', license: 'GPL-3.0', dev: true },
      'node_modules/linux-only': { version: '1.0.0', license: 'MIT', optional: true }
    }),
    'node_modules/a/LICENSE': 'the same notice\n',
    'node_modules/b/LICENCE.md': 'the same notice\n',
    'node_modules/dev/LICENSE': 'no'
  });
  assert.deepStrictEqual(collect(dir), {
    notices: ['the same notice'],
    packages: [
      { name: 'a', version: '1.0.0', license: 'MIT', notices: [0] },
      { name: 'b', version: '2.0.0', license: '(BSD-3-Clause OR GPL-2.0)', notices: [0] }
    ]
  });
});

test('a license we may not ship, or none at all, is refused', (t) => {
  for (const license of ['GPL-3.0', '(GPL-2.0 OR AGPL-3.0)', 'MIT AND GPL-2.0', undefined]) {
    const dir = folder(t, { 'package-lock.json': lock({ 'node_modules/a': { version: '1.0.0', license } }), 'node_modules/a/index.js': '' });
    assert.throws(() => collect(dir), /a@1\.0\.0/, String(license));
  }
});

const one = (t, license, name = 'a') => folder(t, {
  'package-lock.json': lock({ [`node_modules/${name}`]: { version: '1.0.0', license } }),
  [`node_modules/${name}/LICENSE`]: 'a notice\n'
});

test('a license expression is read as SPDX means it', (t) => {
  for (const license of [
    '(MIT OR Apache-2.0) AND GPL-3.0-only', '(MIT OR Apache-2.0) AND GPL-3.0', 'MIT AND (GPL-2.0-only OR AGPL-3.0-only)',
    'MIT OR GPL-3.0-only AND', 'SEE LICENSE IN LICENSE', 'MPL-2.0'
  ]) assert.throws(() => collect(one(t, license)), /a@1\.0\.0/, license);
  for (const license of [
    '(MIT OR GPL-3.0-only) AND Apache-2.0', 'GPL-3.0-only OR MIT AND ISC', '(MIT AND (GPL-3.0-only OR BSD-3-Clause))',
    'Apache-2.0 WITH LLVM-exception'
  ]) assert.strictEqual(collect(one(t, license)).packages.length, 1, license);
  assert.strictEqual(collect(one(t, 'MPL-2.0', 'lightningcss')).packages.length, 1);
});

const mit = (name, extra = {}) => ({ [`node_modules/${name}/package.json`]: { name, ...extra } });
const listed = (...names) => lock(Object.fromEntries(names.map((name) => [`node_modules/${name}`, { version: '1.0.0', license: 'MIT' }])));
const noticeOf = (list, name) => list.packages.find((p) => p.name === name).notices.map((i) => list.notices[i]).join('\n');

test('a package without a notice file takes it from its README or its repository', (t) => {
  const list = collect(folder(t, {
    'package-lock.json': listed('native', 'part', 'reads', 'metro'),
    ...mit('native', { repository: { type: 'git', url: 'git+https://github.com/x/mono.git' } }),
    'node_modules/native/LICENSE': 'the monorepo notice\n',
    ...mit('part', { repository: { type: 'git', url: 'git+ssh://git@github.com/x/mono.git', directory: 'packages/part' } }),
    ...mit('reads'),
    'node_modules/reads/README.md': '# reads\n\n## License\n\nCopyright (c) Someone\n\nPermission is hereby granted, free of charge.\n\n## Other\n\nno\n',
    // A repository whose notice is kept in tools/mobile-notices, since the package has none.
    ...mit('metro', { repository: 'https://github.com/react/metro' })
  }));
  assert.strictEqual(noticeOf(list, 'part'), 'the monorepo notice');
  assert.strictEqual(noticeOf(list, 'reads'), '## License\n\nCopyright (c) Someone\n\nPermission is hereby granted, free of charge.');
  assert.match(noticeOf(list, 'metro'), /Copyright \(c\) Meta Platforms[\s\S]*Permission is hereby granted/);
});

test('a package with no notice anywhere is refused by name, unless it was reviewed', (t) => {
  const bare = folder(t, { 'package-lock.json': listed('a', 'b'), ...mit('a', { author: 'Someone' }), ...mit('b') });
  assert.throws(() => collect(bare), /a@1\.0\.0: no notice[\s\S]*b@1\.0\.0: no notice/);
  const reviewed = collect(folder(t, { 'package-lock.json': listed('jimp-compact'), ...mit('jimp-compact') }));
  assert.deepStrictEqual(reviewed.packages[0].notices, []);
  assert.match(summary(reviewed), /Without a notice[\s\S]*jimp-compact@1\.0\.0: .*prebuild/);
});

test('a notice kept in a folder of the package is found there', (t) => {
  const name = '@react-native/debugger-frontend';
  const list = collect(folder(t, {
    'package-lock.json': listed(name), ...mit(name), [`node_modules/${name}/dist/third-party/LICENSE`]: 'the DevTools notice\n'
  }));
  assert.strictEqual(noticeOf(list, name), 'the DevTools notice');
});

test('the app also shows its own license, the one of the code it came from, and each entry for its art', (t) => {
  const root = folder(t, {
    LICENSE: 'ours\n', 'LICENSE-UPSTREAM': 'theirs\n', 'LICENSE-ART': 'the art\n',
    'assets/LICENSES.json': { entries: [
      { files: ['mobile/assets/faces/*'], what: 'Faces', author: 'A. Painter', license: 'CC-BY-4.0', text: 'LICENSE-ART' },
      { files: ['assets/music/a.mp3'], what: 'A song the app has not', author: 'B', license: 'X', text: 'LICENSE' }
    ] }
  });
  const list = own({ notices: ['the art', 'a package'], packages: [] }, root);
  assert.deepStrictEqual(list.own.map(({ notices, ...rest }) => ({ ...rest, texts: notices.map((i) => list.notices[i]) })), [
    { name: 'Office Species', license: 'MIT', texts: ['ours', 'theirs'] },
    { name: 'Faces', author: 'A. Painter', license: 'CC-BY-4.0', texts: ['the art'] }
  ]);
  assert.deepStrictEqual(list.notices, ['the art', 'a package', 'ours', 'theirs']);
});

test('art in the app without the text of its license is refused', (t) => {
  const root = folder(t, { LICENSE: 'ours', 'LICENSE-UPSTREAM': 'theirs', 'assets/LICENSES.json': { entries: [{ files: ['mobile/assets/a.png'], what: 'A', author: 'B', license: 'MIT' }] } });
  assert.throws(() => own({ notices: [], packages: [] }, root), /mobile\/assets\/a\.png/);
});

test('every picture in the app is in its license list', () => {
  const list = own({ notices: [], packages: [] });
  assert.ok(list.own.some((o) => /faces/i.test(o.name) && o.author === 'Ryan Ginstrom' && /^MIT License/.test(list.notices[o.notices[0]])));
});
