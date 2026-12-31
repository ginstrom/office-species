'use strict';
// The second paid comparison (cost-14, A15): "all normal" against levels that
// start at `routine`, on Claude Code, for the two jobs in
// tools/agent-cost-levels.cjs. `allowed` stays `normal`, so a question about
// `hard` ends a job unsuccessfully. Run by hand, never by CI:
//
//   npm run build
//   node test/agent-cost-comparison.manual.cjs --scenario levels --budget 1.25 --rounds 2 --dry-run
//   node test/agent-cost-comparison.manual.cjs --scenario levels --budget 2.85 --rounds 2 --max-temps 2
//
// --max-temps here counts jobs, each with every attempt it needs.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep } = require('../tools/app-driver.cjs');
const cost = require('../tools/agent-cost.cjs');
const levels = require('../tools/agent-cost-levels.cjs');

/** For the whole job: the app gives a later attempt what's left. */
const TOKEN_CAP = 2_000_000;
/** What a stand-in attempt is counted at. */
const DRY_USD = { normal: 0.3, routine: 0.05 };

/** What each stand-in does, by job ID: one entry for each attempt. */
const STAND_INS = {
  'count-normal-1': [{ stuck: true }],                            // asks about `hard`
  'count-routine-1': [{ stuck: true }, { answer: 'right' }],      // climbs
  'env-normal-1': [{ answer: 'right', unknownPrice: true }],
  'env-routine-1': [{ answer: 'wrong' }]
};
const EXPECTED = { 'count-normal-1': ['needs a person', 1], 'count-routine-1': ['right', 2], 'env-normal-1': ['right', 1], 'env-routine-1': ['wrong answer', 1] };

const attemptName = (id, n) => (n ? `${id}-a${n + 1}` : id);

function standIns(office, item) {
  (STAND_INS[item.id] ?? []).forEach((plan, n) => {
    const workerId = `worker-${attemptName(item.id, n)}`;
    const right = Object.entries(levels.JOBS[item.job].answer).map(([k, v]) => `${k}=${v}`).join('\\n');
    const answer = plan.answer ? `printf '${plan.answer === 'right' ? right : 'passed=1\\nfailed=0'}\\n' > answer.txt\n` : '';
    const done = JSON.stringify({ to: 'god', act: 'done', subject: 'done', body: `stand-in ${workerId}`, ...(plan.stuck ? { stuck: true } : {}) });
    fs.writeFileSync(office.at(`command-${workerId}`), `#!/bin/sh
sleep 3
${answer}printf '%s' '${done}' > "$AGENT_DIR/outbox/done.json.tmp" && mv "$AGENT_DIR/outbox/done.json.tmp" "$AGENT_DIR/outbox/done.json"
`, { mode: 0o755 });
  });
}

