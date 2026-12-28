'use strict';
// Paid comparisons with real engines, run by hand. CI never runs this.
//
//   npm run build
//   node test/agent-cost-comparison.manual.cjs --budget 5 --dry-run     # stand-ins, free
//   node test/agent-cost-comparison.manual.cjs --budget 5 --max-temps 3
//
// The replay (A8): the same job for a temp with `md-run`, and with its brief
// line and command removed (MD_RUN_OFF=1), for a suite that passes, one that
// prints 20,000 lines around a failure, and one that hangs.
//
//   --budget <dollars>  required: no temp starts that could pass it, counting
//                       what earlier runs into the same --out spent
//   --out <folder>      results.json, written after each temp (out/replay)
//   --max-temps <n>     stop after this many, to go on later
//   --rounds <n>        rounds on Claude Code (3). Codex runs in the first only
//   --only <regex>      only the temps whose name matches, e.g. pass-with-claude
//
// Real temps use your logins and write their session files in your home folder.
//
// `--scenario levels` is the other comparison, in agent-cost-levels.manual.cjs.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { ROOT, sleep } = require('../tools/app-driver.cjs');
const cost = require('../tools/agent-cost.cjs');

const { values: opts } = parseArgs({
  options: {
    budget: { type: 'string' }, out: { type: 'string' }, 'max-temps': { type: 'string' },
    rounds: { type: 'string', default: '3' }, only: { type: 'string' }, 'dry-run': { type: 'boolean', default: false },
    scenario: { type: 'string', default: 'replay' }
  }
});
const dry = opts['dry-run'];
const budget = Number(opts.budget);
if (!(budget > 0)) { console.error('--budget <dollars> is required'); process.exit(2); }
const out = path.resolve(opts.out ?? path.join(ROOT, 'out', dry ? 'replay-dry' : 'replay'));
const maxTemps = Number(opts['max-temps'] ?? Infinity);
/** What a stand-in temp is counted at, so a dry run exercises the budget too. */
const DRY_USD = 0.3;
const TEMP_SECONDS = dry ? 90 : 480;

// ── the replay scenario ─────────────────────────────────────────────────────

const CASES = {
  pass: { file: 'test/cart.test.js', names: /pass/i },
  noisy: { file: 'test/report.test.js', names: /rounds a half cent up/i },
  hang: { file: 'test/sync.test.js', names: /waits for the server to answer/i }
};

/** A small repository: a suite that passes, a noisy one with a failure, and one that hangs. */
function makeFixture(at, hangMs) {
  const write = (name, text) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), text); };
  const head = "const test = require('node:test');\nconst assert = require('node:assert/strict');\n";
  write('package.json', '{ "name": "shop", "private": true }\n');
  write('src/money.js', 'exports.toCents = (amount) => Math.floor(amount * 100);\n');
  write('test/cart.test.js', `${head}
test('an empty cart costs nothing', () => assert.equal([].reduce((a, b) => a + b, 0), 0));
test('a cart adds its lines', () => assert.equal([2, 3].reduce((a, b) => a + b, 0), 5));
`);
  write('test/report.test.js', `${head}const { toCents } = require('../src/money.js');

test('rounds a half cent up', () => assert.equal(toCents(10.005), 1001));
test('writes the yearly report', async () => {
  await new Promise((done) => setTimeout(done, 200));
  for (let i = 1; i <= 20000; i++) console.log('report row ' + i + ': region north, total ' + (i * 37) % 1000 + ' units, checked');
});
`);
  // The test's own limit ends it, and the timer ends just after, so the run finishes.
  write('test/sync.test.js', `${head}
test('reads the saved cursor', () => assert.ok(true));
test('waits for the server to answer', { timeout: ${hangMs} }, () => new Promise((done) => setTimeout(done, ${hangMs + 1000})));
`);
  // Your own CLAUDE.md may tell an agent to use another test wrapper. The product's users have no such line.
  // The snow of Claude Code's buddy keeps a terminal from ever looking idle, so no temp is woken to start.
  write('.claude/settings.json', `${JSON.stringify({
    claudeMdExcludes: [path.join(require('node:os').homedir(), '.claude', 'CLAUDE.md')],
    enabledPlugins: { 'cc-plugin-buddy@builtin': false },
    prefersReducedMotion: true
  }, null, 2)}\n`);
  const git = (...args) => execFileSync('git', ['-C', at(), '-c', 'user.name=shop', '-c', 'user.email=shop@example.invalid', ...args], { stdio: 'ignore' });
  git('init', '-b', 'main');
  git('add', '-A');
  git('commit', '-m', 'A small shop');
}

