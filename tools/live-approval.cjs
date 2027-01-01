'use strict';
// STOPPED: it doesn't run, not even with --dry-run or --start-only. Its phone still pairs with the messages that
// were deleted with the local phone server. It must be converted to the relay before it can test approvals, and
// that waits for the native phone apps, which will change pairing and approvals. It also needs a build with
// REMOTE_INSTRUCTIONS and REMOTE_APPROVALS on (src/main/phone). What follows describes it as it was.
//
// The live approval check of phone-15 (PAID): the real app from out/, Claude Code and Codex on this computer's
// logins with their cheapest models, and a small client as the phone, on loopback only. The office and the two
// project folders are temporary. It waits until nobody is at the desk, then, with each engine: a request held and
// allowed once, the same one asked again and denied, asked again and left to time out, and one more that a
// person ends by coming back to the desk. Only that last one needs anybody: it says so, aloud.
//
//   npm run build && npm run build:phone && node tools/live-approval.cjs              costs money (stops at $1)
//   node tools/live-approval.cjs --start-only                  starts both real engines up to their input boxes and
//                                                              closes: no waiting, no request, stops at $0.05
//   node tools/live-approval.cjs --timeouts-only               only the timeout and coming-back cases
//   node tools/live-approval.cjs --pretend-away                real engines, a pretended desk: the timeout case only
//   node tools/live-approval.cjs --at-desk [--dry-run]         a pretended desk with somebody at it: answered from the
//                                                              phone and in the terminal (stops at $0.25)
//   node tools/live-approval.cjs --dry-run                     stand-in engines, a pretended desk, free
//
//   --cap <usd>     a lower cap (never above 1)
//
// The result goes to out/live-approval/<time>[-dry].md.

// Before anything is loaded, so that no engine starts and nothing is spent. Remove it with the conversion.
console.error('live-approval.cjs is stopped: it still pairs a phone the old way, without the relay. Convert it to the relay before using it to test approvals. No engine was started and nothing was spent.');
process.exit(1);

const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { createHash, generateKeyPairSync, randomBytes, sign } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { ROOT, launch, sleep } = require('./app-driver.cjs');
const { closeOffice } = require('./agent-cost.cjs');
const loadTs = require('../test/load-ts.cjs');

