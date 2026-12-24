'use strict';
// Two jobs from start to finish in the real app, with no live agent: this script
// plays the bear, the pig and the frog, through the same hooks and mail they'd use.
//
//   npm run build && node tools/demo-jobs.cjs            in Japanese
//   node tools/demo-jobs.cjs en                          in English
//   node tools/demo-jobs.cjs ja --quiet                  with nothing acted out
//   node tools/demo-jobs.cjs ja --still                  with motion reduced
//   node tools/demo-jobs.cjs ja --temp                   a temp, who leaves once done
//   node tools/demo-jobs.cjs ja --direct                 asked directly, and finished out of sight
//
// One worker has to try again, one says "done" twice, and the app is killed and
// started again before the bear delivers. Fails if a job loses any history, has
// more than one result, or anybody celebrates early or twice. The pictures go in
// out/demo.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { ROOT, launch, sleep, words } = require('./app-driver.cjs');
const loadTs = require('../test/load-ts.cjs');

const { inboxNudgeText } = loadTs('src/shared/hiveNudge.ts');
const { shortHookSockPath, hookSockTooLong } = loadTs('src/core/hookSockPlace.ts');
const options = process.argv.slice(2);
const code = options.find((o) => !o.startsWith('--')) ?? 'ja';
const quiet = options.includes('--quiet');
const still = options.includes('--still');
const temp = options.includes('--temp');
const direct = options.includes('--direct');
const text = words(code);
const cast = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8')).cast;
const OUT = path.join(ROOT, 'out', 'demo', [code, quiet && 'quiet', still && 'still', temp && 'temp', direct && 'direct'].filter(Boolean).join('-'));
const LINES = code === 'ja'
  ? { login: 'ログインページの不具合を直して', form: 'ログインフォームを直す', notes: 'リリースノートを書いて', draft: '下書きを作る', again: 'Safariでまだ動かない', fixed: '直しました', written: '書きました', loginDone: 'ログインできるようになりました', notesDone: 'リリースノートができました' }
  : { login: 'Fix the login page', form: 'Fix the login form', notes: 'Write the release notes', draft: 'Draft the notes', again: 'It still fails in Safari', fixed: 'Fixed', written: 'Written', loginDone: 'Logging in works again', notesDone: 'The release notes are ready' };
const WORKERS = { pig: '#f8bcb8', frog: '#9ccf72' };

