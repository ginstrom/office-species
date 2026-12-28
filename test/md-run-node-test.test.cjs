'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const shared = loadTs('src/shared/runReceipt.ts');
const script = path.resolve(__dirname, '..', 'resources', 'md-run.cjs');
const fixtures = path.join(__dirname, 'fixtures', 'node-test');

const made = [];
function tmp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-run-nt-')));
  made.push(dir);
  return dir;
}
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const office = () => ({ hive: tmp(), cwd: tmp() });

function run(at, args, env = {}) {
  const clean = { ...process.env, HIVE_ROOT: at.hive, ...env };
  // Or a `node --test` started below would report to this one instead of printing.
  delete clean.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [script, ...args], { cwd: at.cwd, env: clean, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, out, err })));
}

/** A run whose command prints `text` and exits with `code`. */
function printed(at, text, code = 1, env = {}) {
  const file = path.join(tmp(), 'out.txt');
  fs.writeFileSync(file, text);
  const print = `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(file)}), () => process.exit(${code}))`;
  return run(at, ['--', process.execPath, '-e', print], env);
}
const runDir = (at, n = 1) => path.join(at.hive, 'runs', fs.readdirSync(path.join(at.hive, 'runs'))[0], String(n));
const readRecord = (at, n = 1) => JSON.parse(fs.readFileSync(path.join(runDir(at, n), 'run.json'), 'utf8'));
const fixture = (name) => fs.readFileSync(path.join(fixtures, name), 'utf8');

const ODD = 'a > b # c "q" \'s\' \\ 日本語';
const SAMPLE = [
  ['group > adds', 6], ['group > inner > deep', 9], ['parent with passing children fails itself', 13],
  ['parent fails only through child > bad child', 19], ['hooked > never one', 24], ['hooked > never two', 25], ['hooked', 22],
  ['each hooked > victim', 30], ['after hooked', 33], ['slow', 38], ['twin', 42], ['twin', 43], [ODD, 44],
  ['not a todo # TODO', 45], ['coloured red', 46], ['object diff', 48]
];

for (const name of ['node22-tap.txt', 'node22-spec.txt', 'node26-tap.txt', 'node26-spec.txt']) {
  test(`${name}: every failure is named, with where it is and why`, async () => {
    const at = office();
    const log = fixture(name);
    const r = await printed(at, log);
    assert.equal(r.code, 1, r.err);
    const rec = readRecord(at);
    assert.equal(shared.isRunRecord(rec), true);
    assert.equal(rec.format, 'node-test');
    assert.deepEqual(rec.totals, { tests: 23, failed: 17 });
    const root = name.includes('tap') ? '/work/sample/' : '';
    assert.deepEqual(rec.failures.map((f) => [f.id, f.at]), [
      ...SAMPLE.map(([id, line]) => [id, `${root}test/a.test.cjs:${line}`]),
      ['test/load.test.cjs', `${root}test/load.test.cjs:1`]
    ]);
    const detail = (id) => rec.failures.find((f) => f.id === id).detail;
    assert.match(detail('group > adds'), /1 !== 2/);
    assert.match(detail('group > inner > deep'), /boom\n\s*second line/);
    assert.match(detail('hooked'), /before hook broke/);
    assert.match(detail('each hooked > victim'), /beforeEach broke/);
    assert.match(detail('after hooked'), /after hook broke/);
    assert.match(detail('slow'), /^test timed out after 50ms/);
    assert.match(detail('test/load.test.cjs'), /Cannot find module 'nope-module'/);
    assert.doesNotMatch(detail('group > adds'), /node:internal/);
    const lines = log.split('\n');
    for (const f of rec.failures) assert.match(lines[f.line - 1], /not ok|✖/, `${f.id} at ${f.line}`);
    assert.match(lines[rec.failures[1].line - 1], /deep/);
  });
}

