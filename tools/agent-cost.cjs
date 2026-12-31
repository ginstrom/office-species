'use strict';
// What the paid comparisons share (test/agent-cost-comparison.manual.cjs): an
// office of its own, one temp at a time, its row in the history, what its
// transcript says it ran, and a budget it can't pass.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, sleep } = require('./app-driver.cjs');
const loadTs = require('../test/load-ts.cjs');

const { knownPrice } = loadTs('src/main/pricing.ts');
const { codexHiveId } = loadTs('src/main/codexSessionPrune.ts');

const FIRST_ESTIMATE = 0.6;
/** The dearest row in pricing.ts, for a temp whose price is unknown (C-BUDGET). */
const DEAREST = 'claude-opus-4-1';
const cents = (usd) => Math.round(usd * 1e6) / 1e6;

/** What has been spent, what the next temp is counted at, and whether it may start. */
function nextTemp(costs, budget) {
  const spent = cents(costs.reduce((sum, c) => sum + c, 0));
  const estimate = costs.length ? Math.max(...costs) : FIRST_ESTIMATE;
  return { spent, estimate, start: cents(spent + estimate) <= budget };
}

/** A history row's cost, or null when the row has neither a price nor tokens. */
function costOfRow(row) {
  if (typeof row?.usd === 'number') return row.usd;
  const t = row?.tokens;
  if (!t) return null;
  const p = knownPrice(DEAREST);
  return cents((t.input * p.inputPerM + t.output * p.outputPerM + t.cacheRead * p.cacheReadPerM + t.cacheWrite * p.cacheWritePerM) / 1e6);
}

/** The path with every link followed, as far as it exists. */
function real(file) {
  const full = path.resolve(file);
  try { return fs.realpathSync(full); } catch { /* not made yet */ }
  const parent = path.dirname(full);
  return parent === full ? full : path.join(real(parent), path.basename(full));
}
const inside = (dir, file) => file.startsWith(dir + path.sep);

/** Throw unless every folder is under the temporary folder and apart from the person's own. */
function assertIsolated(folders, own) {
  const tmp = real(os.tmpdir());
  for (const folder of folders) {
    const at = real(folder);
    for (const mine of own.map(real)) {
      if (at === mine || inside(mine, at) || inside(at, mine)) throw new Error(`${folder} is your own (${mine})`);
    }
    if (!inside(tmp, at)) throw new Error(`${folder} is not a temporary folder`);
  }
}

const SUITE = /^\s*(?:(?:md-run|\S*runlog\S*\s+run)\b.*?\s--\s+|timeout\s+\S+\s+)?(?:(?:sh|bash|zsh)\s+-l?c\s+['"])?\s*(?:\w+=\S*\s+)*(?:(?:[\w./-]*\/)?node\s+--test|npm\s+(?:run\s+)?test)/;
/** The shell commands that ran a test suite. */
const suiteCommands = (commands) => commands.filter((c) => String(c)
  .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, '')
  .split(/&&|\|\||;|\n|\|/).some((part) => SUITE.test(part)));

/** Where the person's own office may be. Nothing a comparison opens may be one of these. */
function ownFolders() {
  const data = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.config');
  const folders = [];
  for (const name of ['office-species', 'Office Species']) {
    const dir = path.join(data, name);
    folders.push(dir);
    try {
      const home = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'config.json'), 'utf8')).harnessHome;
      if (home) folders.push(home);
    } catch { /* no office there */ }
  }
  return folders;
}

/**
 * Start the built app on a new office. Nobody opens the office floor, so no
 * orchestrator starts and only the temps asked for here run. `realEngines` uses
 * the person's home and logins; without it the engines are stand-ins.
 */
async function startOffice({ realEngines, env = {}, seconds = 900 }) {
  const ui = await launch({
    real: realEngines, seconds, env,
    config: (at) => {
      assertIsolated([at('user'), at('office')], ownFolders());
      return { onboardingComplete: true, harnessHome: at('office'), language: 'en', autoMode: true, autoUpdate: false, semanticMemory: false };
    }
  });
  const hive = ui.at('office', 'hive');
  // A kill of this script must not leave the app and its agents running.
  const abandon = () => { killLeftovers(path.basename(ui.at()), ui.app.pid); process.exit(1); };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, abandon);
  const forget = () => { for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(signal, abandon); };
  await ui.until('the spawn queue', async () => fs.existsSync(path.join(hive, 'spawn-requests')));
  // The app wakes idle agents only in an office with an orchestrator. This one
  // names one that never starts, so temps are woken as usual and nothing else runs.
  const registry = path.join(hive, 'registry.json');
  fs.writeFileSync(registry, JSON.stringify({ ...JSON.parse(fs.readFileSync(registry, 'utf8')), godId: 'god' }, null, 2));
  return { ...ui, hive, forget };
}