/** Start the app, and return the parts an agent would play. */
async function office(home) {
  const ui = await launch({
    home, seconds: 100,
    // Loaded in the main process: minimises the window while a file is there.
    watch: (at) => `let down = false;
      setInterval(() => {
        const want = require('node:fs').existsSync(${JSON.stringify(at('minimised'))});
        if (want === down) return;
        down = want;
        for (const w of require('electron').BrowserWindow.getAllWindows()) w[want ? 'minimize' : 'restore']();
      }, 200).unref();`,
    config: home ? null : (at) => {
      const agents = Object.keys(WORKERS).map((id) => ({ id, name: cast[id].name, character: id, accent: 'mint', description: '', project: 'office', tmuxTarget: '', cwd: at('office'), status: 'idle', action: '', progress: 0, currentStation: 'desk', ptyId: `pty-${id}`, command: 'claude', provider: 'claude' }));
      fs.writeFileSync(at('office', 'roster.json'), JSON.stringify({ version: 1, savedAt: '', agents, archived: [], restorable: [], queues: {}, selectedId: null }));
      return { onboardingComplete: true, harnessHome: at('office'), language: code, quietJobs: quiet };
    }
  });
  const { at, run, send, until } = ui;
  const root = at('office', 'hive');
  const own = path.join(root, 'hooks.sock');
  const sock = hookSockTooLong(own) ? shortHookSockPath(root) : own;
  /** What an agent's CLI tells the app. */
  const hook = (id, event, more = {}) => new Promise((resolve, reject) => {
    let answer = '';
    const c = net.createConnection(sock, () => c.write(`${JSON.stringify({ hook_event_name: event, agent_id: id, session_id: `demo-${id}`, cwd: at('office'), ...more })}\n`));
    c.on('data', (d) => { answer += d; }).on('end', () => resolve(answer)).on('error', reject);
  });
  let n = 0;
  const mail = (id, message) => {
    const file = path.join(root, 'agents', id, 'outbox', `${Date.now()}-${++n}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(message));
    fs.renameSync(`${file}.tmp`, file);
  };
  const jobs = () => JSON.parse(fs.readFileSync(path.join(root, 'jobs.json'), 'utf8')).jobs;
  const kinds = (id) => jobs().find((j) => j.id === id)?.events.map((e) => e.kind) ?? [];
  const reaches = (id, kind, times = 1) => until(`${id} to have ${times} ${kind}`, async () => kinds(id).filter((k) => k === kind).length >= times);
  /** Read the mail in an inbox, as a wake does. */
  const wake = async (id) => {
    const inbox = path.join(root, 'agents', id, 'inbox');
    const letters = await until(`${id}'s mail`, async () => {
      const all = fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(inbox, f), 'utf8')));
      return all.length && all;
    });
    await hook(id, 'UserPromptSubmit', { prompt: inboxNudgeText(letters, inbox, {}) });
    fs.mkdirSync(path.join(inbox, '.done'), { recursive: true });
    for (const f of fs.readdirSync(inbox).filter((f) => f.endsWith('.json'))) fs.renameSync(path.join(inbox, f), path.join(inbox, '.done', f));
    return letters;
  };

  if (still) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await until('the office picker', () => ui.press(text.hivePicker.open));
  await until('the office floor', () => run("[...document.querySelectorAll('canvas')].some((c) => c.width > 200 && c.height > 100)"));
  await until('the bear', async () => fs.existsSync(path.join(root, 'agents', 'god', 'outbox')) && fs.existsSync(sock));
  for (const id of Object.keys(WORKERS)) {
    const started = await run(`window.cth.spawnPty(${JSON.stringify({ id: `pty-${id}`, cwd: at('office'), command: 'claude', provider: 'claude', args: [], cols: 100, rows: 30, hive: { id, name: cast[id].name, provider: 'claude', cwd: at('office') } })}).then((r) => r.ok || r.error)`);
    assert.equal(started, true, `${id} didn't start: ${started}`);
  }
  for (const id of ['god', ...Object.keys(WORKERS)]) await hook(id, 'SessionStart', { source: 'startup' });
  // Keep what each cut-in said, since they don't stay.
  await run(`(() => { window.cutIns = []; const seen = new WeakSet(); new MutationObserver(() => { for (const e of document.querySelectorAll('.cth-cutin')) if (!seen.has(e)) { seen.add(e); window.cutIns.push([e.dataset.kind, e.querySelector('.cth-cutin-who').textContent, e.querySelector('.cth-cutin-task').textContent].join(' | ')); } }).observe(document.body, { childList: true, subtree: true }); })()`);
  let shots = fs.readdirSync(OUT).length;
  const shot = (name) => ui.picture(path.join(OUT, `${String(++shots).padStart(2, '0')}-${name}.png`));
  return { ...ui, hook, mail, wake, root, jobs, kinds, reaches, shot, cutIns: () => run('window.cutIns') };
}

const seen = (lines) => (quiet ? [] : lines);