for (const reporter of ['tap', 'spec']) {
  test(`a real node --test run (${reporter}) names its failures relative to the run's folder`, async () => {
    const at = office();
    fs.mkdirSync(path.join(at.cwd, 'test'));
    fs.writeFileSync(path.join(at.cwd, 'test', 'a.test.cjs'),
      "const test = require('node:test');\ntest('outer', async (t) => { await t.test('inner', () => { throw new Error('no'); }); });\n");
    const r = await run(at, ['--', process.execPath, '--test', `--test-reporter=${reporter}`, 'test/a.test.cjs']);
    assert.equal(r.code, 1, r.out + r.err);
    const rec = readRecord(at);
    assert.deepEqual(rec.failures.map((f) => [f.id, f.at]), [['outer > inner', 'test/a.test.cjs:2']]);
    assert.match(r.out, /\n1 failing of 2:\n {2}outer > inner {3}test\/a\.test\.cjs:2\n {4}/);
    assert.match(r.out, /\nMore: md-run show 1 --failure "outer > inner"\n$/);
  });
}

// ---- A2

const tapFailure = [
  '# Subtest: group', '    # Subtest: adds', '    not ok 1 - adds', '      ---', '      duration_ms: 1',
  "      location: '/work/test/a.test.cjs:2:1'", "      failureType: 'testCodeFailure'", "      error: '1 == 2'", '      ...'
];
const specTree = ['▶ group', '  ✖ adds (1ms)', '✖ group (2ms)'];
const summary = (mark, tests, fail) => [
  `${mark} tests ${tests}`, `${mark} suites 0`, `${mark} pass ${tests - fail}`, `${mark} fail ${fail}`, `${mark} cancelled 0`,
  `${mark} skipped 0`, `${mark} todo 0`, `${mark} duration_ms 5`
];
const filler = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `# noise ${from + i}`);
const long = {
  // The failure starts on line 12 in both.
  tap: [...filler(1, 9), ...tapFailure, ...filler(19, 19_992), ...summary('#', 412, 1)],
  spec: [...filler(1, 10), ...specTree, ...filler(14, 19_985), ...summary('ℹ', 412, 1), '', '✖ failing tests:', '',
    'test at test/a.test.cjs:2:1', '✖ adds (1ms)', '  1 == 2', '']
};

for (const [format, lines] of Object.entries(long)) {
  test(`A2: 20,000 lines with a failure on line 12 (${format}): named once, and read back without a second run`, async () => {
    const at = office();
    const text = `${lines.join('\n')}\n`;
    const count = path.join(tmp(), 'count');
    const source = path.join(tmp(), 'out.txt');
    fs.writeFileSync(source, text);
    const code = `const fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(count)}, 'x');
      process.stdout.write(fs.readFileSync(${JSON.stringify(source)}), () => process.exit(1))`;
    const r = await run(at, ['--', process.execPath, '-e', code]);
    assert.equal(r.code, 1, r.err);
    const [failure] = readRecord(at).failures;
    assert.equal(failure.id, 'group > adds');
    assert.equal(failure.line, 12);
    assert.match(failure.at, /test\/a\.test\.cjs:2$/);
    assert.ok(Buffer.byteLength(r.out) <= 4096);
    assert.match(r.out, /\n1 failing of 412:\n {2}group > adds {3}\S*test\/a\.test\.cjs:2\n {4}1 == 2\n/);

    const one = await run(at, ['show', '1', '--failure', 'group > adds']);
    assert.equal(one.code, 0, one.err);
    assert.match(one.out, /^group > adds {3}\S*test\/a\.test\.cjs:2 {3}\(line 12 of the log\)\n {4}1 == 2\n/);
    assert.match((await run(at, ['show', '1', '--lines', '1-30'])).out, /\n12: .*adds/);
    assert.equal(fs.readFileSync(count, 'utf8'), 'x');
  });
}

// ---- the edges