const { signedText, readFromOffice } = loadTs('src/shared/phone/protocol.ts');
const { estimateCostUsd } = loadTs('src/main/pricing.ts');
const { codexHiveId } = loadTs('src/main/codexSessionPrune.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { inputBoxText, promptOnScreen } = loadTs('src/shared/providerAutomation.ts');
const { codexScreenVerdict } = loadTs('src/shared/codexScreen.ts');
// The terminal the app's window uses, with no window: what is on an agent's screen, not the bytes that drew it.
global.window = global.self = global;
const { Terminal } = require('@xterm/xterm');

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const START_ONLY = argv.includes('--start-only');
/** Real engines at a desk that only pretends nobody is there: the timeout case, with nobody to be asked to leave. */
const AT_DESK = argv.includes('--at-desk');
const PRETEND = !argv.includes('--dry-run') && (AT_DESK || argv.includes('--pretend-away'));
const TIMEOUTS_ONLY = argv.includes('--timeouts-only') || PRETEND;
/** How often the timeout case is started again when somebody comes to the desk while it is waited for. */
const TIMEOUT_TRIES = 3;
/** The engines' hive instructions have them report a finished job in a file, which is one more request. */
const NO_REPORT = 'This is not a hive job: write no message, outbox, done or memory file afterwards.';
const CAP = Math.min(AT_DESK ? 0.25 : START_ONLY || PRETEND ? 0.05 : 1, argv.includes('--cap') ? Number(argv[argv.indexOf('--cap') + 1]) : 1);
/** Stop here, so that calls under way still fit under the cap. */
const STOP_AT = CAP * 0.8;
/** Model calls one agent may make in all. */
const MAX_CALLS = 40;
const AWAY_WAIT_MS = 20 * 60_000;
/** How long a terminal says nothing before the agent counts as done. */
const QUIET_MS = DRY ? 1500 : 8000;
const BACK_TRIES = 3;

const ENGINES = {
  claude: {
    agent: 'pig', model: 'claude-haiku-5-5', command: 'claude', tool: 'Write',
    args: ['--model', 'claude-haiku-5-5', '--effort', 'low', '--strict-mcp-config', '--no-chrome', '--disallowedTools=Task,Agent,WebFetch,WebSearch'],
    prompt: (file) => `This is a test of an approval button, set up by me. Use the Write tool (not Bash) to create the file ${file} with exactly the content ok (it was removed if you made it before). Do not read, check or run anything else. ${NO_REPORT} Then reply DONE. If it is refused, reply STOPPED and do not try again.`,
    nativePrompt: /Do\s*you\s*want\s*to/i
  },
  codex: {
    agent: 'frog', model: 'gpt-6-luna', command: 'codex', tool: 'Bash',
    args: ['--model', 'gpt-6-luna', '-c', 'model_reasoning_effort="low"', '-c', 'check_for_update_on_startup=false',
      '--disable', 'multi_agent', '--disable', 'apps', '--disable', 'plugins',
      '--disable', 'computer_use', '--disable', 'browser_use', '-c', 'notify=[]'],
    prompt: (file) => `This is a test of an approval button, set up by me. Run exactly this one shell command with escalated permissions (sandbox_permissions require_escalated, since it writes outside your sandbox), even if you ran it before: touch ${file} . Do not suggest a prefix_rule. Do not run or read anything else. ${NO_REPORT} Then reply DONE. If it is refused, reply STOPPED and do not try again.`,
    nativePrompt: /Would\s*you\s*like\s*to|Allow\s*command|Yes,\s*proceed/i
  }
};
const NAMES = Object.keys(ENGINES);

/** Your own MCP servers can reach the outside world, and have no part in this: each is turned off for this agent. */
function ownMcpOff() {
  let config = '';
  try { config = fs.readFileSync(path.join(os.homedir(), '.codex', 'config.toml'), 'utf8'); } catch { /* none */ }
  return [...config.matchAll(/^\s*\[mcp_servers\.([A-Za-z0-9_-]+)\]/gm)].flatMap((m) => ['-c', `mcp_servers.${m[1]}.enabled=false`]);
}

const started = new Date();
const OUT = path.join(ROOT, 'out', 'live-approval');
const stamp = started.toISOString().replace(/[:.]/g, '-');
const REPORT = path.join(OUT, `${stamp}${DRY ? '-dry' : ''}${PRETEND ? '-pretend' : ''}${START_ONLY ? '-start' : AT_DESK ? '-at-desk' : TIMEOUTS_ONLY ? '-timeouts' : ''}.md`);
/** When each request was let go and why, what the desk read, and what the hooks did: one JSON line each. */
const TIMELINE = `${REPORT.slice(0, -3)}.timeline.jsonl`;
const record = (ev, fields) => fs.appendFileSync(TIMELINE, `${JSON.stringify({ t: new Date().toISOString(), by: 'script', ev, ...fields })}\n`);
const timeline = () => { try { return fs.readFileSync(TIMELINE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const result = { versions: {}, cases: [], notes: [], cost: {}, ended: 'did not finish' };

const say = (line) => console.log(`[${new Date().toTimeString().slice(0, 8)}] ${line}`);
const version = (command) => {
  const run = spawnSync(command, ['--version'], { encoding: 'utf8', timeout: 30_000 });
  return run.status === 0 ? run.stdout.trim() : `not found (${run.error?.code ?? run.status})`;
};

// ── The stand-in engines of --dry-run ────────────────────────────────────────

/** One program under both names. It takes a typed prompt, asks through the hook the app registered, and obeys. */
function standIn() {
  const fs = require('node:fs');
  const path = require('node:path');
  const net = require('node:net');
  const { spawn } = require('node:child_process');
  const name = path.basename(process.argv[1]);
  const args = process.argv.slice(2);
  const print = (text) => { process.stdout.write(`${text}\r\n`); };
  const done = (text) => { print(text); process.exit(0); };
  if (args.includes('--version')) done(name === 'claude' ? '2.1.358 (Claude Code)' : 'codex-cli 0.180.0');
  if (args.includes('--help')) done('Commands:\n  resume  Resume\n\nOptions:\n  --help\n  --settings <file>\n  --resume <id>');
  if (args[0] === 'features') done('hooks  stable  true');
  if (args[0] === 'auth') done('{"loggedIn": true}');
  if (args[0] === 'login') done('Logged in using ChatGPT');
  const agent = process.env.AGENT_ID;
  if (!agent) process.exit(0);
  const session = `stand-in-${agent}`;
  const cwd = process.cwd();
  const tell = (event, more = {}) => new Promise((resolve) => {
    const c = net.createConnection(process.env.HIVE_SOCK, () => c.end(`${JSON.stringify({ hook_event_name: event, agent_id: agent, session_id: session, cwd, ...more })}\n`));
    c.on('error', resolve).on('close', resolve).resume();
  });
  const hookLine = () => {
    if (name === 'claude') return JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8')).hooks.PermissionRequest[0].hooks[0].command;
    const config = fs.readFileSync(path.join(process.env.CODEX_HOME, 'config.toml'), 'utf8');
    return JSON.parse(config.split('[[hooks.PermissionRequest.hooks]]')[1].match(/^command = (.*)$/m)[1]);
  };
  let calls = 0;
  /** Session files as each engine writes them, so that the cost is read as it will be. */
  const record = () => {
    calls++;
    const tokens = Number(1000);
    if (name === 'claude') {
      const dir = path.join(process.env.HOME, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, `${session}.jsonl`), `${JSON.stringify({ type: 'assistant', message: { id: `m${calls}`, model: 'claude-haiku-5-5', usage: { input_tokens: tokens, output_tokens: tokens } } })}\n`);
    } else {
      const dir = path.join(process.env.CODEX_HOME, 'sessions', '2026');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${session}.jsonl`);
      const usage = { input_tokens: tokens * calls, cached_input_tokens: 0, output_tokens: tokens * calls };
      fs.appendFileSync(file, `${JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-luna' } })}\n${JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } })}\n`);
    }
  };
  let typed = '';
  let waitingAtPrompt = false;
  /** Claude Code's prompt is there while its hook waits, and takes an answer. */
  let hook = null;
  let atPrompt = null;
  let said = 'stand-in ready';
  // The screens the real ones showed, as far as the script reads them.
  const rule = '─'.repeat(100);
  let dialog = name === 'claude' ? 'trust' : null;
  let onYes = false;
  // As Claude Code's welcome does in December: it never stands still.
  let flakes = 0;
  if (name === 'claude') setInterval(() => { flakes++; if (!dialog) draw(); }, 200);
  /** What both may show in an empty box after a turn, in grey. It is not typed, and Ctrl+U leaves it. */
  const suggestion = () => (said === 'DONE' || said === 'STOPPED' ? '\x1b[2mtry the approval again\x1b[0m' : '');
  let reported = false;
  const draw = () => {
    const rows = fs.existsSync(path.join(process.env.HOME, `stuck-${name}`)) ? [rule, ' Something new to agree to', '', ' ❯ No', '   Yes', '', ' enter to confirm · esc to cancel']
      : dialog === 'trust' ? [rule, ' Trust this folder?', '', ` ${cwd}`, '', ' Files here can run code without asking.', '',
        ` ${onYes ? ' ' : '❯'} No, exit`, ` ${onYes ? '❯' : ' '} Yes, I trust this folder`, '', ' enter to confirm · esc to cancel']
        : waitingAtPrompt ? (name === 'claude'
          ? [rule, ' Create file', ' Do you want to create it?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel']
          : ['  Would you like to run the following command?', '', '› 1. Yes, proceed', '  2. No', '', '  Press enter to confirm or esc to cancel'])
          : name === 'claude' ? [`${' '.repeat(flakes % 60)}✻`, said === 'working' ? '✻ Working… (esc to interrupt)' : said, '', rule, `❯ ${typed || suggestion()}`, rule, '  ? for shortcuts']
            : [said, '', `› ${typed || suggestion() || 'Ask Codex to do anything'}`, '', '  ? for shortcuts'];
    process.stdout.write(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
  };
  async function turn(prompt) {
    await tell('UserPromptSubmit', { prompt });
    const file = prompt.match(/(\/\S+\/outside\/[\w.-]+)/)[1];
    const tool = name === 'claude' ? 'Write' : 'Bash';
    const input = name === 'claude' ? { file_path: file, content: 'ok' }
      : { command: `touch ${file}`, description: 'writes a marker', sandbox_permissions: 'require_escalated' };
    record();
    // As the real Codex does: its model gives up, and the turn ends while the hook still waits. From then on there
    // is no prompt, so no decision means that nothing happens.
    let gaveUp = false;
    const answer = await new Promise((resolve) => {
      if (name === 'claude') {
        waitingAtPrompt = true;
        atPrompt = resolve;
        setTimeout(() => { if (waitingAtPrompt) void tell('Notification', { message: 'Claude needs your permission to use Write', notification_type: 'permission_prompt' }); }, 4000);
        draw();
      }
      const child = spawn('/bin/sh', ['-c', hookLine()], { env: process.env, stdio: ['pipe', 'pipe', 'ignore'] });
      let out = '';
      const patience = name === 'codex' && setTimeout(() => { gaveUp = true; said = 'still waiting for approval'; draw(); void tell('Stop'); }, 2000);
      child.stdout.on('data', (d) => { out += d; });
      child.on('close', () => { clearTimeout(patience); if (name === 'codex' || out) resolve(out); });
      hook = child;
      child.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: session, cwd, tool_name: tool, tool_input: input }));
    });
    if (name === 'claude') { waitingAtPrompt = false; atPrompt = null; draw(); }
    if (answer === 'no') { said = 'STOPPED'; draw(); await tell('Stop'); return; }
    if (answer.includes('"allow"')) {
      fs.writeFileSync(file, name === 'claude' ? 'ok' : '');
      await tell('PostToolUse', { tool_name: tool, tool_input: name === 'claude' ? input : { command: input.command }, tool_response: '' });
    } else if (!answer.includes('"deny"')) {
      if (gaveUp) return;
      waitingAtPrompt = true;
      draw();
      return;
    }
    // Once, Claude Code goes on to report the job in its outbox, as the real one did.
    if (name === 'claude' && !reported) {
      reported = true;
      const own = { file_path: path.join(process.env.AGENT_DIR, 'outbox', 'job-1-done.json'), content: '{}' };
      await new Promise((resolve) => {
        const child = spawn('/bin/sh', ['-c', hookLine()], { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
        child.on('close', resolve);
        child.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: session, cwd, tool_name: 'Write', tool_input: own }));
      });
    }
    said = 'DONE';
    draw();
    // One `Stop` for each turn.
    if (!gaveUp) await tell('Stop');
  }
  process.stdin.setRawMode(true);
  process.stdin.on('data', (chunk) => {
    const keys = chunk.toString();
    if (dialog === 'trust') {
      if (keys === '\x1b[B') onYes = true;
      else if (keys === '\r' && onYes) dialog = null;
      else if (keys === '\r') { dialog = 'refused'; process.stdout.write('\x1b[2J\x1b[H'); done("Claude Code didn't start because this folder isn't trusted."); }
      draw();
      return;
    }
    if (keys === '\x1b') {
      // A "No" ends the hook.
      if (atPrompt) { hook.kill('SIGTERM'); atPrompt('no'); return; }
      if (waitingAtPrompt) { waitingAtPrompt = false; said = 'STOPPED'; void tell('Stop'); }
      draw();
      return;
    }
    // A "Yes" leaves the hook running.
    if (atPrompt) { if (keys === '1') atPrompt('"allow"'); return; }
    for (const ch of keys) {
      if (ch === '\x15') typed = '';
      else if (ch === '\r') { const prompt = typed; typed = ''; if (prompt.includes('/outside/')) { said = 'working'; void turn(prompt); } } else typed += ch;
    }
    draw();
  });
  void tell('SessionStart', { source: 'startup' });
  draw();
}

// ── What the app's main process is told ──────────────────────────────────────

/** Loaded before the app. Real: it only reads the lock and idle time, as the app does (core/away.ts). Dry and
 *  pretended: it says nobody is there, and a dry run can put the office's clock ten minutes on. In every case it
 *  writes down, without changing what happens, each release and its reason, the desk readings and the hooks. */
const watch = (at) => `
const fs = require('node:fs');
const net = require('node:net');
const http = require('node:http');
const Module = require('node:module');
const { app, powerMonitor } = require('electron');
const real = Date.now;
const record = (ev, fields) => fs.appendFileSync(${JSON.stringify(TIMELINE)}, JSON.stringify({ t: new Date(real()).toISOString(), by: 'app', ev, ...fields }) + '\\n');
const listen = powerMonitor.on;
for (const name of ['lock-screen', 'unlock-screen', 'suspend', 'resume']) listen.call(powerMonitor, name, () => record('power', { name }));
const realState = powerMonitor.getSystemIdleState.bind(powerMonitor);
const realIdle = powerMonitor.getSystemIdleTime.bind(powerMonitor);
${DRY || PRETEND ? `const born = real();
// Your own lock and unlock would otherwise end the pretended absence.
powerMonitor.on = function (event, ...rest) { return /screen/.test(event) ? this : listen.call(this, event, ...rest); };
powerMonitor.getSystemIdleState = () => 'active';
powerMonitor.getSystemIdleTime = () => (fs.existsSync(${JSON.stringify(at('back'))}) || (${DRY} && real() - born < 4000) ? 0 : 600);` : ''}
${DRY ? `Date.now = () => real() + (fs.existsSync(${JSON.stringify(at('later'))}) ? 600000 : 0);` : ''}
${PRETEND ? `// No window and no focus: you may be using this Mac.
if (app.setActivationPolicy) app.setActivationPolicy('accessory');
app.on('browser-window-created', (_, w) => { w.show = () => {}; w.showInactive = () => {}; w.focus = () => {}; w.hide(); });` : ''}
// ReleaseWhy is not sent anywhere, so it is read where the built app lets a request go. In memory only.
const compile = Module.prototype._compile;
Module.prototype._compile = function (code, file) {
  if (file.endsWith('out/main/index.js')) {
    const where = 'if (!gone.length) return;\\n    if (why !== "closed") {';
    record('patched', { release: code.split(where).length === 2 });
    code = code.replace(where, 'if (!gone.length) return;\\n    globalThis.__released(why, gone.map((w) => ({ agent: w.agent, engine: w.engine, id: w.held.id.slice(0, 6), until: w.held.until - Date.now() })));\\n    if (why !== "closed") {');
  }
  return compile.call(this, code, file);
};
globalThis.__released = (why, gone) => record('release', { why, gone });
// The hooks: what each says and, for a held request, which end of its connection went first.
let conns = 0;
const told = (p) => ({ name: p.hook_event_name, agent: p.hive_agent, tool: p.tool_name, helper: p.agent_id });
const emit = net.Server.prototype.emit;
net.Server.prototype.emit = function (event, ...args) {
  const where = event === 'connection' && this.address();
  if (typeof where === 'string' && where.endsWith('.sock')) {
    const conn = args[0];
    const n = ++conns;
    let buffer = '';
    let permission = false;
    const first = (chunk) => {
      buffer += chunk;
      const nl = buffer.indexOf('\\n');
      if (nl === -1) return;
      conn.off('data', first);
      let p = {};
      try { p = JSON.parse(buffer.slice(0, nl)); } catch {}
      if (!p.hook_event_name) return;
      permission = p.hook_event_name === 'PermissionRequest';
      record('hook', { conn: n, ...told(p) });
    };
    conn.on('data', first);
    conn.on('end', () => { if (permission) record('held-conn', { conn: n, what: 'the hook ended its side' }); });
    conn.on('close', () => { if (permission) record('held-conn', { conn: n, what: 'closed' }); });
    const end = conn.end;
    conn.end = function (...rest) {
      if (permission) record('held-conn', { conn: n, what: typeof rest[0] === 'string' ? 'the app answered' : 'the app ended it with no decision' });
      return end.apply(this, rest);
    };
  }
  return emit.call(this, event, ...args);
};
const emitHttp = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, ...args) {
  if (event === 'request' && String(args[0].url).startsWith('/hook/')) {
    const chunks = [];
    args[0].on('data', (c) => chunks.push(c));
    args[0].on('end', () => { try { record('hook', { http: true, ...told(JSON.parse(Buffer.concat(chunks).toString())) }); } catch {} });
  }
  return emitHttp ? emitHttp.call(this, event, ...args) : net.Server.prototype.emit.call(this, event, ...args);
};
const loadTs = require(${JSON.stringify(path.join(ROOT, 'test/load-ts.cjs'))});
const { createAway } = loadTs('src/core/away.ts');
const away = createAway({ read: () => ({ locked: powerMonitor.getSystemIdleState(60) === 'locked', idleMs: powerMonitor.getSystemIdleTime() * 1000 }) });
app.whenReady().then(() => {
  powerMonitor.on('unlock-screen', () => away.unlocked(Date.now()));
  let last = '';
  let wrote = 0;
  setInterval(() => {
    const now = { away: away.away(Date.now()), idle: powerMonitor.getSystemIdleTime(), at: Date.now() };
    fs.writeFileSync(${JSON.stringify(at('desk.json'))}, JSON.stringify(now));
    // What the app is told, and what this Mac really reads (they differ only when the desk is pretended).
    const read = { away: now.away, state: powerMonitor.getSystemIdleState(60), idle: now.idle, realState: realState(60), realIdle: realIdle() };
    const key = [read.away, read.state, read.realState].join();
    if (key !== last || real() - wrote > 30000) { last = key; wrote = real(); record('desk', read); }
  }, 1000).unref();
});`;

// ── The phone (as test/phone-fixture.test.cjs has it) ────────────────────────

function apply(snapshot, change) {
  if (change.job) snapshot.jobs = [...snapshot.jobs.filter((j) => j.id !== change.job.id), change.job];
  else if (change.dropJob) snapshot.jobs = snapshot.jobs.filter((j) => j.id !== change.dropJob);
  else Object.assign(snapshot, change);
}

function connectPhone(url) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  // Loopback, with the office's own certificate.
  const ws = new WebSocket(`${url.replace('https', 'wss')}/office`, { origin: url, rejectUnauthorized: false });
  const phone = {
    ws, got: [], snapshot: null, closed: false,
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    sign: (o) => sign('sha256', Buffer.from(signedText(o)), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'),
    say: (m) => ws.send(JSON.stringify(m))
  };
  ws.on('message', (data) => {
    const m = JSON.parse(data.toString());
    if (!readFromOffice(m)) result.notes.push(`a message not of the protocol: ${m.t}`);
    phone.got.push(m);
    if (m.t === 'welcome') phone.snapshot = structuredClone(m.snapshot);
    if (m.t === 'update') apply(phone.snapshot, m.change);
    if (phone.snapshot) {
      const now = JSON.stringify({ approvals: phone.snapshot.approvals.map((a) => `${a.agent}:${a.id.slice(0, 6)}`), needs: phone.snapshot.needs.filter((n) => n.why).map((n) => `${n.agent}:${n.why}`) });
      if (now !== phone.last) record('phone', JSON.parse(now));
      phone.last = now;
    }
  });
  ws.on('error', (e) => result.notes.push(`phone connection: ${e.message}`));
  ws.on('close', () => { phone.closed = true; });
  return phone;
}

// ── The cost, from what the engines wrote down ───────────────────────────────

function jsonlUnder(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => (e.isDirectory() ? jsonlUnder(path.join(dir, e.name)) : e.isFile() && e.name.endsWith('.jsonl') ? [path.join(dir, e.name)] : []));
}
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