async function first(o) {
  const typing = `[...document.querySelectorAll('textarea')].find((e) => e.placeholder && e.offsetParent && !e.closest('.xterm'))`;
  await o.run(`${typing}?.focus()`);
  await sleep(4000); // let everyone sit down

  await o.hook('god', 'UserPromptSubmit', { prompt: LINES.login });
  o.mail('god', { to: 'pig', act: 'request', subject: LINES.form, job: 'job-1' });
  await o.reaches('job-1', 'assigned');
  await sleep(700); await o.shot('bear-hands-out');
  await o.hook('god', 'Stop');
  await o.hook('god', 'UserPromptSubmit', { prompt: LINES.notes });
  o.mail('god', { to: 'frog', act: 'request', subject: LINES.draft, job: 'job-2' });
  await o.reaches('job-2', 'assigned');
  await o.hook('god', 'Stop');
  await sleep(3000);
  const [asked] = await o.wake('pig');
  await sleep(700); await o.shot('pig-takes-it');
  await o.wake('frog');
  await sleep(3500);

  // The first try isn't good enough.
  o.mail('pig', { to: 'god', act: 'done', subject: LINES.fixed });
  await o.reaches('job-1', 'finished');
  await sleep(900); await o.shot('pig-finishes');
  o.mail('god', { to: 'pig', act: 'request', subject: LINES.again, job: 'job-1', conversation: asked.conversation });
  await o.reaches('job-1', 'retried');
  await o.wake('pig');
  await o.reaches('job-1', 'taken', 2);
  await sleep(3000);
  for (const [who, subject] of [['pig', LINES.fixed], ['pig', LINES.fixed], ['frog', LINES.written]]) o.mail(who, { to: 'god', act: 'done', subject });
  await o.reaches('job-1', 'finished', 2);
  await o.reaches('job-2', 'finished');
  await sleep(1000); await o.shot('two-finish-together');
  assert.equal(await o.run(`document.activeElement === ${typing}`), true, 'the text box lost its focus');
  await o.press(text.commandCenter.tabs.jobs);
  await sleep(4000); await o.shot('jobs');
  await o.hook('pig', 'Stop'); await o.hook('frog', 'Stop');
  // Mail that arrives together has no order.
  const cutIns = await o.cutIns();
  assert.deepEqual([...cutIns.slice(0, -2), ...cutIns.slice(-2).sort()], seen([
    `handout | ${cast.bear.name} | ${LINES.login}`, `handout | ${cast.bear.name} | ${LINES.notes}`,
    `pickup | ${cast.pig.name} | ${LINES.form}`, `pickup | ${cast.frog.name} | ${LINES.draft}`,
    `finish | ${cast.pig.name} | ${LINES.form}`, `pickup | ${cast.pig.name} | ${LINES.form}`,
    ...[`finish | ${cast.pig.name} | ${LINES.form}`, `finish | ${cast.frog.name} | ${LINES.draft}`].sort()
  ]));
  assert.deepEqual(o.jobs().map((j) => j.state), ['open', 'open'], 'only the bear delivers');
}

/** A temp is let go as soon as it reports. It still gets its moment, and keeps its name. */
async function hired(o) {
  await o.hook('god', 'UserPromptSubmit', { prompt: LINES.login });
  fs.mkdirSync(path.join(o.root, 'spawn-requests'), { recursive: true });
  fs.writeFileSync(path.join(o.root, 'spawn-requests', 'demo.json'), JSON.stringify({ objective: LINES.form, job: 'job-1', name: 'Temp', character: 'pig', command: 'claude', cwd: o.at('office'), isolate: false }));
  await o.reaches('job-1', 'assigned');
  await o.hook('worker-demo', 'SessionStart', { source: 'startup' });
  await o.wake('worker-demo');
  await o.reaches('job-1', 'taken');
  await sleep(4000);
  o.mail('worker-demo', { to: 'god', act: 'done', subject: LINES.fixed });
  await o.reaches('job-1', 'finished');
  await sleep(900); await o.shot('temp-finishes');
  await o.press(text.commandCenter.tabs.jobs);
  await o.until('the temp to leave', () => o.run(`window.cth.listWorkers().then((w) => w.live.length === 0)`));
  await sleep(3500); await o.shot('temp-gone');
  assert.deepEqual((await o.cutIns()).filter((c) => c.includes('Temp')), seen(['pickup', 'finish'].map((kind) => `${kind} | Temp | ${LINES.form}`)));
  assert.equal(await o.run(`document.querySelector('[data-job="job-1"]').textContent.includes('Temp')`), true, 'the temp lost its name');
}