const readJson = (file, otherwise) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return otherwise; } };
const historyRows = (office) => {
  try {
    return fs.readFileSync(office.at('user', 'data', 'worker-history.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch { return []; }
};

/** `answer.txt` as the attempt left it: in its kept folder, or committed on its branch. */
function answerOf(attempt, fixture) {
  if (!attempt) return null;
  if (attempt.folder) {
    try { return fs.readFileSync(path.join(attempt.folder, 'answer.txt'), 'utf8'); } catch { /* look on the branch */ }
  }
  for (const branch of String(attempt.branch ?? '').split(', ').filter(Boolean)) {
    try { return execFileSync('git', ['-C', fixture, 'show', `${branch}:answer.txt`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* not there */ }
  }
  return null;
}

/** Ask for one job, and wait until the app has ended it or is asking a person. */
async function runJob(office, item, fixture, { dry, seconds }) {
  const ids = [0, 1, 2].map((n) => attemptName(item.id, n));
  const untrusted = new Set(dry ? [] : ids.map((id) => `worker-${id}`));
  for (const workerId of untrusted) {
    await office.run(`(() => { const id = ${JSON.stringify(workerId)}; window.screens ??= {}; window.screens[id] = ''; window.cth.onPtyData(id, (d) => { window.screens[id] = (window.screens[id] + d).slice(-20000); }); })()`);
  }
  const queue = path.join(office.hive, 'spawn-requests');
  const file = path.join(queue, `${item.id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({
    id: item.id, name: item.id, tokenCap: TOKEN_CAP, provider: 'claude', cwd: fixture,
    objective: levels.JOBS[item.job].objective, ...(item.level ? { level: item.level } : {})
  }));
  fs.renameSync(`${file}.tmp`, file);
  let attempts = 0;
  let end = Date.now() + seconds * 1000;
  let stopped = null;
  for (;;) {
    const chain = readJson(office.at('user', 'data', 'levels.json'), {}).chains?.find((c) => c.id === item.id);
    if (chain && (chain.state === 'ended' || chain.state === 'asking') && chain.attempts.every((a) => a.settled)) return { chain, stopped };
    if (fs.existsSync(path.join(queue, '.failed', `${item.id}.json`))) throw new Error(`${item.id} didn't start: ${office.log().slice(-600)}`);
    if (office.app.exitCode !== null) throw new Error(`the app quit with code ${office.app.exitCode}`);
    if (chain && chain.attempts.length !== attempts) { attempts = chain.attempts.length; end = Date.now() + seconds * 1000; }
    if (Date.now() > end) {
      if (stopped) throw new Error(`${item.id} didn't end: ${office.log().slice(-600)}`);
      const workerId = `worker-${chain ? chain.attempts.at(-1).id : item.id}`;
      const screen = dry ? '' : await office.run(`(window.screens?.[${JSON.stringify(workerId)}] ?? '').replace(/\\x1b\\[[0-9;?]*[a-zA-Z]/g, ' ').slice(-3000)`).catch(() => '');
      stopped = { workerId, screen };
      console.log(`${workerId} is past ${seconds} s, stopping it`);
      await office.run(`window.cth.stopWorker(${JSON.stringify(workerId)})`).catch(() => {});
      end = Date.now() + 60_000;
    }
    for (const workerId of untrusted) {
      if (await cost.answerTrust(office, workerId)) untrusted.delete(workerId);
    }
    await sleep(1000);
  }
}

module.exports = async function compareLevels(opts) {
  const dry = opts['dry-run'];
  const budget = Number(opts.budget);
  const out = path.resolve(opts.out ?? path.join(ROOT, 'out', dry ? 'levels-compare-dry' : 'levels-compare'));
  const maxItems = Number(opts['max-temps'] ?? Infinity);
  const only = opts.only ? new RegExp(opts.only) : null;
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, 'results.json');
  if (dry) fs.rmSync(file, { force: true });
  const results = readJson(file, { dry, items: [] });
  assert.equal(results.dry, dry, `${file} is from a ${results.dry ? 'dry' : 'paid'} run`);
  if (!dry) {
    results.claude = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim();
    results.commit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  }
  const write = () => { fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(results, null, 2)}\n`); fs.renameSync(`${file}.tmp`, file); };
  const spentSoFar = () => results.items.flatMap((i) => i.attempts.map((a) => a.cost));
  let started = 0;
  let stoppedForBudget = null;

  for (const item of levels.schedule(Number(opts.rounds))) {
    if (results.items.some((i) => i.id === item.id) || (only && !only.test(item.id))) continue;
    if (started >= maxItems) break;
    const next = cost.nextTemp(spentSoFar(), budget);
    if (!next.start) {
      stoppedForBudget = `not starting ${item.id}: $${next.spent.toFixed(3)} spent, the next attempt is counted at $${next.estimate.toFixed(3)}, budget $${budget}`;
      console.log(stoppedForBudget);
      break;
    }
    started++;
    const record = { id: item.id, job: item.job, arm: item.arm, round: item.round, date: new Date().toISOString(), attempts: [] };
    const office = await cost.startOffice({ realEngines: !dry, seconds: 90 });
    const logFile = path.join(out, `app-${item.id}.log`);
    const logging = setInterval(() => fs.writeFileSync(logFile, office.log()), 5000);
    try {
      const fixture = office.at('shop');
      fs.mkdirSync(fixture);
      fs.mkdirSync(path.join(fixture, '.claude'));
      // As the replay: not your own CLAUDE.md, and no animation that keeps a terminal from looking idle.
      fs.writeFileSync(path.join(fixture, '.claude', 'settings.json'), JSON.stringify({
        claudeMdExcludes: [path.join(require('node:os').homedir(), '.claude', 'CLAUDE.md')],
        enabledPlugins: { 'cc-plugin-buddy@builtin': false }, prefersReducedMotion: true
      }));
      levels.commitJob(item.job, fixture);
      if (dry) standIns(office, item);
      const { chain, stopped } = await runJob(office, item, fixture, { dry, seconds: dry ? 90 : 420 });
      const rows = historyRows(office);
      for (const [n, attempt] of chain.attempts.entries()) {
        const workerId = `worker-${attempt.id}`;
        const row = rows.find((r) => r.workerId === workerId) ?? {};
        // The first attempt's ID is the start of the later ones'.
        const later = `${workerId.replace(/[^A-Za-z0-9]/g, '-')}-a`;
        const files = dry ? [] : cost.transcripts(office, 'claude', workerId).filter((f) => !f.includes(later));
        const { turns, models } = levels.turnsOf(files);
        const engineUsd = levels.engineCost(files);
        const pretend = STAND_INS[item.id]?.[n]?.unknownPrice ? {} : { usd: DRY_USD[attempt.level] };
        const counted = levels.attemptCost(dry ? pretend : row, engineUsd, next.estimate);
        record.attempts.push({
          id: attempt.id, level: row.level ?? attempt.level, model: row.modelUsed ?? attempt.model ?? null, effort: row.effortUsed ?? attempt.effort ?? null,
          result: row.result ?? attempt.result, stuck: row.stuck === true, chain: row.chain, attempt: row.attempt,
          calls: row.calls ?? null, turns: dry ? null : turns, sideRequests: dry || row.calls === undefined ? null : row.calls - turns, models,
          tokens: row.tokens ?? null, usd: row.usd ?? null, engineUsd, usdFrom: row.usdFrom ?? null,
          ...counted,
          answer: answerOf(attempt, fixture), done: String(row.finalResponse ?? '').slice(0, 1500), transcripts: files
        });
      }
      const last = chain.attempts.at(-1);
      const answer = record.attempts.at(-1).answer;
      record.state = chain.state;
      record.reason = chain.reason;
      record.next = chain.next?.level;
      record.stoppedByScript = stopped ?? undefined;
      record.outcome = chain.state === 'asking' ? 'needs a person'
        : last.result !== 'done' ? `no done: ${last.result}`
          : last.stuck ? 'stuck' : answer === null ? 'no answer file' : levels.grade(item.job, answer) ? 'right' : 'wrong answer';
      record.success = record.outcome === 'right';
    } catch (error) {
      // Whatever it used is unknown, so it counts as one more attempt at the estimate.
      record.failed = error.message.slice(0, 800);
      record.outcome = 'harness failure';
      record.success = false;
      record.attempts.push({ id: item.id, cost: next.estimate, costGuessed: true });
      console.error(error.stack);
      process.exitCode = 1;
    } finally {
      clearInterval(logging);
      fs.writeFileSync(logFile, office.log());
      results.items.push(record);
      write();
      const left = await cost.closeOffice(office);
      if (left) console.log(`ended ${left} process(es) left behind`);
    }
    for (const a of record.attempts) console.log(`  ${a.id}: ${a.level} ${a.model} ${a.result}${a.stuck ? ' stuck' : ''}, ${a.calls} calls, ${a.turns} turns, $${a.cost.toFixed(4)}${a.costGuessed ? ' (guessed)' : ''}`);
    console.log(`${item.id}: ${record.outcome}${record.reason ? ` (${record.reason})` : ''}`);
    if (record.failed) break;
  }

  for (const t of levels.totals(results.items)) console.log(`${t.job} ${t.arm}: ${t.successes}/${t.runs} right, ${t.retries} retries, ${t.atLeast ? 'at least ' : ''}$${t.total.toFixed(4)}, median $${t.median.toFixed(4)}`);
  const { spent } = cost.nextTemp(spentSoFar(), budget);
  console.log(`${results.items.length} jobs, $${spent.toFixed(3)} of $${budget}${dry ? ' (pretend)' : ''}. ${file}`);

  if (dry) {
    for (const [id, [outcome, attempts]] of Object.entries(EXPECTED)) {
      const item = results.items.find((i) => i.id === id);
      assert.deepEqual([item?.outcome, item?.attempts.length], [outcome, attempts], `${id}: ${item?.failed ?? item?.reason ?? ''}`);
    }
    assert.ok(levels.totals(results.items).some((t) => t.atLeast), 'no unknown price');
    assert.match(stoppedForBudget ?? '', /not starting count-routine-2/, 'run it with --budget 1.25 --rounds 2');
    console.log('dry run: a climb, a wrong answer, a question at hard, an unknown price and a stop at the budget, as expected');
  }
};