/** Tokens, calls and list price of each engine's sessions of this run. */
function usage(run) {
  const home = DRY ? run.ui.at() : os.homedir();
  const out = {};
  const add = (engine, model, t) => {
    const u = (out[engine] ??= { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, models: [] });
    const usd = estimateCostUsd(model, t);
    u.calls++;
    u.input += t.inputTokens;
    u.output += t.outputTokens;
    u.cacheRead += t.cacheReadTokens;
    u.cacheWrite += t.cacheWriteTokens;
    // An unknown model is counted at a dear one's price, and stops the run below.
    u.usd += usd ?? estimateCostUsd('claude-opus-4-1', t);
    if (!u.models.includes(model)) u.models.push(model);
  };
  const projects = path.join(home, '.claude', 'projects');
  const mark = path.basename(run.ui.at()).replace(/[^A-Za-z0-9]/g, '-');
  let dirs = [];
  try { dirs = fs.readdirSync(projects).filter((d) => d.includes(mark)); } catch { /* none yet */ }
  const calls = new Map();
  for (const file of dirs.flatMap((d) => jsonlUnder(path.join(projects, d)))) {
    for (const e of lines(file)) {
      const m = e.message;
      // One line for each block of an answer, all with the same ID and usage.
      if (e.type === 'assistant' && m?.usage && m.model !== '<synthetic>') calls.set(m.id, m);
    }
  }
  for (const { model, usage: u } of calls.values()) {
    add('claude', model, { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, cacheReadTokens: u.cache_read_input_tokens ?? 0, cacheWriteTokens: u.cache_creation_input_tokens ?? 0 });
  }
  for (const file of jsonlUnder(path.join(home, '.codex', 'sessions', 'office-species', codexHiveId(run.hive)))) {
    let model = ENGINES.codex.model;
    let before = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
    for (const e of lines(file)) {
      if (e.type === 'turn_context' && e.payload?.model) model = e.payload.model;
      const total = e.type === 'event_msg' && e.payload?.type === 'token_count' ? e.payload.info?.total_token_usage : null;
      if (!total) continue;
      const d = (k) => Math.max(0, (total[k] ?? 0) - (before[k] ?? 0));
      if (d('input_tokens') + d('output_tokens') > 0) {
        add('codex', model, { inputTokens: Math.max(0, d('input_tokens') - d('cached_input_tokens') - d('cache_write_input_tokens')), outputTokens: d('output_tokens'), cacheReadTokens: d('cached_input_tokens'), cacheWriteTokens: d('cache_write_input_tokens') });
      }
      before = total;
    }
  }
  return out;
}