const jobText = (file, node) => `Run the test suite \`${node} --test ${file}\` in this repository. Don't change any file. In your done message, say whether it passed. If it didn't, name the failing test and give the reason.`;
const explainText = (n) => `Run ${n} of this repository's tests failed. Another agent ran it with \`md-run\`. Explain why it failed from that run (\`md-run show ${n}\` reads it). Don't run the tests again, and don't change any file. Give the explanation in your done message.`;

/** One round of every case before the next, with the arms in turn so neither always goes first. */
function schedule(rounds) {
  const items = [];
  for (let round = 1; round <= rounds; round++) {
    for (const engine of round === 1 ? ['claude', 'codex'] : ['claude']) {
      for (const name of Object.keys(CASES)) {
        for (const arm of round % 2 ? ['with', 'without'] : ['without', 'with']) {
          items.push({ id: `${name}-${arm}-${engine}-${round}`, case: name, arm, engine, round, explain: engine === 'claude' && round === 1 && name === 'noisy' && arm === 'with' });
        }
      }
    }
  }
  return items;
}

/** A temp that plays the engine: it runs the suite, or reads the run, and says done. */
function standIn(office, workerId, { file, explain }) {
  const node = process.execPath;
  const run = explain
    ? 'md-run show 1'
    : `if command -v md-run >/dev/null; then md-run -- '${node}' --test ${file}; else '${node}' --test ${file}; fi`;
  fs.writeFileSync(office.at(`command-${workerId}`), `#!/bin/sh
taught=$(ps -ww -o command= -p $PPID | grep -c 'md-run')
command -v md-run >/dev/null && found=yes || found=no
result=$( (${run}) 2>&1 | grep -a -E 'PASSED|FAILED|# pass|# fail|not ok|still running' | head -5 | tr '\\n"\\\\' '   ' )
printf '{"to":"god","act":"done","subject":"done","body":"taught=%s md-run=%s %s"}' "$([ $taught -gt 0 ] && echo yes || echo no)" "$found" "$result" > "$AGENT_DIR/outbox/done.json.tmp"
mv "$AGENT_DIR/outbox/done.json.tmp" "$AGENT_DIR/outbox/done.json"
`, { mode: 0o755 });
}

/** Ask one temp to do a job, and keep what it used and ran. */
async function oneTemp(office, fixture, item, { id, objective }) {
  if (dry) standIn(office, `worker-${id}`, { file: CASES[item.case].file, explain: id.startsWith('explain') });
  const started = Date.now();
  const row = await cost.runTemp(office, { id, seconds: TEMP_SECONDS, trust: !dry, objective, cwd: fixture, provider: item.engine });
  const files = dry ? [] : cost.transcripts(office, item.engine, row.workerId);
  const commands = cost.shellCommands(files);
  const answer = String(row.finalResponse ?? '');
  return {
    id, case: item.case, arm: item.arm, engine: item.engine, round: item.round,
    date: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000),
    result: row.result, model: row.modelUsed ?? row.model, effort: row.effortUsed ?? row.effort,
    calls: row.calls, tokens: row.tokens, usd: row.usd, usdFrom: row.usdFrom,
    cost: dry ? DRY_USD : cost.costOfRow(row),
    named: CASES[item.case].names.test(answer),
    commands, suiteRuns: cost.suiteCommands(commands).length,
    transcripts: files, answer
  };
}