const rows = (office) => {
  try {
    return fs.readFileSync(office.at('user', 'data', 'worker-history.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch { return []; }
};

/**
 * Claude Code asks whether to trust a repository it hasn't seen, and the app's
 * answer in advance names the temp's worktree, not the repository. Say yes, as
 * a person at the terminal would. The dialog opens on "No, exit" and can miss
 * a key just after it appears, so Enter is pressed only once "Yes" is marked.
 * Codex asks too, and opens on "Trust and continue".
 */
async function answerTrust(office, workerId) {
  const id = JSON.stringify(workerId);
  return office.run(`(async () => {
    const plain = () => (window.screens?.[${id}] ?? '').replace(/\\x1b\\[[0-9;?]*[a-zA-Z]/g, '');
    const wait = () => new Promise((r) => setTimeout(r, 1500));
    if (/›\\s*1\\.\\s*Trust\\s*and\\s*continue/.test(plain())) {
      await wait();
      await window.cth.writePty(${id}, String.fromCharCode(13));
      return true;
    }
    if (!/Trust\\s*this\\s*repository/.test(plain())) return false;
    await wait();
    const before = plain().length;
    await window.cth.writePty(${id}, String.fromCharCode(27) + '[B');
    await wait();
    if (!/❯\\s*(?:2\\.\\s*)?Yes/.test(plain().slice(before))) return false;
    await window.cth.writePty(${id}, String.fromCharCode(13));
    return true;
  })()`).catch(() => false);
}

/** Ask for one temp and wait for its row. One that runs too long is stopped. */
async function runTemp(office, { id, seconds, trust = false, ...request }) {
  const workerId = `worker-${id}`;
  let trusted = !trust;
  if (trust) await office.run(`(() => { const id = ${JSON.stringify(workerId)}; window.screens ??= {}; window.screens[id] = ''; window.cth.onPtyData(id, (d) => { window.screens[id] = (window.screens[id] + d).slice(-20000); }); })()`);
  const queue = path.join(office.hive, 'spawn-requests');
  const file = path.join(queue, `${id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ id, name: id, tokenCap: 1_500_000, ...request }));
  fs.renameSync(`${file}.tmp`, file);
  const end = Date.now() + seconds * 1000;
  let stopped = false;
  for (;;) {
    const row = rows(office).find((r) => r.workerId === workerId);
    if (row) return row;
    if (fs.existsSync(path.join(queue, '.failed', `${id}.json`))) throw new Error(`${workerId} didn't start: ${office.log().slice(-600)}`);
    if (office.app.exitCode !== null) throw new Error(`the app quit with code ${office.app.exitCode}`);
    if (Date.now() > end) {
      if (stopped) throw new Error(`${workerId} left no row`);
      stopped = true;
      await office.run(`window.cth.stopWorker(${JSON.stringify(workerId)})`).catch(() => {});
    }
    if (!trusted) trusted = await answerTrust(office, workerId);
    await sleep(1000);
  }
}

/** End the app's process group, and whatever still names this office's folder. */
function killLeftovers(root, app) {
  if (app) { try { process.kill(-app, 'SIGKILL'); } catch { /* gone */ } }
  let left = [];
  try { left = execFileSync('pgrep', ['-f', root], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch { /* none */ }
  for (const pid of left) { try { process.kill(Number(pid), 'SIGKILL'); } catch { /* gone */ } }
  return left.length;
}

/** Quit as a person would, so agents and their daemons end too, then remove the folders. */
async function closeOffice(office) {
  office.run('window.cth.confirmClose()').catch(() => {});
  for (let i = 0; i < 100 && office.app.exitCode === null; i++) await sleep(200);
  const root = path.basename(office.at());
  await office.close();
  office.forget();
  return killLeftovers(root);
}

function jsonlUnder(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return jsonlUnder(p);
    // A Codex agent's own session folder is a link to one under ~/.codex, which is walked by its real path.
    return e.isFile() && e.name.endsWith('.jsonl') ? [p] : [];
  });
}

/** The session files a temp's engine wrote in the person's home. */
function transcripts(office, provider, workerId) {
  if (provider === 'codex') {
    return jsonlUnder(path.join(os.homedir(), '.codex', 'sessions', 'office-species', codexHiveId(office.hive), workerId));
  }
  const projects = path.join(os.homedir(), '.claude', 'projects');
  const root = path.basename(office.at()).replace(/[^A-Za-z0-9]/g, '-');
  let dirs = [];
  try { dirs = fs.readdirSync(projects).filter((d) => d.includes(root) && d.includes(workerId.replace(/[^A-Za-z0-9]/g, '-'))); } catch { /* none */ }
  return dirs.flatMap((d) => jsonlUnder(path.join(projects, d)));
}

/** The shell commands in a temp's session files, in either engine's form. */
function shellCommands(files) {
  const commands = [];
  const seen = new Set();
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      for (const block of Array.isArray(entry.message?.content) ? entry.message.content : []) {
        if (block.type !== 'tool_use' || block.name !== 'Bash' || seen.has(block.id)) continue;
        seen.add(block.id);
        commands.push(String(block.input?.command ?? ''));
      }
      const p = entry.payload;
      if (entry.type !== 'response_item' || !p) continue;
      if (p.type === 'function_call') {
        let args = {};
        try { args = JSON.parse(p.arguments); } catch { /* not JSON */ }
        const cmd = args.cmd ?? args.command;
        if (cmd) commands.push(Array.isArray(cmd) ? cmd.join(' ') : String(cmd));
      } else if (p.type === 'custom_tool_call') {
        // Codex's code mode: the commands are strings in a script.
        for (const m of String(p.input).matchAll(/\bcmd["']?\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)/g)) {
          commands.push(m[1].slice(1, -1).replace(/\\(["'\\])/g, '$1'));
        }
      }
    }
  }
  return commands;
}

module.exports = {
  FIRST_ESTIMATE, nextTemp, costOfRow, assertIsolated, suiteCommands,
  startOffice, answerTrust, runTemp, closeOffice, transcripts, shellCommands
};
