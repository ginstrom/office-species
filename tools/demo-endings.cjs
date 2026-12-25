'use strict';
// Every way a job can end or stop, in the real app with no live agent: one job by
// itself, two that finish together, one that can't be done, one you close, one
// that's stuck, one with a question, and a restart.
//
//   npm run build && node tools/demo-endings.cjs         in Japanese
//   node tools/demo-endings.cjs en                       in English
//   node tools/demo-endings.cjs ja --quiet               with "Act out the work" off
//   node tools/demo-endings.cjs ja --still               with motion reduced
//
// Fails if a finale is missing, repeated or played for anything but success, if a
// card is wrong, or if any of it takes the focus. The pictures go in out/endings.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');

const options = process.argv.slice(2);
const code = options.find((o) => !o.startsWith('--')) ?? 'ja';
const quiet = options.includes('--quiet');
const still = options.includes('--still');
const text = words(code);
const card = text.jobs.card;
const OUT = path.join(ROOT, 'out', 'endings', [code, quiet && 'quiet', still && 'still'].filter(Boolean).join('-'));
const T = code === 'ja'
  ? { one: '月次の売上レポートを作って', a: '売上を集計する', b: '表紙を付ける', oneDone: '先月より4%増でした。表紙も付いています。', two: 'ログインページの不具合を直して', twoDone: 'ログインできるようになりました', three: 'リリースノートを書いて', threeDone: 'リリースノートができました', four: '去年の議事録を全部探して', fourWhy: '去年の分は、サーバーの移行で消えていました', five: '名刺のデザインを変えて', six: '新しいコピー機を選んで', card: '候補を比べる', q: '予算はいくらまでですか' }
  : { one: 'Make the monthly sales report', a: 'Add up the sales', b: 'Put the cover sheet on', oneDone: 'Sales are up 4% on last month. The cover sheet is on.', two: 'Fix the login page', twoDone: 'Logging in works again', three: 'Write the release notes', threeDone: 'The release notes are ready', four: 'Find all of last year’s minutes', fourWhy: 'Last year’s were lost when the server moved', five: 'Redesign the business cards', six: 'Pick a new copier', card: 'Compare the candidates', q: 'What’s the budget?' };

