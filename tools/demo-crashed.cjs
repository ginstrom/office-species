'use strict';
// Quit, and close the window, right after the window crashed.
//
//   npm run build && node tools/demo-crashed.cjs
//
// Fails if the question about the agents is lost while the window reloads, or
// behind the office picker, if it comes twice, if the error screen lets the
// agents go unasked, or if a window that never comes back keeps the app from
// quitting. See app-driver.cjs for how it keeps away from your own settings.

const fs = require('node:fs');
const { launch, sleep, words } = require('./app-driver.cjs');

const text = words('en');

// Loaded before the app. A step crashes the window, then quits or closes it so many ms later.
// `deaf` drops the page's word that it's listening, as if it never finished loading.
const watch = (at) => `
const fs = require('node:fs'), { app, BrowserWindow, dialog, ipcMain } = require('electron');
dialog.showMessageBoxSync = (w, o) => { fs.writeFileSync(${JSON.stringify(at('native'))}, o.message); return o.cancelId; };
let send = null; // the real one, wrapped once to count the questions
app.whenReady().then(() => setInterval(() => {
  const file = ${JSON.stringify(at('step'))};
  if (!fs.existsSync(file)) return;
  const { act, after, deaf } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.rmSync(file);
  const w = BrowserWindow.getAllWindows()[0];
  // What the page says as the error screen takes its place, and as it comes back.
  if (act === 'mute') { ipcMain.emit('app:closeListening', { sender: w.webContents }, false); app.quit(); ipcMain.emit('app:closeListening', { sender: w.webContents }, true); return; }
  if (deaf) ipcMain.removeAllListeners('app:closeListening');
  if (!send) {
    send = w.webContents.send;
    w.webContents.send = function (channel, ...more) { if (channel === 'app:closeRequested') fs.appendFileSync(${JSON.stringify(at('asked'))}, 'x'); return send.call(this, channel, ...more); };
  }
  w.webContents.once('render-process-gone', () => { fs.writeFileSync(${JSON.stringify(at('crashed'))}, ''); setTimeout(() => (act === 'quit' ? app.quit() : w.close()), after); });
  // Not forcefullyCrashRenderer(): on Linux the page's process outlived it, and no crash was ever reported.
  process.kill(w.webContents.getOSProcessId(), 'SIGKILL');
}, 50));`;

const start = (openLastHiveOnLaunch) => launch({
  seconds: 90, watch,
  config: (at) => ({ onboardingComplete: true, harnessHome: at('office'), agentCommand: 'claude', openLastHiveOnLaunch, language: 'en', autoUpdate: false })
});
const crash = async ({ at, until }, act, after, deaf = false) => {
  for (const f of ['asked', 'crashed']) fs.rmSync(at(f), { force: true });
  fs.writeFileSync(at('step.tmp'), JSON.stringify({ act, after, deaf }));
  fs.renameSync(at('step.tmp'), at('step'));
  if (act !== 'mute') await until('the window to crash', async () => fs.existsSync(at('crashed')));
};
const pidOf = ({ run, until }) => until('somebody at work', () => run('window.cth.listPtys().then((l) => l[0]?.pid)'));

/** The window comes back on the office picker, unless it's set to open the last office. */
async function picker() {
  const ui = await start(false);
  const { press, run, until } = ui;
  try {
    await until('the picker', () => press(text.hivePicker.open));
    await pidOf(ui);
    await crash(ui, 'quit', 0);
    await until('the quit dialog over the picker', () => run("!!document.querySelector('[data-close-dialog=quit]')"));
    if (!(await run(`document.body.textContent.includes(${JSON.stringify(text.hivePicker.current)})`))) throw new Error('the picker was not there');
    const onTop = "(() => { const b = document.querySelector('[data-close-dialog] button').getBoundingClientRect(); return !!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('[data-close-dialog]'); })()";
    await until('the dialog to be on top', () => run(onTop));
    console.log('quit after a crash, on the office picker: asked');
  } finally { await ui.close(); }
}

async function office() {
  const ui = await start(true);
  const { app, at, press, run, until } = ui;
  const step = (...how) => crash(ui, ...how);
  try {
    const pid = await pidOf(ui);
    const working = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (const [act, after] of [['quit', 0], ['close', 300]]) {
      await step(act, after);
      await until(`the ${act} dialog, ${after} ms after a crash`, () => run(`!!document.querySelector('[data-close-dialog=${act}]')`));
      await sleep(1000);
      if (fs.readFileSync(at('asked'), 'utf8') !== 'x') throw new Error(`the ${act} was asked about more than once`);
      if (!working()) throw new Error(`the agent stopped before the ${act} was answered`);
      if (!(await press(text.quitWarning.cancel))) throw new Error('no cancel button');
      await until('the dialog to go', () => run("!document.querySelector('[data-close-dialog]')"));
      console.log(`${act}, ${after} ms after a crash: asked`);
    }
    await step('mute');
    await until('the native question', async () => fs.existsSync(at('native')));
    await sleep(1000);
    if (!working()) throw new Error('the error screen let the agent go');
    console.log('quit on the error screen: asked');
    await step('quit', 0, true);
    const began = Date.now();
    const left = () => app.exitCode !== null || app.signalCode !== null;
    while (!left() && Date.now() - began < 35_000) await sleep(100);
    if (!left()) throw new Error('a window that never came back kept the app from quitting');
    if (Date.now() - began < 10_000) throw new Error('it quit without giving the window time to come back');
    if (app.exitCode !== 0) throw new Error(`the app quit with ${app.exitCode ?? app.signalCode}`);
    if (working()) throw new Error('the agent outlived the app');
    console.log(`a window that never came back: quit after ${Math.round((Date.now() - began) / 1000)} s`);
  } finally { await ui.close(); }
}

Promise.all([picker(), office()]).then(() => console.log('crashed: ok')).catch((error) => { console.error(error.message); process.exit(1); });