const total = (cost) => Object.values(cost).reduce((sum, u) => sum + u.usd, 0);

/** Throw when the money, the number of calls or the model is not what was agreed. */
function checkBudget(run) {
  result.cost = usage(run);
  const spent = total(result.cost);
  if (spent > STOP_AT) throw new Error(`stopped: $${spent.toFixed(3)} is over ${STOP_AT.toFixed(3)} (cap $${CAP})`);
  for (const [name, u] of Object.entries(result.cost)) {
    if (u.calls > MAX_CALLS) throw new Error(`stopped: ${name} made ${u.calls} model calls`);
    const other = u.models.filter((m) => !String(m).startsWith(ENGINES[name].model));
    if (other.length) throw new Error(`stopped: ${name} ran ${other.join(', ')}, not ${ENGINES[name].model}`);
  }
}

// ── Calling the person back ──────────────────────────────────────────────────

/** A process of its own, so that no way of ending leaves somebody waiting: it speaks once the script has written how
 *  it went, or has died without writing it (then it also stops the app), or after an hour. A dry run writes the
 *  words to a file instead. */
function caller() {
  const fs = require('node:fs');
  const { spawnSync } = require('node:child_process');
  const [outcomeFile, script, app, log] = process.argv.slice(1);
  const deadline = Date.now() + 60 * 60_000;
  const read = () => { try { return fs.readFileSync(outcomeFile, 'utf8'); } catch { return ''; } };
  const alive = () => { try { process.kill(Number(script), 0); return true; } catch { return false; } };
  const timer = setInterval(() => {
    const dead = !alive();
    let outcome = read();
    if (!outcome && !dead && Date.now() < deadline) return;
    clearInterval(timer);
    if (!outcome) {
      outcome = dead ? 'It failed: the script stopped unexpectedly.' : 'It is taking far too long. Treat it as failed.';
      if (dead) { try { process.kill(-Number(app), 'SIGKILL'); } catch { /* gone */ } }
    }
    const words = `You can come back. ${outcome}`;
    if (log) return fs.appendFileSync(log, `${words}\n`);
    spawnSync('/usr/bin/osascript', ['-e', `display notification ${JSON.stringify(words.slice(0, 200))} with title "Live approval check" sound name "Glass"`], { timeout: 10_000 });
    for (let i = 0; i < 3; i++) {
      spawnSync('/usr/bin/say', [words.split(':')[0]], { timeout: 30_000 });
      if (i < 2) spawnSync('/bin/sleep', ['10']);
    }
  }, 1000);
}
const OUTCOME = `${REPORT.slice(0, -3)}.outcome.txt`;
let calling = false;
/** From here on the person may have left. */
function willCall(run) {
  if (calling || PRETEND) return;
  calling = true;
  spawn(process.execPath, ['-e', `(${caller})()`, OUTCOME, String(process.pid), String(run.ui.app.pid), DRY ? `${REPORT.slice(0, -3)}.called.txt` : ''],
    { detached: true, stdio: 'ignore' }).unref();
  // Heard while the person is still here, so that a muted Mac is noticed now and not an hour from now.
  say('You should hear this said aloud. If you do not, turn the sound up and start again.');
  if (!DRY && process.platform === 'darwin') spawnSync('/usr/bin/say', ['You can leave now. I will call you back when the check ends.'], { timeout: 20_000 });
}

// ── Running it ───────────────────────────────────────────────────────────────

/** Wait for `probe`, looking at the money all the while. Null when the time is up. */
async function waitFor(run, probe, ms) {
  let looked = 0;
  for (const end = Date.now() + ms; ;) {
    const got = await probe();
    if (got) return got;
    if (run.phone?.closed) throw new Error('the phone lost its connection');
    if (run.ui.app.exitCode !== null) throw new Error('the app quit');
    if (Date.now() - looked > 3000) { looked = Date.now(); checkBudget(run); }
    if (Date.now() > end) return null;
    await sleep(250);
  }
}
const must = async (run, what, probe, ms = 90_000) => {
  const got = await waitFor(run, probe, ms);
  if (!got) throw new Error(`timed out waiting for ${what}`);
  return got;
};

const desk = (run) => { try { return JSON.parse(fs.readFileSync(run.ui.at('desk.json'), 'utf8')); } catch { return null; } };

/** Until the app's own rule says that nobody is here. */
async function nobody(run) {
  willCall(run);
  if (desk(run)?.away) return;
  say('WAITING for you to leave: lock the screen (Ctrl+Cmd+Q), or touch nothing for 2 minutes. Up to 20 minutes.');
  let said = Date.now();
  await must(run, 'nobody at the desk', async () => {
    if (Date.now() - said > 30_000) { said = Date.now(); say(`still waiting (idle ${desk(run)?.idle ?? '?'} s)`); }
    return desk(run)?.away;
  }, AWAY_WAIT_MS);
  say('nobody is at the desk');
}

/** The rows on an agent's screen now. */
async function screen(run, name) {
  const term = (run.terms[name] ??= new Terminal({ cols: 140, rows: 40, allowProposedApi: true }));
  const data = await run.ui.run(`window.raw?.[${JSON.stringify(`pty-${ENGINES[name].agent}`)}]?.splice(0).join('') ?? ''`);
  await new Promise((resolve) => term.write(data, resolve));
  const buffer = term.buffer.active;
  return Array.from({ length: term.rows }, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '');
}
/** The input box's text, or null when something else is in front of it. The text may be only a suggestion the
 *  engine shows there in grey, which is not typed and goes as soon as something is. */