const notOk = (n, name, over = {}) => [
  `# Subtest: ${name}`, `not ok ${n} - ${name}`, '  ---', `  location: '${over.at ?? '/w/test/t.cjs:4:1'}'`,
  "  failureType: 'testCodeFailure'", `  error: '${over.error ?? 'no'}'`, '  ...'
];
const tapRun = (...names) => [...names.flatMap((name, i) => notOk(i + 1, name)), ...summary('#', names.length, names.length)];

test('two runs in one log add up', async () => {
  const at = office();
  await printed(at, ['> npm run test', '', ...tapRun('one'), '> npm run more', ...tapRun('two', 'three')].join('\n'));
  const rec = readRecord(at);
  assert.deepEqual(rec.totals, { tests: 3, failed: 3 });
  assert.deepEqual(rec.failures.map((f) => f.id), ['one', 'two', 'three']);
});

test('two spec runs in one log keep their own names', async () => {
  const at = office();
  const part = (suite) => [`▶ ${suite}`, '  ✖ same (1ms)', `✖ ${suite} (2ms)`, ...summary('ℹ', 1, 1), '', '✖ failing tests:', '',
    'test at t.cjs:1:1', '✖ same (1ms)', '  no', ''];
  await printed(at, [...part('first'), '> npm run more', ...part('second')].join('\n'));
  assert.deepEqual(readRecord(at).failures.map((f) => f.id), ['first > same', 'second > same']);
});

test('100 failures: 30 named, the total says 100, the receipt stays within 4 KB', async () => {
  const at = office();
  const r = await printed(at, tapRun(...Array.from({ length: 100 }, (_, i) => `case ${i + 1}`)).join('\n'));
  const rec = readRecord(at);
  assert.equal(rec.failures.length, 30);
  assert.deepEqual(rec.totals, { tests: 100, failed: 100 });
  assert.ok(Buffer.byteLength(r.out) <= 4096, `${Buffer.byteLength(r.out)} bytes`);
  assert.match(r.out, /\n100 failing of 100:\n/);
  assert.equal(r.out.split('\n').filter((l) => /^ {2}case \d+ {3}/.test(l)).length, 30);
  assert.match(r.out, /\n {2}… and 70 more\n/);
});

test('very long names, places and details leave a record that can still be read', async () => {
  const at = office();
  const lines = Array.from({ length: 40 }, (_, i) => [
    `not ok ${i + 1} - ${'名'.repeat(2000)}`, '  ---', `  location: '/${'場'.repeat(2000)}:1:1'`, "  failureType: 'testCodeFailure'",
    '  error: |-', ...Array.from({ length: 100 }, () => `    ${'"詳'.repeat(100)}`), '  ...'
  ]).flat();
  const r = await printed(at, [...lines, ...summary('#', 40, 40)].join('\n'));
  assert.ok(Buffer.byteLength(r.out) <= 4096, `${Buffer.byteLength(r.out)} bytes`);
  assert.equal((await run(at, ['show', '1', '--failure', '名名'])).code, 0);
  assert.equal(shared.isRunRecord(readRecord(at)), true);
});

test('a run cut off before its summary still names what failed', async () => {
  const at = office();
  const r = await printed(at, notOk(1, 'early').join('\n'));
  assert.equal(readRecord(at).totals, undefined);
  assert.match(r.out, /\n1 failing:\n {2}early /);
});

test('exit 0 with failures in the text says so', async () => {
  const at = office();
  const r = await printed(at, tapRun('quiet').join('\n'), 0);
  assert.equal(r.code, 0);
  assert.equal(readRecord(at).state, 'passed');
  assert.match(r.out, /^run 1: PASSED, /);
  assert.match(r.out, /\npassed, but the output lists failures\n1 failing of 1:\n {2}quiet /);
});

