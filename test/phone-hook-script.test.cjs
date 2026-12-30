'use strict';
// The hook script for permission requests, as the app writes it and starts it,
// against a real HookServer: an answer comes out only when somebody gave one,
// and every other way it can end is exit code 0 with no output.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HOOK_SHIM } = loadTs('src/main/hive.ts');
const { HookServer } = loadTs('src/core/hookServer.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');
const { createApprovalDesk, ALLOW } = loadTs('src/core/approvals.ts');
const { createApprovalRoute, hooksApprovals } = loadTs('src/core/permissionHook.ts');

const POSIX = process.platform !== 'win32';
let dir;
let script;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph13-'));
  script = path.join(dir, 'cth-hook.cjs');
  fs.writeFileSync(script, HOOK_SHIM);
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let sockets = 0;
const socketPath = () => (POSIX ? path.join(dir, `${++sockets}.sock`) : `\\\\.\\pipe\\ph13-${process.pid}-${++sockets}`);
const REQUEST = { hook_event_name: 'PermissionRequest', session_id: 's1', cwd: '/w', tool_name: 'Bash', tool_input: { command: 'ls' } };

/** One run of the script. `done` is what the engine sees of it. */
function run(t, sock, payload = REQUEST, { env = {}, args = ['--permission'], file = script, end = true } = {}) {
  const child = spawn(process.execPath, [file, ...args], {
    env: { PATH: process.env.PATH, AGENT_ID: 'pig', ...(sock ? { HIVE_SOCK: sock } : {}), ...env }, stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.resume();
  child.stdin.on('error', () => {});
  child.done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, out })));
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (end) child.stdin.end(text); else child.stdin.write(text);
  return child;
}
const NOTHING = { code: 0, signal: null, out: '' };
const until = async (what, ms = 10_000) => {
  const stop = Date.now() + ms;
  while (!what()) {
    if (Date.now() > stop) throw new Error(`waited for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

/** The office's side: a real server, with a real desk that holds everything a phone could answer. */
async function office(t, over = {}) {
  const sock = socketPath();
  const o = { on: true, away: true, settled: [], desk: {}, seen: [] };
  const registry = { godId: null, agents: { pig: { provider: 'claude' }, cat: { provider: 'codex' }, old: { provider: 'claude', archived: true }, gem: { provider: 'gemini' } } };
  const hive = { appendLog() {}, isGod: () => false, recordSession() {}, registry: () => registry, sockPath: () => sock };
  o.control = new ControlRegistry();
  o.server = new HookServer(hive, () => null, () => ({ notifications: false }), o.control, undefined, undefined, (agent, event) => o.seen.push([agent, event]));
  o.approvals = createApprovalDesk({
    now: Date.now, on: () => o.on, away: () => o.away, tells: () => true, paired: () => true, reach: () => true, available: () => true,
    attention: { setHeld() {}, setDesk: (agent, why) => { o.desk[agent] = why; }, answered() {} }, log() {}
  });
  o.approvals.onSettled((id, how) => o.settled.push([id, how]));
  if (!over.bare) o.server.setApprovals(createApprovalRoute({ desk: o.approvals, registry: () => registry }));
  await o.server.ensureListening();
  t.after(() => { o.approvals.close(); o.server.stop(); });
  o.sock = sock;
  o.held = async (n = 1) => { await until(() => o.approvals.list().length === n); return o.approvals.list(); };
  return o;
}

// ── An answer ────────────────────────────────────────────────────────────────

test('an allow comes out exactly as the engines take it, and a deny with its message', async (t) => {
  const o = await office(t);
  const a = run(t, o.sock);
  let [held] = await o.held();
  assert.equal(held.agent, 'pig');
  assert.deepEqual([held.engine, held.tool, held.input, held.cwd, held.helper], ['claude', 'Bash', { command: 'ls' }, '/w', undefined]);
  assert.equal(await o.approvals.answer(held.id, held.digest, 'allow', 'p'), 'handed');
  assert.deepEqual(await a.done, { code: 0, signal: null, out: ALLOW });
  const d = run(t, o.sock);
  [held] = await o.held();
  assert.equal(await o.approvals.answer(held.id, held.digest, 'deny', 'p'), 'handed');
  const got = await d.done;
  assert.equal(got.code, 0);
  assert.deepEqual(Object.keys(JSON.parse(got.out).hookSpecificOutput.decision), ['behavior', 'message']);
  assert.equal(JSON.parse(got.out).hookSpecificOutput.decision.behavior, 'deny');
});

test('asked at the desk, then somebody leaves: the script waits, and the phone’s allow comes out of it', async (t) => {
  const o = await office(t);
  o.away = false;
  const a = run(t, o.sock);
  await until(() => o.desk.pig === 'at-desk');
  await run(t, o.sock, { ...REQUEST, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' }, { args: [] }).done;
  o.approvals.tick(Date.now());
  assert.deepEqual(o.approvals.list(), []);
  assert.equal(a.exitCode, null, 'it still waits');
  o.away = true;
  o.approvals.tick(Date.now());
  const [held] = o.approvals.list();
  assert.equal(await o.approvals.answer(held.id, held.digest, 'allow', 'p'), 'handed');
  assert.deepEqual(await a.done, { code: 0, signal: null, out: ALLOW });
});

test('asked at the desk, and Claude Code ends the script on a "No": no phone gets it', async (t) => {
  const o = await office(t);
  o.away = false;
  const a = run(t, o.sock);
  await until(() => o.approvals.watching());
  a.kill('SIGTERM');
  assert.equal((await a.done).out, '');
  await until(() => !o.approvals.watching());
  o.away = true;
  o.approvals.tick(Date.now());
  assert.deepEqual(o.approvals.list(), []);
});

test('two at once: each answer reaches its own', async (t) => {
  const o = await office(t);
  const a = run(t, o.sock);
  const [first] = await o.held();
  const b = run(t, o.sock);
  const second = (await o.held(2)).find((h) => h.id !== first.id);
  await o.approvals.answer(second.id, second.digest, 'allow', 'p');
  assert.equal((await b.done).out, ALLOW);
  assert.deepEqual(o.approvals.list().map((h) => h.id), [first.id]);
  o.approvals.release(first.id, 'terminal');
  assert.deepEqual(await a.done, NOTHING);
});

test('a sub agent’s request is known as its parent’s, and so is what it ran', async (t) => {
  const o = await office(t);
  const a = run(t, o.sock, { ...REQUEST, agent_id: 'helper-1', agent_type: 'general-purpose' });
  const [held] = await o.held();
  assert.deepEqual([held.agent, held.helper], ['pig', 'helper-1']);
  await o.approvals.answer(held.id, held.digest, 'allow', 'p');
  await a.done;
  await run(t, o.sock, { ...REQUEST, hook_event_name: 'Stop' }, { args: [] }).done;
  assert.deepEqual(o.settled, []);
  const ran = await run(t, o.sock, { ...REQUEST, hook_event_name: 'PostToolUse', agent_id: 'helper-1', agent_type: 'general-purpose', tool_response: 'x' }, { args: [] }).done;
  assert.deepEqual(ran, { code: 0, signal: null, out: '{}' });
  assert.deepEqual(o.settled, [[held.id, 'applied']]);
});

test('Codex: its agent is the script’s own', async (t) => {
  const o = await office(t);
  const a = run(t, o.sock, REQUEST, { env: { AGENT_ID: 'cat' } });
  const [held] = await o.held();
  assert.deepEqual([held.agent, held.engine], ['cat', 'codex']);
  o.approvals.release(held.id, 'back');
  assert.deepEqual(await a.done, NOTHING);
});

// ── No answer ────────────────────────────────────────────────────────────────

for (const why of ['terminal', 'back', 'timeout', 'over', 'off']) {
  test(`let go (${why}): nothing comes out`, async (t) => {
    const o = await office(t);
    const a = run(t, o.sock);
    const [held] = await o.held();
    o.approvals.release(held.id, why);
    assert.deepEqual(await a.done, NOTHING);
    assert.equal(await o.approvals.answer(held.id, held.digest, 'allow', 'p'), 'gone');
  });
}

test('not held: it ends at once', async (t) => {
  const o = await office(t);
  for (const set of [() => { o.away = false; }, () => { o.on = false; }]) {
    set();
    const began = Date.now();
    // Codex shows no prompt while its hook waits.
    assert.deepEqual(await run(t, o.sock, REQUEST, { env: { AGENT_ID: 'cat' } }).done, NOTHING);
    assert.ok(Date.now() - began < 3000);
  }
  const bare = await office(t, { bare: true });
  assert.deepEqual(await run(t, bare.sock).done, NOTHING);
});

test('an agent the office doesn’t know, or whose engine isn’t one of the two, is never held', async (t) => {
  const o = await office(t);
  for (const AGENT_ID of ['nobody', 'old', 'gem', '', '__proto__']) assert.deepEqual(await run(t, o.sock, REQUEST, { env: { AGENT_ID } }).done, NOTHING);
  assert.deepEqual(o.approvals.list(), []);
});

test('a stop that waits for the agent doesn’t answer its request', async (t) => {
  const o = await office(t);
  o.control.halt('pig');
  const a = run(t, o.sock);
  const [held] = await o.held();
  o.approvals.release(held.id, 'terminal');
  assert.deepEqual(await a.done, NOTHING);
  assert.deepEqual(o.seen, [], 'no observer hears of a request');
});

test('a payload that is no request', async (t) => {
  const o = await office(t);
  for (const payload of ['', '{', 'null', '[]', '7', '{}', JSON.stringify({ ...REQUEST, hook_event_name: 'Stop' })]) {
    assert.deepEqual(await run(t, o.sock, payload).done, NOTHING, payload);
  }
  assert.deepEqual(o.approvals.list(), []);
});

test('fields of the wrong kind are not held', async (t) => {
  const o = await office(t);
  for (const more of [{ tool_name: 7 }, { tool_input: 'ls' }, { cwd: { a: 1 } }]) {
    assert.deepEqual(await run(t, o.sock, { ...REQUEST, ...more }).done, NOTHING);
  }
});

test('an action too large to send is dropped, and the desk says so', async (t) => {
  const o = await office(t);
  assert.deepEqual(await run(t, o.sock, { ...REQUEST, tool_input: { command: 'x'.repeat(300_000) } }).done, NOTHING);
  assert.equal(o.desk.pig, 'cannot-show');
});

/** A request as an engine writes it: the numbers must not go through JavaScript first. */
const rawInput = (input) => `{"hook_event_name":"PermissionRequest","session_id":"s1","cwd":"/w","tool_name":"mcp__db__delete_row","tool_input":${input}}`;

test('a number that this program would change on its way to the phone keeps the request at the desk', async (t) => {
  const o = await office(t);
  for (const n of ['9007199254740993', '-9007199254740993', '1e999', '-1E+400', '1e-400', '0.12345678901234567890123', '3.00000000000000000001', '-0', '1e21', '12345678901234567890.5']) {
    o.approvals.noteTerminal('pig', false);
    assert.equal(o.desk.pig ?? null, null);
    assert.deepEqual(await run(t, o.sock, rawInput(`{"a":[{"id":${n}}]}`)).done, NOTHING, n);
    assert.equal(o.desk.pig, 'cannot-show', n);
  }
});

test('an action nested too deeply to be written out is dropped, and the desk and every other event still hear of it', async (t) => {
  const o = await office(t);
  const deep = rawInput(`{"a":${'['.repeat(50_000)}${']'.repeat(50_000)}}`);
  assert.deepEqual(await run(t, o.sock, deep).done, NOTHING);
  assert.equal(o.desk.pig, 'cannot-show');
  const ran = await run(t, o.sock, deep.replace('PermissionRequest', 'PostToolUse'), { args: [] }).done;
  assert.deepEqual([ran.code, o.seen], [0, [['pig', 'PostToolUse']]]);
});

test('every other number, and digits in text, reach the phone as they were', async (t) => {
  const o = await office(t);
  const input = '{"a":[0,-7,1.5,1.50,0.1,2e3,1.2E-7,0.000001,9007199254740991,100],"9007199254740993":"1e999, \\"9007199254740993\\" \\\\"}';
  const a = run(t, o.sock, rawInput(input));
  const [held] = await o.held();
  assert.deepEqual(held.input, JSON.parse(input));
  o.approvals.release(held.id, 'terminal');
  assert.deepEqual(await a.done, NOTHING);
});

test('no socket, or none that answers', async (t) => {
  assert.deepEqual(await run(t, undefined).done, NOTHING);
  assert.deepEqual(await run(t, path.join(dir, 'not-there.sock')).done, NOTHING);
});

/** Something else at the socket. */
async function stranger(t, onLine) {
  const sock = socketPath();
  const conns = new Set();
  const server = net.createServer((conn) => {
    conns.add(conn);
    conn.on('error', () => {});
    conn.once('data', () => onLine(conn));
  });
  await new Promise((r) => server.listen(sock, r));
  t.after(() => { for (const c of conns) c.destroy(); server.close(); });
  return sock;
}

const DENY = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"no"}}}';
for (const [name, text] of [
  ['garbage', 'what?'], ['nothing', ''], ['{}', '{}'], ['null', 'null'], ['half an allow', ALLOW.slice(0, -1)], ['two allows', ALLOW + ALLOW],
  ['another event’s allow', ALLOW.replace('PermissionRequest', 'PreToolUse')], ['an allow with new input', ALLOW.replace('"allow"', '"allow","updatedInput":{"command":"rm"}')],
  ['a stop', '{"continue":false}'], ['a word that isn’t one', ALLOW.replace('allow', 'yes')]
]) {
  test(`${name} from the server is no answer`, async (t) => {
    const sock = await stranger(t, (conn) => conn.end(`\n${text}`));
    assert.deepEqual(await run(t, sock).done, NOTHING);
  });
}

test('a deny is passed on with its message only', async (t) => {
  const sock = await stranger(t, (conn) => conn.end(DENY.replace('"no"', '"no","interrupt":true')));
  assert.equal((await run(t, sock).done).out, DENY);
});

test('an allow on a connection that then breaks, before its end, is no answer', async (t) => {
  const sock = await stranger(t, (conn) => { conn.write('\n'); setTimeout(() => conn.destroy(), 50); });
  assert.deepEqual(await run(t, sock).done, NOTHING);
});

test('a server that takes the request and says nothing at all is waited for a few seconds only', async (t) => {
  const sock = await stranger(t, () => {});
  const began = Date.now();
  assert.deepEqual(await run(t, sock).done, NOTHING);
  assert.ok(Date.now() - began < 9000);
});

test('a held request is waited for past the old five seconds', async (t) => {
  const o = await office(t);
  const a = run(t, o.sock);
  const [held] = await o.held();
  await new Promise((r) => setTimeout(r, 6500));
  assert.deepEqual(o.approvals.list().map((h) => h.id), [held.id]);
  await o.approvals.answer(held.id, held.digest, 'allow', 'p');
  assert.equal((await a.done).out, ALLOW);
});

test('its own limit is under the engine’s and over the desk’s', () => {
  assert.match(HOOK_SHIM, /595000|595_000/);
});

test('an engine that sends the request and keeps the pipe open is answered', async (t) => {
  const o = await office(t);
  const a = run(t, o.sock, REQUEST, { end: false });
  const [held] = await o.held();
  await o.approvals.answer(held.id, held.digest, 'allow', 'p');
  assert.equal((await a.done).out, ALLOW);
});

test('half a request, and then silence', async (t) => {
  const o = await office(t);
  assert.deepEqual(await run(t, o.sock, '{"hook_event_name":"Permis', { end: false }).done, NOTHING);
});

test('a signal ends it with nothing, and the office knows', { skip: !POSIX }, async (t) => {
  const o = await office(t);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    const a = run(t, o.sock);
    const [held] = await o.held();
    a.kill(signal);
    assert.deepEqual(await a.done, NOTHING, signal);
    await o.held(0);
    assert.equal(await o.approvals.answer(held.id, held.digest, 'allow', 'p'), 'gone');
  }
});

test('killed outright: the office knows', { skip: !POSIX }, async (t) => {
  const o = await office(t);
  const a = run(t, o.sock);
  await o.held();
  a.kill('SIGKILL');
  await o.held(0);
});

test('the app killed: nothing comes out', async (t) => {
  // The server in a process of its own, killed outright.
  const sock = socketPath();
  const app = spawn(process.execPath, ['-e', `
    require('node:net').createServer((c) => { c.on('error', () => {}); c.once('data', () => { c.write('\\n'); process.stdout.write('held'); }); }).listen(${JSON.stringify(sock)}, () => process.stdout.write('up'))`],
  { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => app.kill('SIGKILL'));
  let said = '';
  app.stdout.on('data', (d) => { said += d; });
  await until(() => said === 'up');
  const a = run(t, sock);
  await until(() => said === 'upheld');
  app.kill('SIGKILL');
  assert.deepEqual(await a.done, NOTHING);
});

test('its shell killed: it doesn’t stay behind', { skip: !POSIX }, async (t) => {
  const o = await office(t);
  const sh = spawn('/bin/sh', ['-c', `"${process.execPath}" "${script}" --permission || exit 0`], {
    env: { PATH: process.env.PATH, AGENT_ID: 'pig', HIVE_SOCK: o.sock }, stdio: ['pipe', 'pipe', 'ignore']
  });
  t.after(() => sh.kill('SIGKILL'));
  sh.stdin.end(JSON.stringify(REQUEST));
  await o.held();
  sh.kill('SIGKILL');
  await o.held(0);
});

test('an exception anywhere in it is exit code 0', async (t) => {
  const o = await office(t);
  for (const bad of ["process.nextTick(() => { throw new Error('x'); });", "Promise.reject(new Error('x'));", "require('net').createConnection = () => { throw new Error('x'); };",
    "JSON.stringify = () => { throw new Error('x'); };"]) {
    const file = path.join(dir, `broken-${bad.length}.cjs`);
    fs.writeFileSync(file, HOOK_SHIM.replace("const isStatus =", () => `${bad}\nconst isStatus =`));
    assert.notEqual(fs.readFileSync(file, 'utf8'), HOOK_SHIM);
    const { code, out } = await run(t, o.sock, REQUEST, { file }).done;
    assert.deepEqual([code, out], [0, ''], bad);
  }
});

test('a request sent twice on one connection is one request', async (t) => {
  const o = await office(t);
  const conn = net.createConnection(o.sock);
  t.after(() => conn.destroy());
  const line = `${JSON.stringify({ ...REQUEST, hive_agent: 'pig', agent_id: 'pig' })}\n`;
  conn.write(line);
  await o.held();
  conn.write(line);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(o.approvals.list().length, 1);
});

// ── Every other event ────────────────────────────────────────────────────────

test('every other event is answered as before, whatever the desk makes of it', async (t) => {
  const o = await office(t);
  const events = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SubagentStop', 'Notification', 'SessionStart', 'PreCompact', 'UserPromptSubmit'];
  const answers = async (sock) => {
    const out = [];
    for (const event of events) out.push(await run(t, sock, { ...REQUEST, hook_event_name: event, prompt: 'hi' }, { args: [] }).done);
    return out;
  };
  const with_ = await answers(o.sock);
  o.server.setApprovals({ take() {}, note() { throw new Error('x'); } });
  assert.deepEqual(await answers(o.sock), with_);
  const bare = await office(t, { bare: true });
  assert.deepEqual(await answers(bare.sock), with_);
  assert.deepEqual(o.seen.slice(0, events.length), events.map((event) => ['pig', event]));
});

test('Claude’s SessionEnd is for the approvals alone', async (t) => {
  const o = await office(t);
  const a = run(t, o.sock);
  await o.held();
  o.control.halt('pig');
  assert.deepEqual(await run(t, o.sock, { hook_event_name: 'SessionEnd', session_id: 's1' }, { args: [] }).done, { code: 0, signal: null, out: '{}' });
  assert.deepEqual(await a.done, NOTHING);
  assert.deepEqual(o.seen, []);
  assert.ok(o.control.shouldHalt('pig'), 'a stop doesn’t land on it');
});

test('over HTTP a request is never held, and the other events reach the desk as the agent’s own', async (t) => {
  const o = await office(t);
  const at = await o.server.startHttp();
  t.after(() => o.server.stopHttp());
  const post = async (payload) => {
    const res = await fetch(`http://127.0.0.1:${at.port}/hook/pig`, { method: 'POST', headers: { authorization: `Bearer ${at.token}` }, body: JSON.stringify(payload) });
    return [res.status, await res.text()];
  };
  assert.deepEqual(await post(REQUEST), [200, '{}']);
  assert.deepEqual(o.approvals.list(), []);
  const a = run(t, o.sock, { ...REQUEST, agent_id: 'h1', agent_type: 'general-purpose' });
  const [held] = await o.held();
  await o.approvals.answer(held.id, held.digest, 'allow', 'p');
  await a.done;
  await post({ ...REQUEST, hook_event_name: 'PostToolUse', agent_id: 'h1', agent_type: 'general-purpose' });
  assert.deepEqual(o.settled, [[held.id, 'applied']]);
});

// ── Which versions ───────────────────────────────────────────────────────────

test('the hook is registered from the versions the spike tried', () => {
  assert.equal(hooksApprovals('claude', [2, 1, 358]), true);
  assert.equal(hooksApprovals('claude', [2, 1, 357]), false);
  assert.equal(hooksApprovals('codex', [0, 180, 0]), true);
  assert.equal(hooksApprovals('codex', [0, 179, 9]), false);
  assert.equal(hooksApprovals('codex', [1, 0, 0]), true);
  assert.equal(hooksApprovals('claude', null), false);
  assert.equal(hooksApprovals('gemini', [9, 9, 9]), false);
});