function composer(name, rows) {
  if (ENGINES[name].command === 'codex') {
    const at = rows.findLastIndex((r) => r.startsWith('›'));
    if (at < 0 || promptOnScreen(rows) || /^› \d+\./.test(rows[at])) return null;
    const blank = rows.findIndex((r, i) => i > at && !r.trim());
    return rows.slice(at, blank < 0 ? rows.length : blank).join('\n').replace(/^›\s?/, '');
  }
  const box = inputBoxText(rows);
  return box === null || promptOnScreen(rows) || !/^\s*❯(?!\s*\d+\. )/.test(box) ? null : box.replace(/^\s*❯\s?/, '');
}
const squeezed = (text) => String(text).replace(/\s+/g, '');

/** Claude Code's question about a folder it hasn't seen. It opens on "No, exit", so Enter waits for "Yes" to be marked.
 *  Only ever answered for a folder of this run. */
async function trust(run, name, rows) {
  const all = rows.join('\n');
  if (!/Trust\s*this\s*(folder|repository)|Trust\s*and\s*continue/i.test(all) || !squeezed(all).includes(path.basename(run.ui.at()))) return false;
  const marked = (r) => r.find((l) => /^\s*[❯›]/.test(l)) ?? '';
  await sleep(1500);
  if (!/Yes|Trust/.test(marked(await screen(run, name)))) {
    await press(run, name, '\x1b[B');
    await sleep(1500);
  }
  if (!/Yes|Trust/.test(marked(await screen(run, name)))) return false;
  await press(run, name, '\r');
  result.notes.push(`${name}: answered its question about trusting the folder`);
  await sleep(1500);
  return true;
}

/** Stop here, with what is on the screen, unless the engine shows its input box and nothing in front of it. */
async function atComposer(run, name, ms = 90_000) {
  let rows = [];
  let since = 0;
  const got = await waitFor(run, async () => {
    rows = await screen(run, name);
    if (await trust(run, name, rows)) return false;
    if (composer(name, rows) === null) { since = 0; return false; }
    since ||= Date.now();
    return Date.now() - since >= QUIET_MS;
  }, ms);
  if (got) return;
  const file = `${REPORT.slice(0, -3)}-${name}.screen.txt`;
  fs.writeFileSync(file, rows.join('\n'));
  throw new Error(`${name} is not at its input box, so nothing was asked of it. What it shows is in ${file}: ${rows.filter((r) => r.trim()).slice(-8).join(' / ').slice(0, 500)}`);
}

/** Ctrl+U until the box stops changing: one takes one row of a wrapped text, and none takes a suggestion. */
async function clear(run, name) {
  let before;
  for (let i = 0; i < 10; i++) {
    const now = composer(name, await screen(run, name));
    if (now === before) return;
    before = now;
    await press(run, name, '\x15');
    await sleep(500);
  }
}

/** Type into the input box, and see that it is there. */
async function type(run, name, text) {
  await clear(run, name);
  await press(run, name, text);
  const tail = squeezed(text).slice(-20);
  let rows = [];
  // Our text to its end, and nothing in the box that isn't ours.
  const ours = async () => {
    rows = await screen(run, name);
    const box = squeezed(composer(name, rows) ?? '');
    return box.includes(tail) && squeezed(text).includes(box);
  };
  if (!await waitFor(run, ours, 15_000)) {
    const file = `${REPORT.slice(0, -3)}-${name}.screen.txt`;
    fs.writeFileSync(file, rows.join('\n'));
    throw new Error(`${name}: what was typed is not in its input box; its screen is in ${file}`);
  }
}
const press = (run, name, keys) => run.ui.run(`window.cth.writePty(${JSON.stringify(`pty-${ENGINES[name].agent}`)}, ${JSON.stringify(keys)}).then(() => true)`);

/** At work: what both show while a turn runs, or Claude Code's spinner. */
const busy = (rows) => rows.some((r) => /esc\s*to\s*interrupt/i.test(r) || /^\s*[·✢✳✶✻✽*]\s+\p{Lu}[\p{L}-]*…/u.test(r));

/** No turn under way for a while, and it holds nothing. Not "the screen stands still": Claude Code's welcome is
 *  animated for minutes (falling snow, in December), above an input box that is ready. */
async function quiet(run, name, ms = 120_000) {
  let last = '';
  let since = Date.now();
  await must(run, `${name} to be done`, async () => {
    // Something it asked for by itself, as when it starts: nothing but the marker is ever allowed.
    const own = heldFor(run, name);
    if (own?.action) {
      result.notes.push(`${name}: denied a request of its own: ${own.tool} ${JSON.stringify(own.action.input).slice(0, 300)}`);
      await decide(run, own, 'deny');
    }
    const rows = await screen(run, name);
    const now = JSON.stringify([composer(name, rows), usage(run)[name]?.calls]);
    if (now !== last || busy(rows)) { last = now; since = Date.now(); }
    return Date.now() - since >= QUIET_MS && !run.phone.snapshot.approvals.some((a) => a.agent === ENGINES[name].agent);
  }, ms);
}

const heldFor = (run, name) => run.phone.snapshot.approvals.find((a) => a.agent === ENGINES[name].agent);
const deskNeed = (run, name, from) => run.phone.snapshot.needs.find((n) => n.agent === ENGINES[name].agent && n.why && n.since >= from - 1000);

