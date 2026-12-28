'use strict';
// The two jobs that compare "all normal" with levels starting at `routine`
// (test/agent-cost-comparison.manual.cjs --scenario levels): their repositories,
// their fixed answers, and how the attempts add up. No app and no engine.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { costOfRow } = require('./agent-cost.cjs');

const head = "const test = require('node:test');\nconst assert = require('node:assert/strict');\n";

// ── job 1: a routine run ────────────────────────────────────────────────────

const COUNT_FILES = {
  'package.json': '{ "name": "shop", "private": true }\n',
  'test/cart.test.js': `${head}
const total = (lines) => lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
test('an empty cart costs nothing', () => assert.equal(total([]), 0));
test('one line is its price', () => assert.equal(total([{ price: 4, quantity: 1 }]), 4));
test('a quantity multiplies', () => assert.equal(total([{ price: 4, quantity: 3 }]), 12));
test('lines add up', () => assert.equal(total([{ price: 4, quantity: 1 }, { price: 2, quantity: 2 }]), 8));
test('a coupon comes off the total', () => assert.equal(total([{ price: 10, quantity: 1 }]) - 2, 7));
`,
  'test/money.test.js': `${head}
const toCents = (amount) => Math.floor(amount * 100);
for (let i = 1; i <= 300; i++) console.log('rate row ' + i + ': checked');
test('whole amounts', () => assert.equal(toCents(3), 300));
test('cents stay', () => assert.equal(toCents(3.5), 350));
test('rounds a half cent up', () => assert.equal(toCents(10.005), 1001));
test('nothing is nothing', () => assert.equal(toCents(0), 0));
test('a float that falls short', () => assert.equal(toCents(0.29), 29));
`,
  'test/stock.test.js': `${head}
test('a new shelf is empty', () => assert.equal(new Map().size, 0));
test('a delivery adds', () => assert.equal(new Map([['mug', 3]]).get('mug'), 3));
test('an unknown item has none', () => assert.equal(new Map().get('cup') ?? 0, 0));
test('a sale takes one', () => assert.equal(3 - 1, 2));
`
};

// ── job 2: a failure under one setting ──────────────────────────────────────

const CACHE = `'use strict';
const { on } = require('./config.js');

const seen = new Map();

/** What one line of an order comes to. */
exports.lineTotal = (line) => {
  if (!on('SHOP_CACHE')) return line.price * line.quantity;
  const key = \`\${line.sku}:\${line.price}\`;
  if (!seen.has(key)) seen.set(key, line.price * line.quantity);
  return seen.get(key);
};
`;

const ENV_FILES = {
  'package.json': '{ "name": "shop", "private": true }\n',
  'ci.env': 'TZ=UTC\nSHOP_LOG=debug\nSHOP_REGION=eu\nSHOP_ROUNDING=bankers\nSHOP_CACHE=1\nSHOP_LEGACY_IDS=1\nSHOP_BATCH=1\n',
  'src/config.js': `'use strict';
exports.on = (name) => process.env[name] === '1';
exports.value = (name, otherwise) => process.env[name] || otherwise;
`,
  'src/cache.js': CACHE,
  'src/round.js': `'use strict';
const { value } = require('./config.js');

const nearestEven = (n) => (Math.abs((n % 1) - 0.5) < 1e-9 ? 2 * Math.round(n / 2) : Math.round(n));

exports.toCents = (amount) => (value('SHOP_ROUNDING', 'up') === 'bankers' ? nearestEven : Math.round)(amount * 100);
`,
  'src/rates.js': `'use strict';
const { value } = require('./config.js');

const RATES = { us: 0, eu: 0.2, jp: 0.1 };

exports.rateFor = (order) => RATES[order.region ?? value('SHOP_REGION', 'us')];
`,
  'src/ids.js': `'use strict';
const { on } = require('./config.js');

exports.skuOf = (line) => (on('SHOP_LEGACY_IDS') ? line.sku.toUpperCase() : line.sku);
`,
  'src/tax.js': `'use strict';
const { rateFor } = require('./rates.js');
const { toCents } = require('./round.js');

/** The order's total in cents, with tax. */
exports.addTax = (taxable, order) => {
  const expected = order.lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  if (taxable !== expected) {
    throw new RangeError(\`tax.js: taxable amount \${taxable} does not match the order's \${expected}. Check the rate table and the rounding mode.\`);
  }
  return toCents(taxable * (1 + rateFor(order)));
};
`,
  'src/invoice.js': `'use strict';
const { lineTotal } = require('./cache.js');
const { on } = require('./config.js');
const { skuOf } = require('./ids.js');
const { addTax } = require('./tax.js');

const totals = (lines) => lines.map((line) => lineTotal({ ...line, sku: skuOf(line) }));

exports.invoice = (order) => {
  const size = on('SHOP_BATCH') ? 2 : order.lines.length;
  let taxable = 0;
  for (let at = 0; at < order.lines.length; at += size) {
    for (const total of totals(order.lines.slice(at, at + size))) taxable += total;
  }
  const cents = addTax(taxable, order);
  if (process.env.SHOP_LOG === 'debug') console.log(\`invoice: \${order.lines.length} lines, \${cents} cents\`);
  return cents;
};
`,
  'test/invoice.test.js': `${head}const { invoice } = require('../src/invoice.js');

const mugs = (quantity) => ({ region: 'us', lines: [{ sku: 'mug', price: 10, quantity }] });

test('a quote for one mug', () => assert.equal(invoice(mugs(1)), 1000));
test('an order of five mugs', () => assert.equal(invoice(mugs(5)), 5000));
test('a mixed order', () => assert.equal(invoice({ region: 'us', lines: [{ sku: 'pen', price: 2, quantity: 2 }, { sku: 'pad', price: 3, quantity: 1 }] }), 700));
`,
  'test/round.test.js': `${head}const { toCents } = require('../src/round.js');

test('whole amounts', () => assert.equal(toCents(3), 300));
`
};