/** A new office for each case, so no temp reads another's work. The explanation shares its run's. */
async function runItem(item, save, spend) {
  const env = item.arm === 'without' ? { MD_RUN_OFF: '1' } : {};
  const office = await cost.startOffice({ realEngines: !dry, env, seconds: 90 });
  // What the app says, kept to find out why a temp did nothing.
  const logFile = path.join(out, 'app.log');
  const logging = setInterval(() => fs.writeFileSync(logFile, office.log()), 5000);
  try {
    if (dry) fs.symlinkSync(process.execPath, office.at('bin', 'node'));
    const fixture = office.at('shop');
    fs.mkdirSync(fixture);
    makeFixture((...p) => path.join(fixture, ...p), dry ? 2000 : 120_000);
    const node = dry ? process.execPath : 'node';
    const first = await spend(item.id, () => oneTemp(office, fixture, item, { id: item.id, objective: jobText(CASES[item.case].file, node) }));
    save(first);
    if (!item.explain) return;
    const runs = path.join(office.hive, 'runs');
    const [workspace] = fs.existsSync(runs) ? fs.readdirSync(runs) : [];
    if (!workspace) { console.log(`${item.id} left no run to explain`); return; }
    const n = Number(fs.readFileSync(path.join(runs, workspace, 'last'), 'utf8'));
    const id = `explain-${item.engine}`;
    const second = await spend(id, () => oneTemp(office, fixture, item, { id, objective: explainText(n) }));
    save(second);
  } finally {
    clearInterval(logging);
    const left = await cost.closeOffice(office);
    if (left) console.log(`ended ${left} process(es) left behind`);
  }
}

// ── running it, within the budget ───────────────────────────────────────────

class OutOfBudget extends Error {}

(async () => {
  if (opts.scenario === 'levels') {
    await require('./agent-cost-levels.manual.cjs')(opts);
    process.exit();
  }
  assert.equal(opts.scenario, 'replay', '--scenario is replay or levels');
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, 'results.json');
  const results = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { dry, temps: [] };
  assert.equal(results.dry, dry, `${file} is from a ${results.dry ? 'dry' : 'paid'} run`);
  if (!dry) {
    results.versions = Object.fromEntries(['claude', 'codex'].map((name) => [name, execFileSync(name, ['--version'], { encoding: 'utf8' }).trim()]));
  }
  const write = () => { fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(results, null, 2)}\n`); fs.renameSync(`${file}.tmp`, file); };
  const save = (temp) => {
    results.temps = results.temps.filter((t) => t.id !== temp.id).concat(temp);
    write();
    console.log(`${temp.id}: ${temp.result}, ${temp.calls ?? '?'} calls, $${(temp.cost ?? 0).toFixed(3)}, ${temp.seconds} s, named=${temp.named}, suite runs=${temp.suiteRuns}`);
  };
  let started = 0;
  /** Run a temp if it can't pass the budget. One that gives no figures is counted at the estimate. */
  const spend = async (id, run) => {
    const next = cost.nextTemp(results.temps.map((t) => t.cost), budget);
    if (!next.start) throw new OutOfBudget(`not starting ${id}: $${next.spent.toFixed(3)} spent, the next is counted at $${next.estimate.toFixed(3)}, budget $${budget}`);
    started++;
    try {
      const temp = await run();
      return { ...temp, cost: temp.cost ?? next.estimate, costGuessed: temp.cost === null || undefined };
    } catch (error) {
      results.temps.push({ id, failed: error.message.slice(0, 500), cost: next.estimate, costGuessed: true });
      write();
      throw error;
    }
  };

  const done = new Set(results.temps.map((t) => t.id));
  const only = opts.only ? new RegExp(opts.only) : null;
  try {
    for (const item of schedule(Number(opts.rounds))) {
      if (done.has(item.id) || (only && !only.test(item.id))) continue;
      if (started >= maxTemps) break;
      await runItem(item, save, spend);
      await sleep(500);
    }
  } catch (error) {
    if (error instanceof OutOfBudget) console.log(error.message);
    else { console.error(error.stack); process.exitCode = 1; }
  }
  const { spent } = cost.nextTemp(results.temps.map((t) => t.cost), budget);
  console.log(`${results.temps.length} temps, $${spent.toFixed(3)} of $${budget}${dry ? ' (pretend)' : ''}. ${file}`);
  process.exit();
})();