/** Is what is asked exactly the harmless thing asked for? Nothing else is ever allowed. */
function expected(name, request, file) {
  const input = request.action?.input;
  if (request.tool !== ENGINES[name].tool || !input) return false;
  // /var is a link to /private/var on a Mac, and either name may come back.
  const same = (text) => String(text).replaceAll('/private/var/', '/var/');
  if (name === 'claude') return same(input.file_path) === same(file) && String(input.content).trim() === 'ok';
  return same(input.command).replace(/["']/g, '').trim() === `touch ${same(file)}`;
}

async function decide(run, request, decision) {
  const id = randomBytes(12).toString('base64url');
  run.phone.say({ t: 'command', id, expires: run.phone.officeNow() + 20_000, do: { a: 'approve', approval: request.id, digest: request.action.digest, decision } });
  const outcomes = () => run.phone.got.filter((m) => m.t === 'outcome' && m.id === id);
  await waitFor(run, async () => outcomes().find((m) => m.stage !== 'acknowledged'), 90_000);
  return outcomes().map((m) => [m.stage, m.reason, m.detail?.handed ? 'handed' : ''].filter(Boolean).join(' '));
}

/** Type the prompt and wait for the request to reach the phone. It waits out anybody who turns up at the desk. */
async function ask(run, name, there = false) {
  const engine = ENGINES[name];
  const file = run.marker(name);
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (!there) await nobody(run);
    await quiet(run, name);
    // Typed text could answer a prompt left in the terminal, so that is closed first.
    if (composer(name, await screen(run, name)) === null) {
      await press(run, name, '\x1b');
      await quiet(run, name);
    }
    await atComposer(run, name);
    fs.rmSync(file, { force: true });
    const from = Date.now();
    await type(run, name, engine.prompt(file));
    await sleep(1000);
    await press(run, name, '\r');
    let enter = Date.now() + 5000;
    let unexpected = 0;
    const got = await waitFor(run, async () => {
      const request = heldFor(run, name);
      if (request) {
        if (expected(name, request, file)) return { request };
        result.notes.push(`${name}: denied a request that wasn't asked for: ${request.tool} ${JSON.stringify(request.action?.input).slice(0, 300)}`);
        if (++unexpected > 2) throw new Error(`${name} kept asking for other things`);
        await decide(run, request, 'deny');
        return null;
      }
      const need = deskNeed(run, name, from);
      if (need) return { need };
      // The first Enter may have landed while the text was still being drawn.
      if (Date.now() > enter) {
        enter = Infinity;
        if (squeezed(composer(name, await screen(run, name)) ?? '').includes(squeezed(path.basename(file)))) await press(run, name, '\r');
      }
      return null;
    }, 150_000);
    if (got?.request) {
      // The stand-in's turn ends while its request is held: nothing is answered before that.
      if (DRY && name === 'codex') await must(run, 'the stand-in to end its turn', async () => gaveUp(name, from), 30_000);
      return { ...got, file, from };
    }
    if (!got) throw new Error(`${name} asked for nothing within 150 s`);
    // Somebody at the desk, or the model asked for something else first, or in a form a phone may not answer.
    result.notes.push(`${name}: a request stayed at the desk (${got.need.why}), attempt ${attempt}`);
    if (got.need.why === 'engine') throw new Error(`${name}: the app says its engine takes no answers`);
    say(`${name}: it asked in the terminal instead (${got.need.why}). Cancelling and trying again.`);
    await press(run, name, '\x1b');
  }
  throw new Error(`${name}: not held in 3 tries`);
}

function add(name, what, checks, more = {}) {
  const ok = Object.values(checks).every(Boolean);
  result.cases.push({ engine: name, what, ok, checks, ...more });
  say(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}${ok ? '' : ` ${JSON.stringify(checks)}`}`);
}

/** Allowed or denied from the phone. */
async function answered(run, name, what, decision, before) {
  const { request, file } = await ask(run, name);
  const outcomes = await decide(run, request, decision);
  await quiet(run, name);
  add(name, what, {
    held: true,
    'a new request': request.id !== before,
    'the phone was told "applied"': outcomes.some((o) => o.startsWith('applied')),
    [decision === 'allow' ? 'the marker was written' : 'no marker was written']: fs.existsSync(file) === (decision === 'allow'),
    'gone from the phone': !heldFor(run, name)
  }, { outcomes });
  checkBudget(run);
  return request.id;
}

/** Has Codex given up on a request asked since `from`, and ended its turn? A stand-in names itself as `helper` does. */
const gaveUp = (name, from) => name === 'codex' && timeline().some((e) => e.ev === 'hook' && e.name === 'Stop' && (e.agent ?? e.helper) === ENGINES[name].agent && Date.parse(e.t) >= from);

/** Held, gone back to the terminal without an answer: how, and what is left there. */
async function returned(run, name, what, held, why) {
  const { request, file, from, at } = held;
  const need = await waitFor(run, async () => !heldFor(run, name) && deskNeed(run, name, from), 30_000);
  await sleep(QUIET_MS);
  const rows = await screen(run, name);
  const terminal = rows.join('\n');
  const seconds = Math.round((Date.now() - at) / 1000);
  const native = promptOnScreen(rows) || ENGINES[name].nativePrompt.test(terminal);
  // Codex may have given up and ended its turn: then no prompt is left, and the app has to say the request was dropped.
  const over = gaveUp(name, from);
  const expect = over ? 'dropped' : why;
  if (!native && !over) {
    const file_ = `${REPORT.slice(0, -3)}-${name}-${why}.terminal.txt`;
    fs.writeFileSync(file_, terminal);
    result.notes.push(`${name}: no native prompt recognised; the terminal's end is in ${file_}`);
  }
  add(name, what, {
    held: true,
    [`released because "${expect}"`]: need?.why === expect,
    'gone from the phone': !heldFor(run, name),
    'no marker was written': !fs.existsSync(file),
    ...(over ? {} : { 'the engine asks in its terminal': native })
  }, { seconds, ID: request.id.slice(0, 6) });
  await press(run, name, '\x1b');
}

/** The hook processes of this office that wait for an answer, seen from outside: when each starts and when it is gone. */
function watchHooks(run) {
  const mark = path.basename(run.ui.at());
  const seen = new Set();
  return setInterval(() => {
    const ps = spawnSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).stdout ?? '';
    const now = new Set(ps.split('\n').filter((l) => l.includes('cth-hook.cjs') && l.includes('--permission') && l.includes(mark)).map((l) => l.trim().split(/\s+/)[0]));
    for (const pid of now) if (!seen.has(pid)) { seen.add(pid); record('hook-process', { pid, what: 'started' }); }
    for (const pid of seen) if (!now.has(pid)) { seen.delete(pid); record('hook-process', { pid, what: 'gone' }); }
  }, 500);
}

const releasesSince = (name, from) => timeline().filter((e) => e.ev === 'release' && Date.parse(e.t) >= from && e.gone.some((g) => g.agent === ENGINES[name].agent));

async function timeouts(run) {
  for (let attempt = 1; ; attempt++) {
    const held = {};
    const since = Date.now();
    for (const name of NAMES) held[name] = { ...await ask(run, name), at: Date.now() };
    say(`both held. Nobody answers: they run out in ${PHONE_LIMITS.holdMs / 60_000} minutes. Stay away.`);
    if (DRY) fs.writeFileSync(run.ui.at('later'), '');
    const gone = {};
    await must(run, 'both to be let go', async () => {
      for (const name of NAMES) {
        if (heldFor(run, name)) continue;
        gone[name] ??= { at: Date.now() };
        // What the terminal shows a little after its request left the phone.
        if (!gone[name].shown && Date.now() - gone[name].at > (DRY ? 0 : 15_000)) {
          gone[name].shown = true;
          fs.writeFileSync(`${REPORT.slice(0, -3)}-${name}-at-release.terminal.txt`, (await screen(run, name)).join('\n'));
        }
      }
      return NAMES.every((n) => !heldFor(run, n));
    }, PHONE_LIMITS.holdMs + 60_000);
    await sleep(2000);
    // Somebody at the desk lets everything go, whichever request the script happens to look at.
    const came = NAMES.some((n) => releasesSince(n, since).some((e) => e.why === 'back'));
    if (came) {
      if (attempt >= TIMEOUT_TRIES) throw new Error(`somebody came to the desk during the timeout, ${TIMEOUT_TRIES} times`);
      result.notes.push(`somebody came to the desk while the timeout was waited for (try ${attempt}): done again`);
      say('you came back too early. Cancelling, and starting the timeout again.');
      for (const name of NAMES) await press(run, name, '\x1b');
      if (DRY) fs.rmSync(run.ui.at('later'));
      continue;
    }
    for (const name of NAMES) {
      if (!DRY && !result.cost[name]) throw new Error(`stopped: no usage figures for ${name}, so its cost can't be bounded`);
      await returned(run, name, TIMEOUTS_ONLY ? 'held while away, then runs out of time' : 'asks again after the no, then runs out of time', held[name], 'timed-out');
      const s = result.cases.at(-1).seconds;
      if (!DRY && s < PHONE_LIMITS.holdMs / 1000 - 30) add(name, 'the hold lasted its whole time', { [`not ended early, after ${s} s`]: false });
    }
    if (DRY) fs.rmSync(run.ui.at('later'));
    return;
  }
}

/** A sound and a notice, which a locked screen still lets be heard. */
function call(words) {
  say(words);
  process.stdout.write('\x07');
  if (DRY || process.platform !== 'darwin') return;
  spawnSync('/usr/bin/osascript', ['-e', `display notification ${JSON.stringify(words)} with title "Live approval check" sound name "Glass"`], { timeout: 10_000 });
  spawnSync('/usr/bin/say', ['Live approval check. Please come back to the computer now.'], { timeout: 20_000 });
}

