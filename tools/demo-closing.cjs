'use strict';
// Close the window with somebody at work, bring it back, and quit.
//
//   npm run build && node tools/demo-closing.cjs [ja|en]
//
// Fails if an agent stops when the window closes, if the window can't be
// brought back, if quitting doesn't ask first, or if an agent that won't leave
// keeps the app from quitting. The pictures go in
// out/closing. See app-driver.cjs for how it keeps away from your own settings.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { ROOT, launch, sleep, words } = require('./app-driver.cjs');
const loadTs = require('../test/load-ts.cjs');

const { hiveSockPath } = loadTs('src/main/hivePrivate.ts');

const language = process.argv[2] ?? 'ja';
const text = words(language);
const OUT = path.join(ROOT, 'out', 'closing');

// Loaded before the app: says whether its window is showing, answers the
// question about unsaved files with "go back", and closes the window when asked.
const watch = (at) => `
const fs = require('node:fs'), { app, BrowserWindow, dialog, Tray } = require('electron');
let menu = null;
const { setContextMenu, destroy } = Tray.prototype;
const tray = (text) => fs.writeFileSync(${JSON.stringify(at('tray'))}, text);
Tray.prototype.setContextMenu = function (m) { menu = m; tray(m.items.map((i) => i.label).join('\\n')); return setContextMenu.call(this, m); };
Tray.prototype.destroy = function () { menu = null; tray(''); return destroy.call(this); };
dialog.showMessageBoxSync = () => { fs.appendFileSync(${JSON.stringify(at('asked'))}, 'x'); return 0; };
app.whenReady().then(() => setInterval(() => {
  const w = BrowserWindow.getAllWindows()[0];
  fs.writeFileSync(${JSON.stringify(at('window'))}, w ? (w.isVisible() ? 'showing' : 'hidden') : 'gone');
  for (const [what, act] of [['close', () => w.close()], ['quit', () => app.quit()], ['tray', () => menu.items.find((i) => i.label === ${JSON.stringify(text.native.tray.show)}).click()]]) {
    const file = ${JSON.stringify(at('do-'))} + what;
    if (fs.existsSync(file)) { fs.rmSync(file); act(); }
  }
}, 100));`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const ui = await launch({
    seconds: 80, watch,
    config: (at) => ({ onboardingComplete: true, harnessHome: at('office'), agentCommand: 'claude', openLastHiveOnLaunch: true, language, autoUpdate: false })
  });
  const { app, at, errors, picture, press, run, until } = ui;
  const is = (state) => until(`the window to be ${state}`, async () => fs.readFileSync(at('window'), 'utf8') === state);
  const doThis = (what) => fs.writeFileSync(at(`do-${what}`), '');
  const dialog = (intent) => until(`the ${intent} dialog`, () => run(`!!document.querySelector('[data-close-dialog=${intent}]')`));
  const noDialog = () => until('the dialog to go', () => run("!document.querySelector('[data-close-dialog]')"));
  const click = async (key) => { if (!(await press(text.quitWarning[key]))) throw new Error(`no "${text.quitWarning[key]}" button`); };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const focused = () => run('document.activeElement.textContent.trim()');
  const same = (got, want, what) => { if (got !== want) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); };
  try {
    const pid = await until('somebody at work', () => run('window.cth.listPtys().then((l) => l[0]?.pid)'));
    const working = (when) => { if (!alive(pid)) throw new Error(`the agent stopped ${when}`); };

    // Unsaved files are only lost if the window goes, so hiding it says nothing about them.
    await run('window.cth.ideDirty(1)');
    doThis('close');
    await dialog('close');
    await sleep(300);
    same(await focused(), text.quitWarning.keepWorking, 'Enter would press');
    await picture(path.join(OUT, `${language}-close.png`));
    await click('cancel'); await noDialog(); await is('showing');

    doThis('close'); await dialog('close');
    await click('keepWorking'); await is('hidden');
    working('when the window closed');
    if (fs.existsSync(at('asked'))) throw new Error('hiding the window asked about unsaved files');

    // Somebody opens the app again.
    const again = spawn(require('electron'), [ROOT, '--use-mock-keychain', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, HOME: at(), MD_USER_DATA: at('user') } });
    await is('showing');
    again.kill();
    working('when the app was opened again');

    // The icon beside the clock says how it's going, and brings the window back.
    const trayText = () => fs.readFileSync(at('tray'), 'utf8');
    same(trayText(), '', 'the icon with the window showing');
    doThis('close'); await dialog('close');
    await click('keepWorking'); await is('hidden');
    await until('the tray icon', async () => trayText().includes(text.native.tray.nobody));
    // Three requests for the bear, two agents busy and one stopped at a prompt, as their CLIs would say it.
    const sock = hiveSockPath(at('office', 'hive'), at('.office-species'));
    const hook = (id, event, more = {}) => new Promise((resolve, reject) => {
      const c = net.createConnection(sock, () => c.write(`${JSON.stringify({ hook_event_name: event, agent_id: id, session_id: `demo-${id}`, cwd: at('office'), ...more })}\n`));
      c.on('data', () => {}).on('end', resolve).on('error', reject);
    });
    fs.writeFileSync(at('stubborn-owl'), '');
    for (const id of ['pig', 'frog', 'owl']) {
      const started = await run(`window.cth.spawnPty(${JSON.stringify({ id: `pty-${id}`, cwd: at('office'), command: 'claude', provider: 'claude', args: [], cols: 100, rows: 30, hive: { id, name: id, provider: 'claude', cwd: at('office') } })}).then((r) => r.ok || r.error)`);
      same(started, true, `${id} starting`);
    }
    for (const prompt of ['Fix the login page', 'Write the release notes', 'Tidy the tests']) await hook('god', 'UserPromptSubmit', { prompt });
    await hook('god', 'Stop');
    // Compacting is work that a silent terminal doesn't end.
    for (const id of ['pig', 'frog']) await hook(id, 'PreCompact');
    await hook('owl', 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
    const says = (key, count) => (text.native.tray[count === 1 && language === 'en' ? `${key}_one` : `${key}_other`]).replace('{{count}}', count);
    await until('its news', async () => [says('needYou', 1), says('working', 2), says('jobs', 3)].every((l) => trayText().includes(l)));
    doThis('tray'); await is('showing');
    same(trayText(), '', 'the icon once the window is back');

    // Quitting from a hidden window brings it back to ask.
    doThis('close'); await dialog('close');
    await run("document.querySelector('[data-close-dialog] input[type=checkbox]').click()");
    await click('keepWorking'); await is('hidden');
    same(JSON.parse(fs.readFileSync(at('user', 'data', 'config.json'), 'utf8')).keepWorkingOnClose, true, 'the saved choice');
    doThis('quit');
    await is('showing'); await dialog('quit');
    await sleep(300);
    same(await focused(), text.quitWarning.cancel, 'Enter would press');
    await picture(path.join(OUT, `${language}-quit.png`));

    // The unsaved file stops the quit, and the agent keeps going.
    await click('killAll'); await noDialog();
    if (!fs.existsSync(at('asked'))) throw new Error('quitting said nothing about an unsaved file');
    working('when the person went back for a file');

    // Always keep working: no dialog this time.
    doThis('close'); await is('hidden');
    if (await run("!!document.querySelector('[data-close-dialog]')")) throw new Error('it asked again after "always"');
    working('when the window closed without asking');

    await run('window.cth.ideDirty(0)');
    doThis('quit'); await dialog('quit');
    const agents = await run('window.cth.listPtys().then((l) => l.map((p) => p.pid))');
    if (agents.length < 4) throw new Error(`${agents.length} agents at work, not 4`);
    if (errors.length) throw new Error(`the page reported:\n${errors.join('\n')}`);
    press(text.quitWarning.killAll).catch(() => {});
    // Quitting again while it waits for the owl changes nothing.
    await sleep(1500);
    doThis('quit');
    // The app may take 5 s to save and 4 s to wait for an agent.
    const left = () => app.exitCode !== null || app.signalCode !== null;
    for (let i = 0; i < 200 && !left(); i++) await sleep(100);
    if (!left()) throw new Error('the app was still running 20 s after the quit');
    same(app.exitCode ?? app.signalCode, 0, 'the app quit with');
    for (const agent of agents) if (alive(agent)) throw new Error('an agent outlived the app');
    console.log(`closing (${language}): ok. Pictures: ${OUT}`);
  } finally { await ui.close(); }
})().catch((error) => { console.error(error.message); process.exit(1); });