test('a passing run of node --test keeps its short receipt', async () => {
  const at = office();
  const r = await printed(at, ['TAP version 13', 'ok 1 - fine', ...summary('#', 1, 0)].join('\n'), 0);
  assert.equal(readRecord(at).format, 'node-test');
  assert.deepEqual(readRecord(at).totals, { tests: 1, failed: 0 });
  assert.match(r.out, /Last \d+ lines:/);
});

test('other tools’ TAP, and a summary that says more failed than was found, are not claimed', async () => {
  for (const text of [
    ['TAP version 13', 'not ok 1 - tape says no', '  ---', '  operator: equal', '  ...', '# tests 1', '# pass 0', '# fail 1'],
    ['something else', ...summary('#', 3, 2)]
  ]) {
    const at = office();
    const r = await printed(at, text.join('\n'));
    assert.equal(r.code, 1);
    assert.equal(readRecord(at).format, undefined);
    assert.match(r.out, /Last \d+ lines:/);
    const one = await run(at, ['show', '1', '--failure', 'x']);
    assert.equal(one.code, 1);
    assert.match(one.err, /no parsed failures; use --lines or --grep/);
  }
});

test('a parser that throws changes neither the exit status nor the last lines', async () => {
  const at = office();
  const r = await printed(at, tapRun('one').join('\n'), 7, { MD_RUN_TEST_PARSER_THROWS: '1' });
  assert.equal(r.code, 7);
  assert.match(r.out, /^run 1: FAILED, exit 7, /);
  assert.match(r.out, /\n {2}# duration_ms 5\n/);
  assert.equal(readRecord(at).format, undefined);
  assert.equal(readRecord(at).state, 'failed');
});

test('--failure takes the exact ID, or a part that only one has, and otherwise lists them', async () => {
  const at = office();
  await printed(at, fixture('node22-tap.txt'));
  const show = (id) => run(at, ['show', '1', '--failure', id]);
  const twins = await show('twin');
  assert.equal(twins.code, 0, twins.err);
  assert.match(twins.out, /twin {3}\S+:42 [\s\S]*first twin[\s\S]*twin {3}\S+:43 [\s\S]*second twin/);
  assert.match((await show('deep')).out, /^group > inner > deep {3}/);
  assert.match((await show(ODD)).out, /odd name/);
  const several = await show('hooked');
  assert.match(several.out, /^hooked {3}/, 'the exact ID wins over the parts');
  const many = await show('never');
  assert.equal(many.code, 1);
  assert.match(many.out, /2 failures match:\n {2}hooked > never one\n {2}hooked > never two\n/);
  const none = await show('nothing like it');
  assert.equal(none.code, 1);
  assert.match(none.out, /No failure matches\. There are:\n {2}group > adds\n/);
  assert.equal((await run(at, ['show', '1', '--failure', 'a', '--lines', '1'])).code, 2);
  assert.equal((await run(at, ['show', '1', '--failure'])).code, 2);
});

test('secrets in names, places and details are redacted in the record and everything printed', async () => {
  const at = office();
  const key = `sk-ant-api03-${'A1b2C3d4'.repeat(5)}`;
  const r = await printed(at, [
    ...notOk(1, `uses ${key}`, { error: `token=${key}`, at: `/w/${key}.cjs:1:1` }), ...summary('#', 1, 1)
  ].join('\n'));
  const all = [r.out, fs.readFileSync(path.join(runDir(at), 'run.json'), 'utf8'), (await run(at, ['show', '1', '--failure', 'uses'])).out].join('\n');
  assert.doesNotMatch(all, /A1b2C3d4/);
  assert.match(all, /\[redacted\]/);
});

test('the script and the app write the same receipt for failures', () => {
  const copy = require(script);
  const failure = (i, over = {}) => ({ id: `group > case ${i}`, at: 'test/a.cjs:2', detail: Array.from({ length: 20 }, (_, n) => `line ${n}`).join('\n'), line: i + 1, ...over });
  const base = { v: 1, n: 3, workspace: 'w', cwd: '/w', command: 'npm test', startedAt: 0, endedAt: 5000, timeoutMs: 1000, state: 'failed', exitCode: 1, lines: 9, format: 'node-test' };
  const records = [
    { ...base, totals: { tests: 412, failed: 1 }, failures: [failure(1)] },
    { ...base, totals: { tests: 5000, failed: 2000 }, failures: Array.from({ length: 30 }, (_, i) => failure(i)) },
    { ...base, failures: Array.from({ length: 30 }, (_, i) => failure(i)) },
    { ...base, state: 'passed', exitCode: 0, totals: { tests: 2, failed: 1 }, failures: [failure(1, { at: undefined })] },
    { ...base, failures: [failure(1, { id: 'say "$HOME" `now` it\'s' })] },
    { ...base, failures: [failure(1, { id: '名'.repeat(900), at: '場'.repeat(900), detail: '詳'.repeat(5000) })] },
    { ...base, totals: { tests: 2, failed: 0 }, failures: [] }
  ];
  for (const rec of records) {
    for (const outcome of [undefined, 'lost']) {
      const options = { logPath: '/l/output.log', tail: ['bye'], outcome };
      const text = shared.receiptText(rec, options);
      assert.equal(copy.receiptText(rec, options), text);
      assert.ok(Buffer.byteLength(text) <= 4096, `${Buffer.byteLength(text)} bytes`);
    }
  }
  assert.match(shared.receiptText(records[2], { logPath: '/l' }), /\n30 or more failing:\n/);
  assert.match(shared.receiptText(records[4], { logPath: '/l' }), /--failure 'say "\$HOME" `now` it'\\''s'/);
});

test('long blank lines and a huge block don’t stall the parser, and a message naming a node module is kept', async () => {
  const at = office();
  const log = [
    'not ok 1 - heavy', '  ---', "  location: '/w/t.cjs:1:1'", "  failureType: 'testCodeFailure'", '  error: |-',
    '    could not import node:sqlite', `    ${' '.repeat(60_000)}x`, ...Array.from({ length: 200_000 }, () => '    more'),
    '  stack: |-', '    at x (node:internal/a/b:1:2)', '    at t (/w/t.cjs:3:4)', '  ...',
    `not ok 2 - ${' '.repeat(60_000)}wide`, '  ---', "  failureType: 'testCodeFailure'", '  ...'
  ];
  const before = Date.now();
  const r = await printed(at, [...log, ...summary('#', 2, 2)].join('\n'));
  assert.ok(Date.now() - before < 30_000, `${Date.now() - before} ms`);
  assert.equal(r.code, 1);
  const [heavy, wide] = readRecord(at).failures;
  assert.match(heavy.detail, /^could not import node:sqlite\n/);
  assert.ok(wide.id.length <= 300);
});

for (const format of ['tap', 'spec']) {
  test(`names that hold a line break don’t lose a failure (${format})`, async () => {
    const at = office();
    const log = fixture(`node22-${format}-names.txt`);
    await printed(at, log);
    const rec = readRecord(at);
    const root = format === 'tap' ? '/work/sample/' : '';
    assert.deepEqual(rec.failures.map((f) => [f.id, f.at]), [
      ['row a\\nb', `${root}test/n.test.cjs:5`], ['suite\\nof two > inside\\nit', `${root}test/n.test.cjs:7`],
      ['after text > nested', `${root}test/n.test.cjs:11`], ['last', `${root}test/n.test.cjs:13`]
    ]);
    assert.deepEqual(rec.totals, { tests: 5, failed: 4 });
    const lines = log.split('\n');
    assert.match(lines[rec.failures[0].line - 1], /row a/);
    assert.match(lines[rec.failures[1].line - 1], /inside/);
  });
}

/** A spec run: the tree, the summary, then the failures as `[place, name lines]`. */
const specRun = (tree, failures) => [
  ...tree, ...summary('ℹ', failures.length, failures.length), '', '✖ failing tests:', '',
  ...failures.flatMap(([place, ...head]) => [`test at ${place}`, ...head, '  no', ''])
];

test('a failure the list can’t be read at doesn’t lose the ones after it', async () => {
  const at = office();
  await printed(at, specRun(['✖ one (1ms)', '✖ two (1ms)'], [['t.cjs:1:1', '✖ one (1ms)', 'something unexpected'], ['t.cjs:2:1', '✖ two (1ms)']]).join('\n'));
  assert.deepEqual(readRecord(at).failures.map((f) => f.id), ['one', 'two']);
});

test('a suite that starts after other text on its line keeps its name', async () => {
  const at = office();
  await printed(at, specRun(['progress: ▶ outer', '  ▶ inner', '    ✖ deep (1ms)', '  ✖ inner (1ms)', '✖ outer (2ms)'], [['t.cjs:1:1', '✖ deep (1ms)']]).join('\n'));
  assert.deepEqual(readRecord(at).failures.map((f) => [f.id, f.line]), [['outer > inner > deep', 3]]);
});

test('a marked line the tests print doesn’t become the suite of the failures above it', async () => {
  const at = office();
  await printed(at, specRun(
    ['▶ outer', '  ▶ inner', '    ✖ deep (1ms)', '✔ saved the file', '  ✖ inner', '✖ outer (2ms)'],
    [['t.cjs:1:1', '✖ deep (1ms)']]
  ).join('\n'));
  assert.deepEqual(readRecord(at).failures.map((f) => f.id), ['outer > inner > deep']);
});

test('a name goes on over an indented line, and a detail under a name with no duration is still a detail', async () => {
  const at = office();
  const tree = ['✖ first', '  second (1ms)', '✖ plain'];
  await printed(at, specRun(tree, [['t.cjs:1:1', '✖ first', '  second (1ms)'], ['t.cjs:2:1', '✖ plain']]).join('\n'));
  assert.deepEqual(readRecord(at).failures.map((f) => [f.id, f.detail]), [['first\\n  second', 'no'], ['plain', 'no']]);
});

test('long runs of spaces don’t stall the spec reader', async () => {
  const at = office();
  const wide = Array.from({ length: 10 }, () => `${' '.repeat(60_000)}✖x`);
  const before = Date.now();
  await printed(at, specRun([...wide, '✖ one (1ms)'], [['t.cjs:1:1', '✖ one (1ms)']]).join('\n'));
  assert.ok(Date.now() - before < 30_000, `${Date.now() - before} ms`);
  assert.deepEqual(readRecord(at).failures.map((f) => f.id), ['one']);
});

test('the lines --failure suggests are where the detail is', async () => {
  const at = office();
  const log = fixture('node22-spec.txt');
  await printed(at, log);
  const r = await run(at, ['show', '1', '--failure', 'object diff']);
  const [, from, to] = /\nMore: md-run show 1 --lines (\d+)-(\d+)\n$/.exec(r.out);
  assert.match(log.split('\n').slice(from - 1, to).join('\n'), /^test at test\/a\.test\.cjs:48:1\n✖ object diff/);
  assert.match(r.out, /\(line \d+ of the log\)/);
});

test('the suggested --failure argument isn’t cut in the middle of a character', () => {
  const rec = {
    v: 1, n: 1, workspace: 'w', cwd: '/w', command: 'x', startedAt: 0, timeoutMs: 1000, state: 'failed', exitCode: 1,
    failures: [{ id: `a${'😀'.repeat(150)}`, detail: 'no', line: 1 }]
  };
  for (const receipt of [shared.receiptText, require(script).receiptText]) {
    const argument = /--failure "([^"]*)"$/.exec(receipt(rec, { logPath: '/l' }))[1];
    assert.doesNotMatch(argument, /[\ud800-\udbff](?![\udc00-\udfff])/);
    assert.equal(argument, `a${'😀'.repeat(99)}`);
  }
});