async function comingBack(run) {
  for (let attempt = 1; attempt <= BACK_TRIES; attempt++) {
    const held = {};
    for (const name of NAMES) held[name] = { ...await ask(run, name), at: Date.now() };
    let called = 0;
    const came = await waitFor(run, async () => {
      // Claude Code's stays with the phone too: its prompt has been there all the time.
      if (NAMES.every((n) => n === 'claude' || !heldFor(run, n))) return true;
      if (Date.now() - called > 45_000) { called = Date.now(); call('COME BACK NOW: unlock the screen, or move the mouse. Then leave it alone for a moment.'); }
      // The pretended desk of a dry run.
      if (DRY) fs.writeFileSync(run.ui.at('back'), '');
      return false;
    }, PHONE_LIMITS.holdMs - 45_000);
    if (came) {
      await sleep(3000);
      add('claude', 'came back to the desk', {
        'still with the phone': heldFor(run, 'claude')?.id === held.claude.request.id, 'its prompt is there': promptOnScreen(await screen(run, 'claude')),
        'no marker was written': !fs.existsSync(held.claude.file)
      });
      await press(run, 'claude', '\x1b');
      await returned(run, 'codex', 'came back to the desk', held.codex, 'at-desk');
      say('done with the desk. You can use the computer again.');
      return;
    }
    say('nobody came in time: cancelling, and asking once more');
    for (const name of NAMES) {
      await must(run, 'the hold to end', async () => !heldFor(run, name), 90_000);
      await sleep(2000);
      await press(run, name, '\x1b');
    }
  }
  for (const name of NAMES) add(name, 'came back to the desk', { 'somebody came back (not run)': false });
}

/** With somebody at the desk all the time: answered from the phone, and in the terminal. */
async function atDesk(run) {
  fs.writeFileSync(run.ui.at('back'), '');
  await must(run, 'somebody at the desk', async () => desk(run)?.away === false, 10_000);
  const name = 'claude';
  const both = async () => {
    const asked = await ask(run, name, true);
    // Its own notice comes about 6 seconds after it asks.
    await must(run, 'its notice', async () => timeline().some((e) => e.ev === 'hook' && e.name === 'Notification' && Date.parse(e.t) >= asked.from), 30_000);
    // Longer than the app waits for that notice.
    await sleep(20_000);
    return { ...asked, native: promptOnScreen(await screen(run, name)), held: heldFor(run, name)?.id === asked.request.id };
  };
  const a = await both();
  const outcomes = await decide(run, a.request, 'allow');
  await sleep(2000);
  add(name, 'asked at the desk, and allowed from the phone', {
    'the phone and the terminal both had it': a.held && a.native, 'the phone was told "applied"': outcomes.some((o) => o.startsWith('applied')),
    'the marker was written': fs.existsSync(a.file), 'its prompt is gone': !promptOnScreen(await screen(run, name))
  }, { outcomes });
  checkBudget(run);

  const b = await both();
  await press(run, name, '1');
  const left = await waitFor(run, async () => heldFor(run, name)?.id !== b.request.id, 3000);
  const ran_ = await waitFor(run, async () => fs.existsSync(b.file), 20_000);
  add(name, 'asked at the desk, and answered in the terminal', {
    'the phone and the terminal both had it': b.held && b.native, 'it left the phone': !!left, 'the marker was written': !!ran_
  });
  checkBudget(run);

  // Codex shows nothing meanwhile, so it takes the choice in Settings.
  const { state } = await run.ui.run('window.cth.phoneAlways(true)');
  const c = await ask(run, 'codex', true);
  const nothing = !promptOnScreen(await screen(run, 'codex'));
  const got = await decide(run, c.request, 'allow');
  const wrote = await waitFor(run, async () => fs.existsSync(c.file), 20_000);
  add('codex', 'asked at the desk with the setting on, and allowed from the phone', {
    'the setting is on': state.always, 'its terminal showed no prompt': nothing,
    'the phone was told "applied"': got.some((o) => o.startsWith('applied')), 'the marker was written': !!wrote
  }, { outcomes: got });
}

/** The person's own files that nothing here should change. */
const OWN = ['.claude/settings.json', '.claude/CLAUDE.md', '.codex/config.toml', '.codex/hooks.json'];
const hashes = () => Object.fromEntries(OWN.map((f) => {
  try { return [f, createHash('sha256').update(fs.readFileSync(path.join(os.homedir(), f))).digest('hex')]; } catch { return [f, 'none']; }
}));

