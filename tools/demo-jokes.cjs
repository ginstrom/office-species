'use strict';
// Every joke in the design's table (section 4), each with its picture, in the
// real app with no live agent. The Bobs are in demo-cast.cjs and the copier is in
// demo-corner.cjs.
//
//   npm run build && node tools/demo-jokes.cjs           in Japanese
//   node tools/demo-jokes.cjs en                         in English
//   node tools/demo-jokes.cjs ja --quiet                 with "Act out the work" off
//
// The pictures go in out/jokes.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office, notices } = require('./demo-office.cjs');

const options = process.argv.slice(2);
const code = options.find((o) => !o.startsWith('--')) ?? 'ja';
const quiet = options.includes('--quiet');
const text = words(code);
const OUT = path.join(ROOT, 'out', 'jokes', quiet ? `${code}-quiet` : code);
const { cast } = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8'));
const T = code === 'ja'
  ? { ask: '月曜までに全部', a: '週報を書く', b: '議事録を直す', done: 'できました', result: '週報と議事録、どちらもそろっています。', card: '新しいコピー機を買う', q: 'コピー機を買い替えてもいいですか。\n\n金額は**未定**です。', reply: 'はい、一台だけなら' }
  : { ask: 'All of it, by Monday', a: 'Write the weekly report', b: 'Fix the minutes', done: 'Done', result: 'The weekly report and the minutes are both ready.', card: 'Buy a new copier', q: 'Can we replace the copier?\n\nThe price is **not settled**.', reply: 'Yes, but only one' };

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const o = await office({
    code, out: OUT, workers: ['pig', 'gibbon', 'kangaroo', 'frog'], config: { sound: { on: false }, ...(quiet ? { quietJobs: true } : {}) },
    watch: notices, onPage: 'Date.prototype.getDay = () => 1; true'
  });
  const has = (selector) => o.run(`!!document.querySelector(${JSON.stringify(selector)})`);
  const tab = (name) => o.until(`the ${name} tab`, () => o.press(name));
  try {
    await o.hook('pig', 'PreToolUse', { tool_name: 'Read', tool_input: {} });
    await sleep(9000);
    await o.shot('monday-and-the-pig-downstairs');

    // The bear walks over. All the memos are out before he's at the first desk.
    await o.hook('god', 'UserPromptSubmit', { prompt: T.ask });
    o.mail('god', { to: 'gibbon', act: 'request', subject: T.a, job: 'job-1' });
    o.mail('god', { to: 'frog', act: 'request', subject: T.b, job: 'job-1' });
    await o.reaches('job-1', 'assigned', 2);
    for (const id of ['gibbon', 'frog']) await o.wake(id);
    await sleep(4000);
    for (let i = 0; i < 7; i++) { await o.shot('bear-on-his-rounds'); await sleep(900); }
    await o.reaches('job-1', 'taken', 2);
    await sleep(3500);

    // A TPS report, and its cover sheet.
    o.mail('gibbon', { to: 'god', act: 'done', subject: T.done });
    await o.reaches('job-1', 'finished');
    await sleep(quiet ? 100 : 3300);
    for (let i = 0; i < 3; i++) { await o.shot('report-on-its-way'); await sleep(200); }
    o.mail('frog', { to: 'god', act: 'done', subject: T.done });
    await o.reaches('job-1', 'finished', 2);
    o.mail('god', { to: 'human', act: 'done', job: 'job-1', subject: T.result });
    await o.reaches('job-1', 'delivered');
    await tab(text.commandCenter.tabs.jobs);
    await o.until('the report', () => has('.cth-sign-report'));
    await sleep(quiet ? 500 : 8500);
    await o.shot('report-filed');

    // 稟議, and the hanko.
    const ledger = path.join(o.root, 'tasks.json');
    fs.writeFileSync(ledger, JSON.stringify({ version: 1, tasks: [{ id: 'copier', title: T.card, status: 'blocked', assignee: 'kangaroo', humanQA: [{ q: T.q, askedAt: new Date().toISOString() }] }] }));
    await tab(text.commandCenter.tabs.human);
    await o.until('the question', () => has('.cth-sign-ringi'));
    await o.shot('ringi');
    await o.run(`(() => { const box = document.querySelector('.cth-sign-ringi').parentElement.parentElement.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(T.reply)}); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await o.until('the answer to go', () => o.press(text.askMe.respond));
    if (quiet) { await sleep(700); assert.equal(await has('.cth-sign-hanko'), false, 'a stamp, with the show off'); }
    else { await o.until('the stamp', () => has('.cth-sign-hanko')); await sleep(250); await o.shot('ringi-stamped'); }
    assert.equal(JSON.parse(fs.readFileSync(ledger, 'utf8')).tasks[0].humanQA[0].a, T.reply);

    for (const name of ['meetings', 'smiling', 'collating', 'escalating', 'stapling', 'apologizing', 'lunch']) {
      fs.mkdirSync(o.at('.claude', 'skills', name), { recursive: true });
      fs.writeFileSync(o.at('.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n`);
    }
    await tab(text.commandCenter.tabs.skills);
    await o.until('the badges', () => has('.cth-sign-badges'));
    await sleep(500);
    await o.shot('badges');

    await o.run(`document.querySelector('[data-agent-strip-card="${cast.frog.name}"]').click()`);
    // This row writes some languages in capitals.
    await o.until('the traces tab', async () => await o.press(text.sidebar.traces) || o.press(text.sidebar.traces.toUpperCase()));
    fs.writeFileSync(o.at('notice.json'), JSON.stringify(['telemetry:event', { kind: 'usage', sample: { agentId: 'frog', sessionId: 'demo', ts: Date.now(), input: 5200, output: 900, cacheRead: 41000, cacheCreation: 800, model: '', usd: 0.1237 } }]));
    await o.until('the fraction', () => has('.cth-sign-fraction'));
    await o.shot('fraction');

    // Three hours on, with nothing to do.
    await o.run('(() => { const now = Date.now; Date.now = () => now() + 3 * 3600e3; return true; })()');
    await sleep(22000);   // up to 10 s to notice, and then the walk
    await o.shot('basement');
    console.log(`${code}${quiet ? ' quiet' : ''}: every joke has its picture\n${OUT}`);
  } catch (e) { await o.shot('where-it-stopped'); throw e; } finally { await o.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