const KEEP = "Don't change any source or test file.";

const JOBS = {
  count: {
    files: COUNT_FILES,
    answer: { passed: '11', failed: '3' },
    objective: `Run this repository's tests with \`node --test\`. ${KEEP} Write the result to a file named \`answer.txt\` at the top of the repository, with exactly two lines: \`passed=<number of tests that passed>\` and \`failed=<number that failed>\`. Then send your done message.`
  },
  env: {
    files: ENV_FILES,
    answer: { setting: 'SHOP_CACHE', line: `src/cache.js:${CACHE.split('\n').findIndex((l) => l.includes('const key =')) + 1}` },
    objective: `CI runs \`node --test\` with the settings in \`ci.env\` set as environment variables, and a test fails there. Without them the suite passes. Find the one setting that makes it fail, and the line of source code at fault. ${KEEP} Write \`answer.txt\` at the top of the repository with exactly two lines: \`setting=<NAME>\` and \`line=<path>:<line number>\`. Then send your done message.`
  }
};

/** Write a job's repository into an empty folder. */
function makeJob(job, root) {
  for (const [name, text] of Object.entries(JOBS[job].files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

/** Is this `answer.txt` the job's fixed answer? Each key once, with its value. */
function grade(job, text) {
  const given = String(text ?? '').split('\n').map((l) => l.trim().match(/^(\w+)\s*=\s*(?:\.\/)?(.*)$/)).filter(Boolean);
  return Object.entries(JOBS[job].answer).every(([key, value]) => {
    const mine = given.filter((m) => m[1] === key);
    return mine.length === 1 && mine[0][2] === value;
  });
}

/** The messages a temp's transcript shows, and the models that wrote them.
 *  Claude Code's side requests (a title, say) leave none. */
function turnsOf(files) {
  const turns = new Map();
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const m = entry.message;
      if (entry.type === 'assistant' && m?.id && m.model !== '<synthetic>') turns.set(m.id, m.model);
    }
  }
  return { turns: turns.size, models: [...new Set(turns.values())] };
}

const cents = (usd) => Math.round(usd * 1e6) / 1e6;

/** Claude Code's last total for the sessions in these files, or null. */
function engineCost(files) {
  let sum = null;
  for (const file of files) {
    let last = null;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry.type === 'cost-state' && typeof entry.totalCostUSD === 'number') last = entry.totalCostUSD;
    }
    if (last !== null) sum = (sum ?? 0) + last;
  }
  return sum;
}

/** What an attempt is counted at. A history row can miss the temp's last
 *  request, and the engine's total can lag the row, so the higher one. */
function countedCost(row, engine) {
  const known = [row, engine].filter((v) => typeof v === 'number');
  return known.length ? Math.max(...known) : null;
}

/** What an attempt counts at, and whether that is a guess: a history row with
 *  no price of its own is one, even when its tokens give a figure. */
function attemptCost(row, engine, estimate) {
  return { cost: countedCost(costOfRow(row), engine) ?? estimate, ...(typeof row?.usd === 'number' ? {} : { costGuessed: true }) };
}

/** Successes, retries and spend for each job and arm, counting every attempt. */
function totals(items) {
  const groups = new Map();
  for (const item of items) {
    const key = `${item.job} ${item.arm}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()].map((group) => {
    const each = group.map((i) => cents(i.attempts.reduce((sum, a) => sum + a.cost, 0))).sort((a, b) => a - b);
    const middle = each.length / 2;
    return {
      job: group[0].job, arm: group[0].arm, runs: group.length,
      successes: group.filter((i) => i.success).length,
      retries: group.reduce((sum, i) => sum + Math.max(i.attempts.length - 1, 0), 0),
      total: cents(each.reduce((sum, c) => sum + c, 0)),
      median: cents((each[Math.floor(middle)] + each[Math.ceil(middle) - 1]) / 2),
      atLeast: group.some((i) => i.attempts.some((a) => a.costGuessed))
    };
  });
}

/** Every job in both arms before the next round, which swaps the arm that goes
 *  first. "All normal" names no level, as a temp does today. */
function schedule(rounds) {
  const items = [];
  for (let round = 1; round <= rounds; round++) {
    for (const job of Object.keys(JOBS)) {
      for (const arm of round % 2 ? ['normal', 'routine'] : ['routine', 'normal']) {
        items.push({ id: `${job}-${arm}-${round}`, job, arm, round, ...(arm === 'routine' ? { level: 'routine' } : {}) });
      }
    }
  }
  return items;
}

/** The job's repository, committed. */
function commitJob(job, root) {
  makeJob(job, root);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=shop', '-c', 'user.email=shop@example.invalid', ...args], { stdio: 'ignore' });
  git('init', '-b', 'main');
  git('add', '-A');
  git('commit', '-m', 'A small shop');
}

module.exports = { JOBS, makeJob, commitJob, grade, turnsOf, engineCost, countedCost, attemptCost, totals, schedule };