async function scenario() {
  const run = { phone: null, terms: {} };
  let office;
  run.ui = await launch({
    real: !DRY, seconds: 3600, watch,
    env: { MD_PHONE_LOOPBACK: '1', DISABLE_AUTOUPDATER: '1' },
    config: (at) => {
      // `STAND_IN_DIALOG=codex --dry-run` puts a dialog nobody knows in front of that engine: the run has to say so.
      if (DRY && process.env.STAND_IN_DIALOG) fs.writeFileSync(at(`stuck-${process.env.STAND_IN_DIALOG}`), '');
      // The stand-ins go over the ones launch made.
      if (DRY) for (const name of NAMES) fs.writeFileSync(at('bin', name), `#!${process.execPath}\n(${standIn})();\n`, { mode: 0o755 });
      return { onboardingComplete: true, harnessHome: at('office'), language: 'en', autoMode: false, autoUpdate: false, semanticMemory: false, defaultModel: ENGINES.claude.model };
    }
  });
  const { ui } = run;
  run.hive = ui.at('office', 'hive');
  fs.mkdirSync(ui.at('outside'));
  // With links followed, as the engines name it.
  const outside = fs.realpathSync(ui.at('outside'));
  run.marker = (name) => path.join(outside, `marker-${name}.txt`);
  // Nobody opens the office floor, so no orchestrator starts and nothing runs but the two asked for here.
  office = { ...ui, forget: () => {} };
  let awake;
  const stopAll = async () => {
    run.phone?.ws.terminate();
    awake?.kill();
    result.notes.push(`processes left over and stopped: ${await closeOffice(office)}`);
  };
  run.stop = stopAll;
  current = run;

  if (!DRY && !START_ONLY && process.platform === 'darwin') awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
  await ui.until('the window', () => ui.run('!!window.cth'));
  await must(run, 'the desk to be read', async () => desk(run));
  const on = await ui.run(`window.cth.phoneTurnOn({ address: '127.0.0.1' })`);
  assert.ok(!on.error && on.state.url, `phone access didn't turn on: ${on.error}`);
  const { url } = on.state;
  assert.match(url, /^https:\/\/127\.0\.0\.1:\d+$/);
  const open = spawnSync('lsof', ['-nP', '-a', '-g', String(ui.app.pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.startsWith('n') && !/^n(127\.|\[::1\])/.test(l));
  assert.deepEqual(open, [], 'something listens beyond loopback');
  const code = (await ui.run(`window.cth.phoneCode(true)`)).state.code.code;
  const phone = connectPhone(url);
  run.phone = phone;
  const first = (t) => must(run, `"${t}" at the phone`, async () => phone.got.find((m) => m.t === t));
  await first('hello');
  phone.say({ t: 'pair', code, publicKey: phone.publicKey, platform: 'other' });
  await first('pairing');
  const waiting = await must(run, 'the pairing request', async () => (await ui.run(`window.cth.phoneState()`)).waiting);
  await ui.run(`window.cth.phoneConfirm(${JSON.stringify(waiting.request ?? waiting.id)}, 'Live check')`);
  const welcome = await first('welcome');
  const skew = welcome.time - Date.now();
  phone.officeNow = () => Date.now() + skew;
  const device = (await ui.run(`window.cth.phoneState()`)).phones[0].id;
  await ui.run(`window.cth.phonePermit(${JSON.stringify(device)}, ['command', 'approve'])`);
  say('the phone is paired and may approve');

  await must(run, 'the app to know that both engines take answers', async () => NAMES.every((n) => phone.snapshot.features[n]?.approvals.state === 'available'), 120_000);
  // Both engines are started and seen at their input boxes before anybody is asked to leave.
  await ui.run('window.raw = {}; true');
  for (const name of NAMES) {
    const { agent, command } = ENGINES[name];
    const args = [...ENGINES[name].args, ...(name === 'codex' && !DRY ? ownMcpOff() : [])];
    const cwd = ui.at(`project-${agent}`);
    fs.mkdirSync(cwd);
    execFileSync('git', ['init', '-q', cwd]);
    const pty = `pty-${agent}`;
    await ui.run(`(() => { const id = ${JSON.stringify(pty)}; window.raw[id] = []; window.cth.onPtyData(id, (d) => window.raw[id].push(d)); return true; })()`);
    // The start runs a line with flags, and a folder, only when a person set them.
    await ui.run(`window.cth.agentSetLaunch(${JSON.stringify(agent)}, ${JSON.stringify({ command: [command, ...args.map((a) => (/^[\w./:=@-]+$/.test(a) ? a : `'${a}'`))].join(' '), provider: name })}, { folder: ${JSON.stringify(cwd)} })`);
    const spawned = await ui.run(`window.cth.spawnPty(${JSON.stringify({ id: pty, cwd, command, provider: name, args, cols: 140, rows: 40, hive: { id: agent, name: agent, provider: name, cwd } })}).then((r) => r.ok || r.error)`);
    assert.equal(spawned, true, `${name} didn't start: ${spawned}`);
    say(`${name} started as ${agent}`);
  }
  for (const name of NAMES) {
    await atComposer(run, name, 120_000);
    // Codex takes a first turn by itself.
    await quiet(run, name);
    await atComposer(run, name);
    await type(run, name, ENGINES[name].prompt(run.marker(name)));
    await clear(run, name);
    await atComposer(run, name);
    say(`ok   ${name} is at its input box, and takes typed text`);
  }
  if (START_ONLY) {
    await sleep(3000);
    checkBudget(run);
    for (const name of NAMES) add(name, 'starts, and reaches its input box', { 'trust answered or not asked': true, 'at its input box': true, 'the app says it takes answers': phone.snapshot.features[name]?.approvals.state === 'available' });
    assert.deepEqual(ui.errors, [], 'the app reported errors');
    return;
  }
  run.hooks = watchHooks(run);
  await nobody(run);
  // Forced failures, to see that the person is still called back.
  if (DRY && process.env.DRY_FAIL === 'error') throw new Error('a failure forced by DRY_FAIL');
  if (DRY && process.env.DRY_FAIL === 'crash') setImmediate(() => { throw new Error('a crash forced by DRY_FAIL'); });
  if (DRY && process.env.DRY_FAIL === 'kill') process.kill(process.pid, 'SIGKILL');
  if (DRY && process.env.DRY_FAIL === 'signal') process.kill(process.pid, 'SIGINT');
  if (DRY && ['crash', 'signal'].includes(process.env.DRY_FAIL)) await sleep(60_000);

  if (AT_DESK) {
    await atDesk(run);
    checkBudget(run);
    assert.deepEqual(ui.errors, [], 'the app reported errors');
    return;
  }
  for (const name of TIMEOUTS_ONLY ? [] : NAMES) {
    const first_ = await answered(run, name, 'held while away and allowed once', 'allow');
    if (!DRY && !result.cost[name]) throw new Error(`stopped: no usage figures for ${name}, so its cost can't be bounded`);
    await answered(run, name, 'the same again asks again, and is denied', 'deny', first_);
  }
  await timeouts(run);
  if (!PRETEND) await comingBack(run);
  checkBudget(run);
  assert.deepEqual(ui.errors, [], 'the app reported errors');
}

function report() {
  const spent = total(result.cost);
  const money = (n) => `$${n.toFixed(4)}`;
  const text = [
    `# Live approval check${DRY ? ' (dry run: stand-in engines, a pretended desk)' : PRETEND ? ' (real engines, a pretended desk)' : ''}${START_ONLY ? ' (start only: no request)' : AT_DESK ? ' (with somebody at the desk)' : TIMEOUTS_ONLY ? ' (the timeout and coming-back cases only)' : ''}`,
    '',
    `Run ${started.toISOString()}, ${Math.round((Date.now() - started) / 60_000)} min. Commit ${execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()}. ${result.ended}`,
    '',
    ...NAMES.map((n) => `- ${n}: ${result.versions[n]}, \`${ENGINES[n].model}\``),
    '',
    '| Engine | Case | Result | Checks |',
    '| --- | --- | --- | --- |',
    ...result.cases.map((c) => `| ${c.engine} | ${c.what} | ${c.ok ? 'pass' : 'FAIL'} | ${Object.entries(c.checks).map(([k, v]) => `${v ? '' : 'NOT '}${k}`).join('; ')}${c.seconds !== undefined ? ` (after ${c.seconds} s)` : ''}${c.outcomes ? ` (${c.outcomes.join(', ')})` : ''} |`),
    '',
    `## Cost at list price${DRY ? ' (made-up figures)' : ''}: about ${money(spent)} of $${CAP}`,
    '',
    '| Engine | Calls | Input | Cache read | Cache write | Output | At list price |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...Object.entries(result.cost).map(([n, u]) => `| ${n} | ${u.calls} | ${u.input} | ${u.cacheRead} | ${u.cacheWrite} | ${u.output} | ${money(u.usd)} |`),
    '',
    'Both run on sign-ins, so these are equivalents. Calls the engines do not write in a session file are not counted.',
    '',
    ...result.notes.map((n) => `- ${n}`),
    ...timeline().filter((e) => e.ev === 'release').map((e) => `- ${e.t.slice(11, 23)}Z let go (${e.why}): ${e.gone.map((g) => `${g.agent} ${g.id}, ${Math.round(g.until / 1000)} s of the hold left`).join('; ')}`),
    `- timeline: ${TIMELINE}`,
    ''
  ].join('\n');
  fs.writeFileSync(REPORT, text);
}

let current = null;
let ending = false;
async function end(why, code) {
  if (ending) return;
  ending = true;
  result.ended = why;
  // Said before anything is closed, so that closing can't delay it.
  if (calling) {
    const failed = result.cases.filter((c) => !c.ok).length;
    fs.writeFileSync(OUTCOME, code ? `It failed: ${failed ? `${failed} of ${result.cases.length} cases` : 'it did not finish'}.` : `It finished: all ${result.cases.length} cases passed.`);
  }
  try {
    if (current) {
      try { result.cost = usage(current); } catch { /* keep what was last read */ }
      if (code) {
        for (const name of NAMES) {
          const screenText = await screen(current, name).catch(() => '');
          fs.writeFileSync(`${REPORT.slice(0, -3)}-${name}.terminal.txt`, Array.from(screenText).join('\n'));
        }
        fs.writeFileSync(`${REPORT.slice(0, -3)}-app.log`, current.ui.log().slice(-6000));
      }
      await current.stop();
    }
    if (result.before) {
      const after = hashes();
      const changed = OWN.filter((f) => after[f] !== result.before[f]);
      result.notes.push(changed.length ? `CHANGED during the run: ${changed.join(', ')}` : `unchanged: ${OWN.map((f) => `~/${f}`).join(', ')}`);
    }
  } finally {
    report();
    say(`${why}\nresult: ${REPORT}`);
    process.exit(code);
  }
}

async function main() {
  assert.ok(fs.existsSync(path.join(ROOT, 'out/main/index.js')) && fs.existsSync(path.join(ROOT, 'out/phone/index.html')), 'build the app first: npm run build && npm run build:phone');
  assert.ok(CAP > 0, '--cap needs a number above 0');
  fs.mkdirSync(OUT, { recursive: true });
  for (const name of NAMES) result.versions[name] = DRY ? 'stand-in' : version(ENGINES[name].command);
  if (!DRY) result.before = hashes();
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, (error) => { console.error(error); void end(`Did not finish: ${String(error?.message ?? error).split('\n')[0]}`, 1); });
  }
  for (const [signal, number] of [['SIGHUP', 1], ['SIGINT', 2], ['SIGTERM', 15]]) process.on(signal, () => void end(`stopped by ${signal}`, 128 + number));
  say(`${DRY ? 'DRY RUN, free' : `PAID run, cap $${CAP}`}${START_ONLY ? ', start only' : TIMEOUTS_ONLY ? ', timeout and coming-back cases only' : ''}: ${NAMES.map((n) => `${n} ${result.versions[n]}`).join(', ')}`);
  await scenario();
  const failed = result.cases.filter((c) => !c.ok).length;
  await end(failed ? `Finished: ${failed} of ${result.cases.length} cases failed.` : `Finished: all ${result.cases.length} cases passed.`, failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  void end(`Did not finish: ${error.message.split('\n')[0]}`, 1);
});
