'use strict';
// An office with nobody real in it, for the demos (demo-jobs.cjs, demo-sound.cjs).
// The script plays the bear, the pig and the frog, through the same hooks and
// mail they'd use.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { ROOT, launch, sleep, words } = require('./app-driver.cjs');
const loadTs = require('../test/load-ts.cjs');

const { inboxNudgeText } = loadTs('src/shared/hiveNudge.ts');
const { hiveSockPath, privateRootOf } = loadTs('src/main/hivePrivate.ts');

/**
 * Start the app, and return the parts an agent would play. `home` is an earlier
 * run's folder, to start again in. `out` is where the pictures go. `config` adds
 * settings, and `onPage` is run in the window before anybody sits down. `workers` are
 * species, and each one's species is its agent ID. `seconds` is for the whole run.
 * `env` is added to the app's environment.
 */
async function office({ code, out, home, env, still = false, config: more = {}, watch: also = () => '', onPage, workers = ['pig', 'frog'], seconds = 100 }) {
  const text = words(code);
  const cast = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8')).cast;
  const ui = await launch({
    home, seconds, env,
    // Loaded in the main process: minimises the window while a file is there. CI's
    // display has no window manager, so nothing there can be minimised, only hidden.
    watch: (at) => `let down = false;
      setInterval(() => {
        const want = require('node:fs').existsSync(${JSON.stringify(at('minimised'))});
        if (want === down) return;
        down = want;
        for (const w of require('electron').BrowserWindow.getAllWindows()) w[${JSON.stringify(process.platform === 'linux' ? ['hide', 'show'] : ['minimize', 'restore'])}[want ? 0 : 1]]();
      }, 200).unref();
      ${also(at)}`,
    config: home ? null : (at) => {
      const agents = workers.map((id) => ({ id, name: cast[id].name, character: id, accent: 'mint', description: '', project: 'office', tmuxTarget: '', cwd: at('office'), status: 'idle', action: '', progress: 0, currentStation: 'desk', ptyId: `pty-${id}`, command: 'claude', provider: 'claude' }));
      fs.writeFileSync(at('office', 'roster.json'), JSON.stringify({ version: 1, savedAt: '', agents, archived: [], restorable: [], queues: {}, selectedId: null }));
      return { onboardingComplete: true, harnessHome: at('office'), language: code, ...more };
    }
  });
  const { at, run, send, until } = ui;
  const root = at('office', 'hive');
  const sock = hiveSockPath(root, at('.office-species'));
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
  if (onPage) await run(onPage);
  for (const id of workers) {
    const started = await run(`window.cth.spawnPty(${JSON.stringify({ id: `pty-${id}`, cwd: at('office'), command: 'claude', provider: 'claude', args: [], cols: 100, rows: 30, hive: { id, name: cast[id].name, provider: 'claude', cwd: at('office') } })}).then((r) => r.ok || r.error)`);
    assert.equal(started, true, `${id} didn't start: ${started}`);
  }
  for (const id of ['god', ...workers]) await hook(id, 'SessionStart', { source: 'startup' });
  // Keep what each cut-in said, since they don't stay.
  await run(`(() => { window.cutIns = []; const seen = new WeakSet(); new MutationObserver(() => { for (const e of document.querySelectorAll('.cth-cutin')) if (!seen.has(e)) { seen.add(e); window.cutIns.push([e.dataset.kind, e.querySelector('.cth-cutin-who').textContent, e.querySelector('.cth-cutin-task').textContent].join(' | ')); } }).observe(document.body, { childList: true, subtree: true }); })()`);
  let shots = fs.readdirSync(out).length;
  const shot = (name) => ui.picture(path.join(out, `${String(++shots).padStart(2, '0')}-${name}.png`));
  return { ...ui, hook, mail, wake, root, sock, own: privateRootOf(root, at('.office-species')), jobs, kinds, reaches, shot, cutIns: () => run('window.cutIns') };
}

/** Main's own notices, which nothing in a healthy office would send. Pass it as `watch`,
 *  then write [channel, payload] to notice.json. */
const notices = (at) => `
  const { ipcMain, BrowserWindow } = require('electron');
  let waiting = [];
  setInterval(() => {
    const file = ${JSON.stringify(at('notice.json'))};
    if (!require('node:fs').existsSync(file)) return;
    const [channel, payload] = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
    require('node:fs').rmSync(file);
    if (channel === 'hive:degraded') { waiting = [payload]; ipcMain.removeHandler('hive:takeDegraded'); ipcMain.handle('hive:takeDegraded', () => waiting.splice(0)); }
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload);
  }, 100).unref();`;

module.exports = { office, notices };