/** Instead of opening Finder, write down what would have been shown. */
const shown = (at) => `require('electron').app.whenReady().then(() => setTimeout(() => { const { ipcMain } = require('electron'); ipcMain.removeHandler('fs:revealPath'); ipcMain.handle('fs:revealPath', (_e, p) => { require('node:fs').writeFileSync(${JSON.stringify(at('revealed'))}, p); return { ok: true }; }); }, 3000));`;
const WATCH = `(() => { window.finales = []; window.fanfares = 0; const seen = new WeakSet(); new MutationObserver(() => { for (const e of document.querySelectorAll('.cth-finale')) if (!seen.has(e)) { seen.add(e); window.finales.push([...e.querySelectorAll('.cth-finale-title')].map((x) => x.textContent)); } }).observe(document.body, { childList: true, subtree: true }); })()`;
const setup = { code, out: OUT, still, watch: shown, onPage: WATCH, workers: ['pig', 'frog', 'kangaroo'], config: { quietJobs: quiet, sound: { on: false } } };

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let o = await office(setup);
  const has = (selector) => o.run(`!!document.querySelector(${JSON.stringify(selector)})`);
  const finales = () => o.run('window.finales');
  const results = () => o.run(`(() => { const e = document.querySelector('.cth-results'); return e && { job: e.dataset.results, kind: e.dataset.kind, text: e.textContent }; })()`);
  const comes = (job, kind) => o.until(`${job}'s ${kind} card`, async () => { const r = await results(); return r?.job === job && r.kind === kind && r; });
  const close = () => o.run(`document.querySelector('.cth-results header button').click()`);
  const give = async (id, who, subject, count = 1) => { o.mail('god', { to: who, act: 'request', subject, job: id }); await o.reaches(id, 'assigned', count); };
  const works = async (id, whos) => {
    for (const who of whos) await o.wake(who);
    await o.reaches(id, 'taken', whos.length);
    for (const who of whos) o.mail(who, { to: 'god', act: 'done', subject: 'ok' });
    await o.reaches(id, 'finished', whos.length);
  };
  const ask = async (words) => { await o.hook('god', 'UserPromptSubmit', { prompt: words }); await o.hook('god', 'Stop'); };
  const end = (job, act, subject, more = {}) => o.mail('god', { to: 'human', act, job, subject, ...more });
  const typing = `[...document.querySelectorAll('textarea')].find((e) => e.placeholder && e.offsetParent && !e.closest('.xterm'))`;
  const celebrated = quiet ? [] : [[T.one]];
  try {
    await o.run(`${typing}.focus()`);
    // By itself.
    const report = o.at('office', 'report.md');
    fs.writeFileSync(report, '#');
    await ask(T.one);
    await give('job-1', 'pig', T.a);
    await give('job-1', 'kangaroo', T.b, 2);
    await works('job-1', ['pig', 'kangaroo']);
    end('job-1', 'done', T.oneDone, { link: report });
    end('job-1', 'done', T.oneDone);
    if (!quiet) {
      await o.until('the finale', () => has('.cth-finale'));
      await sleep(1500); await o.shot('finale');
      assert.equal((await results()), null, 'the card came too early');
    }
    const first = await comes('job-1', 'delivered');
    for (const wanted of [T.one, T.a, T.b, T.oneDone]) assert.ok(first.text.includes(wanted), `the card doesn't say ${wanted}`);
    await sleep(400); await o.shot('results');
    assert.equal(await o.run(`document.activeElement === ${typing}`), true, 'the text box lost its focus');
    await o.press(card.showFile);
    await o.until('the file', async () => fs.existsSync(o.at('revealed')));
    assert.equal(fs.readFileSync(o.at('revealed'), 'utf8'), report);
    await close();
    assert.deepEqual(await finales(), celebrated);

    // Can't be done, closed by you, stuck, and a question: no finale for any.
    await ask(T.four);
    await give('job-2', 'frog', T.four);
    end('job-2', 'refuse', T.fourWhy);
    assert.ok((await comes('job-2', 'failed')).text.includes(T.fourWhy));
    await sleep(300); await o.shot('failed');
    await close();
    await ask(T.five);
    await give('job-3', 'frog', T.five);
    await o.run('window.cth.jobsDismiss("job-3")');
    const frog = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8')).cast.frog.name;
    assert.ok((await comes('job-3', 'dismissed')).text.includes(card.next.stillWorking.replace('{{who}}', frog)), 'the frog still has it in his mail');
    await sleep(300); await o.shot('canceled');
    await close();
    await ask(T.six);
    const board = path.join(o.root, 'tasks.json');
    const put = (more) => fs.writeFileSync(board, JSON.stringify({ version: 1, tasks: [{ id: 'copier', title: T.card, assignee: 'kangaroo', job: 'job-4', ...more }] }));
    put({ status: 'blocked' });
    await comes('job-4', 'blocked');
    await sleep(300); await o.shot('blocked');
    put({ status: 'blocked', humanQA: [{ q: T.q, askedAt: new Date().toISOString() }] });
    await comes('job-4', 'question');
    await sleep(300); await o.shot('question');
    await o.press(card.answer);
    await o.until('the question to open', () => o.run(`document.body.textContent.includes(${JSON.stringify(T.q)})`));
    put({ status: 'doing', humanQA: [{ q: T.q, askedAt: new Date().toISOString(), a: '100', answeredAt: new Date().toISOString() }] });
    await o.until('the card to go', async () => !(await has('.cth-results')));
    assert.deepEqual(await finales(), celebrated, 'something else was celebrated');

    // Two together, skipped, after the first finale has worn off.
    await ask(T.two); await ask(T.three);
    await give('job-5', 'pig', T.two); await give('job-6', 'frog', T.three);
    await works('job-5', ['pig']); await works('job-6', ['frog']);
    if (!quiet) await sleep(9000);
    end('job-5', 'done', T.twoDone); end('job-6', 'done', T.threeDone);
    await o.reaches('job-5', 'delivered'); await o.reaches('job-6', 'delivered');
    if (!quiet) {
      await o.until('the second finale', () => has('.cth-finale'));
      await sleep(900); await o.shot('two-together');
      assert.ok(await o.press(text.jobs.skip), 'it can\'t be skipped');
      await sleep(300);
      assert.equal(await has('.cth-finale'), false, 'skipping didn\'t end it');
      const all = await finales();
      assert.equal(all.length, 2, 'two jobs had more than one finale between them');
      assert.deepEqual([...all[1]].sort(), [T.two, T.three].sort());
    }
    await o.until('a card', () => has('.cth-results'));
    await o.shot('two-cards');
    const one = (await results()).job;
    await o.press(card.more_one.replace('{{count}}', '1'));
    await sleep(200);
    assert.deepEqual([one, (await results()).job].sort(), ['job-5', 'job-6']);

    // A restart brings nothing back, and the history has it all.
    assert.deepEqual(o.errors, []);
    const before = o.jobs();
    const home = o.at();
    await o.close(true);
    o = await office({ ...setup, home });
    await sleep(5000);
    assert.deepEqual(await finales(), [], 'the restart celebrated something old');
    assert.equal(await has('.cth-results'), false);
    // The kangaroo hadn't finished, so its job waits for you.
    const [waits] = o.jobs().filter((j) => j.stopped);
    assert.deepEqual([waits.id, waits.stopped, waits.events.at(-1).kind], ['job-4', ['kangaroo'], 'stopped']);
    assert.deepEqual(o.jobs().filter((j) => j !== waits && j.id !== 'job-4'), before.filter((j) => j.id !== 'job-4'));
    await o.press(text.commandCenter.tabs.jobs);
    await o.until('the history', () => o.run(`[${[T.oneDone, T.fourWhy, card.showFile].map((s) => JSON.stringify(s)).join()}].every((s) => document.querySelector('[data-job="job-1"]').parentElement.textContent.includes(s))`));
    await o.shot('after-a-restart');
    assert.deepEqual(o.errors, []);
    console.log(`Every ending (${path.basename(OUT)}). Pictures: ${OUT}`);
  } catch (error) {
    await o.shot('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${o.log().slice(-1500)}`);
    process.exitCode = 1;
  }
  await o.close();
  process.exit();
})();