/** Typed straight to the pig, and finished with the window minimised, then under a full-screen terminal. */
async function asked(o) {
  const ask = async (words, id) => {
    await o.hook('pig', 'UserPromptSubmit', { prompt: words });
    await o.hook('pig', 'PreToolUse', { tool_name: 'Read', tool_input: {} });
    await o.reaches(id, 'taken');
  };
  const done = async (id, subject) => { o.mail('pig', { to: 'human', act: 'done', job: id, subject }); await o.reaches(id, 'delivered'); };
  const finishes = async () => (await o.cutIns()).filter((c) => c.startsWith('finish'));
  await ask(LINES.login, 'job-1');
  await sleep(3500);
  fs.writeFileSync(o.at('minimised'), '');
  await sleep(1500);
  await done('job-1', LINES.loginDone);
  await sleep(2500);
  assert.deepEqual(await finishes(), [], 'it played to nobody');
  fs.rmSync(o.at('minimised'));
  await sleep(2000); await o.shot('back');
  assert.deepEqual(await finishes(), seen([`finish | ${cast.pig.name} | ${LINES.login}`]));
  await o.hook('pig', 'Stop');
  await ask(LINES.notes, 'job-2');
  await o.run(`[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(text.shell.toggleFocus)})?.click()`);
  await sleep(3500);
  await done('job-2', LINES.notesDone);
  await sleep(1200); await o.shot('over-a-terminal');
  assert.equal(await o.run(`!!document.querySelector('.cth-cutins[data-covered]')`), true, 'the terminal was not full screen');
  assert.equal((await finishes()).at(-1), seen([`finish | ${cast.pig.name} | ${LINES.notes}`])[0]);
}

async function second(o, before) {
  await sleep(4000);
  assert.deepEqual(o.jobs(), before, 'the restart changed the history');
  assert.deepEqual(await o.cutIns(), [], 'the restart acted out something old');
  await o.press(text.commandCenter.tabs.jobs);
  const deliver = (job, subject) => o.mail('god', { to: 'human', act: 'done', job, subject });
  deliver('job-1', LINES.loginDone);
  deliver('job-1', LINES.loginDone);
  await o.reaches('job-1', 'delivered');
  await sleep(1300); await o.shot('bear-delivers');
  deliver('job-2', LINES.notesDone);
  deliver('job-1', LINES.loginDone);
  await o.reaches('job-2', 'delivered');
  await sleep(6000);
  await o.press(text.jobs.history);
  await sleep(300); await o.shot('delivered');
  assert.deepEqual((await o.cutIns()).sort(), seen([`deliver | ${cast.bear.name} | ${LINES.login}`, `deliver | ${cast.bear.name} | ${LINES.notes}`].sort()));
  assert.deepEqual(o.kinds('job-1'), ['requested', 'assigned', 'taken', 'finished', 'retried', 'taken', 'finished', 'delivered']);
  assert.deepEqual(o.kinds('job-2'), ['requested', 'assigned', 'taken', 'finished', 'delivered']);
  assert.deepEqual(o.jobs().map((j) => j.result), [LINES.loginDone, LINES.notesDone]);
  assert.deepEqual(o.errors, []);
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let o;
  try {
    o = await office();
    await (temp ? hired : direct ? asked : first)(o);
    assert.deepEqual(o.errors, []);
    if (temp || direct) { console.log(`Passed (${path.basename(OUT)}). Pictures: ${OUT}`); await o.close(); process.exit(); }
    const before = o.jobs();
    const home = o.at();
    await o.close(true);
    o = await office(home);
    await second(o, before);
    console.log(`Two jobs, a retry, a repeated done and a restart (${path.basename(OUT)}): one result each. Pictures: ${OUT}`);
  } catch (error) {
    await o?.shot?.('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${(o?.log() ?? error.log ?? '').slice(-3000)}`);
    process.exitCode = 1;
  }
  await o?.close();
  process.exit();
})();
