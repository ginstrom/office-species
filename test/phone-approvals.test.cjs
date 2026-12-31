'use strict';
// Holding an engine's permission request for a phone (contract P10), with a made-up clock.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { createApprovalDesk, ALLOW } = loadTs('src/core/approvals.ts');
const { createAway, isWayland } = loadTs('src/core/away.ts');

const MINUTE = 60_000;
const START = 1_800_000_000_000;
const WRITE = { tool: 'Write', input: { file_path: '/w/a.txt', content: 'x' } };

/** An office where a request is held, unless `over` says otherwise. */
function office(over = {}) {
  const o = {
    at: START, on: true, away: true, always: false, reach: true, paired: true, available: { claude: true, codex: true },
    held: [], desk: {}, answered: [], settled: [], changes: 0, logs: [], ...over
  };
  o.host = {
    now: () => o.at, on: () => o.on, away: () => o.away, always: () => o.always, paired: () => o.paired, reach: () => o.reach,
    available: (engine) => o.available[engine],
    attention: {
      setHeld: (list) => { o.held = list; },
      setDesk: (agent, why) => { if (why) o.desk[agent] = why; else delete o.desk[agent]; },
      answered: (agent) => o.answered.push(agent)
    },
    log: (line) => o.logs.push(line)
  };
  o.approvals = createApprovalDesk(o.host);
  o.approvals.onSettled((id, how) => o.settled.push([id, how]));
  o.approvals.onChange(() => o.changes++);
  o.later = (ms) => { o.at += ms; };
  /** A hook asks. `replies` is what was written to it. */
  o.ask = (more = {}) => {
    const r = { agent: 'pig', engine: 'claude', session: 's1', cwd: '/w', tool: 'Bash', input: { command: 'ls' }, ...more };
    const hook = { replies: [], ok: true, close: () => {} };
    r.reply ??= async (body) => { hook.replies.push(body); return hook.ok; };
    r.onClosed ??= (cb) => { hook.close = cb; };
    const got = o.approvals.request(r);
    // 'open': it asks in the terminal, and its hook is kept.
    hook.open = got === 'open';
    hook.held = hook.open ? undefined : got;
    hook.id = hook.held?.id;
    hook.answer = (decision, digest = hook.held.digest) => o.approvals.answer(hook.id, digest, decision, 'phone-1');
    return hook;
  };
  o.hook = (event, more = {}) => o.approvals.noteHook('pig', event, { session: 's1', ...more });
  o.ran = (more = {}) => o.hook('PostToolUse', { tool: 'Bash', input: { command: 'ls' }, ...more });
  o.waiting = () => o.approvals.list().map((h) => h.id);
  return o;
}
const isAllow = (body) => body?.hookSpecificOutput?.decision?.behavior === 'allow';

// ── Away ─────────────────────────────────────────────────────────────────────

test('away is a locked screen, or two minutes without a touch', () => {
  let desk = { locked: false, idleMs: 0 };
  const away = createAway({ read: () => desk });
  assert.equal(away.away(START), false);
  desk = { locked: false, idleMs: 2 * MINUTE - 1 };
  assert.equal(away.away(START), false);
  desk = { locked: false, idleMs: 2 * MINUTE };
  assert.equal(away.away(START), true);
  desk = { locked: true, idleMs: 0 };
  assert.equal(away.away(START), true);
});

test('unlocking is coming back, even when the idle time says nobody has touched it', () => {
  let desk = { locked: true, idleMs: 60 * MINUTE };
  const away = createAway({ read: () => desk });
  assert.equal(away.away(START), true);
  desk = { locked: false, idleMs: 60 * MINUTE };
  assert.equal(away.away(START + 1000), false);
  assert.equal(away.away(START + 2 * MINUTE), false);
  assert.equal(away.away(START + 2 * MINUTE + 1000), true, 'gone again two minutes later');
  away.unlocked(START + 10 * MINUTE);
  assert.equal(away.away(START + 10 * MINUTE), false, 'an unlock nobody was looking for counts too');
});

test('a computer that cannot tell is a computer somebody is at', () => {
  for (const read of [
    () => { throw new Error('no'); }, () => ({ locked: false, idleMs: NaN }), () => ({ locked: false, idleMs: Infinity }),
    () => ({ locked: false, idleMs: -1 }), () => undefined, () => ({ locked: 'yes', idleMs: 'long' })
  ]) {
    const away = createAway({ read });
    assert.equal(away.away(START), false);
    assert.equal(away.tells(), false);
  }
  const wayland = createAway({ read: () => ({ locked: false, idleMs: 60 * MINUTE }), blind: true });
  assert.equal(wayland.away(START), false);
  assert.equal(wayland.tells(), false);
  const fine = createAway({ read: () => ({ locked: false, idleMs: 0 }) });
  fine.away(START);
  assert.equal(fine.tells(), true);
});

test('an idle time that never leaves 0 tells nothing, until it does', () => {
  let idleMs = 0;
  const away = createAway({ read: () => ({ locked: false, idleMs }) });
  for (let i = 0; i < 599; i++) away.away(START + i * 1000);
  assert.equal(away.tells(), true);
  for (let i = 599; i < 700; i++) away.away(START + i * 1000);
  assert.equal(away.tells(), false);
  idleMs = 1000;
  away.away(START + 701_000);
  assert.equal(away.tells(), true);
});

test('Wayland is known by the session', () => {
  assert.equal(isWayland('linux', { XDG_SESSION_TYPE: 'wayland' }), true);
  assert.equal(isWayland('linux', { WAYLAND_DISPLAY: 'wayland-1' }), true);
  assert.equal(isWayland('linux', { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }), false);
  assert.equal(isWayland('darwin', { WAYLAND_DISPLAY: 'x' }), false);
});

// ── When a request is held ───────────────────────────────────────────────────

test('a request is held when somebody is away and a phone could answer it', () => {
  const o = office();
  const { held, replies } = o.ask({ input: { command: 'touch a', description: 'Make a' } });
  assert.match(held.id, /^[A-Za-z0-9_-]{16,64}$/);
  assert.match(held.digest, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual({ ...held, id: 0, digest: 0 }, {
    id: 0, digest: 0, agent: 'pig', engine: 'claude', cwd: '/w', tool: 'Bash', input: { command: 'touch a', description: 'Make a' },
    reason: 'Make a', at: START, until: START + 9 * MINUTE
  });
  assert.deepEqual(o.held, [{ id: held.id, agent: 'pig', at: START }]);
  assert.deepEqual(o.approvals.list(), [held]);
  assert.deepEqual(o.desk, {});
  assert.deepEqual(replies, []);
  assert.ok(o.approvals.holdsInput('pig'));
  assert.equal(o.approvals.holdsInput('cat'), false);
});

const KEY = `sk-ant-${'a1B2'.repeat(8)}`;
const NOT_HELD = [
  // Each row of "when the phone can't answer" in the design (A15), and each condition for holding.
  ['a question', {}, { tool: 'AskUserQuestion', input: { questions: [] } }, 'needs-more'],
  ['a plan', {}, { tool: 'ExitPlanMode', input: { plan: 'x' } }, 'needs-more'],
  ['a tool nobody tried', {}, { tool: 'WebFetch', input: { url: 'https://example.com' } }, 'not-proven'],
  ['a tool only the other engine has', {}, { engine: 'codex', ...WRITE }, 'not-proven'],
  ['typing into a running Codex command', {}, { engine: 'codex', tool: 'write_stdin', input: { chars: 'y' } }, 'not-proven'],
  ['a Codex permission nobody tried', {}, { engine: 'codex', input: { command: 'ls', sandbox_permissions: 'with_additional_permissions' } }, 'not-proven'],
  ['a Codex field nobody has seen', {}, { engine: 'codex', input: { command: 'ls', sandbox_permissions: 'require_escalated', more: 1 } }, 'not-proven'],
  ['no tool', {}, { tool: undefined }, 'not-proven'],
  ['an action the script dropped', {}, { input: undefined }, 'cannot-show'],
  ['an action of another shape', {}, { input: { cmd: 'ls' } }, 'cannot-show'],
  ['an edit without its old text', {}, { tool: 'Edit', input: { file_path: '/w/a', new_string: 'x' } }, 'cannot-show'],
  ['an action over 16 KB', {}, { input: { command: 'あ'.repeat(5461) } }, 'cannot-show'],
  ['a secret', {}, { input: { command: `curl -H 'x-api-key: ${KEY}' https://example.com` } }, 'cannot-show'],
  ['a secret in an MCP tool’s fields', {}, { tool: 'mcp__a__b', input: { list: [{ [KEY]: 1 }] } }, 'cannot-show'],
  ['a secret by its field’s name', {}, { tool: 'mcp__a__b', input: { password: 'hunter2hunter2' } }, 'cannot-show'],
  ['a secret in the folder', {}, { cwd: `/w/${KEY}` }, 'cannot-show'],
  ['no folder', {}, { cwd: '' }, 'cannot-show'],
  ['a tool whose name a redaction would change', {}, { tool: 'mcp__task-manager__create_task', input: { id: '7' } }, 'cannot-show'],
  ['a tool with an endless name', {}, { tool: `mcp__${'a'.repeat(252)}`, input: {} }, 'cannot-show'],
  ['a whole number too large to be exact', {}, { tool: 'mcp__a__b', input: { id: 9007199254740992 } }, 'cannot-show'],
  ['a number that isn’t finite, deep inside', {}, { tool: 'mcp__a__b', input: { a: [{ b: [1, -Infinity] }] } }, 'cannot-show'],
  ['an action nested past any that a tool is given', {}, { tool: 'mcp__a__b', input: { a: JSON.parse('['.repeat(1000) + ']'.repeat(1000)) } }, 'cannot-show'],
  ['an action nested too deeply to be written out', {}, { tool: 'mcp__a__b', input: { a: JSON.parse('['.repeat(8000) + ']'.repeat(8000)) } }, 'cannot-show'],
  ['an engine without approvals', { available: {} }, {}, 'engine'],
  ['no phone that can answer', { paired: false, reach: false }, {}, 'not-held'],
  ['no phone within reach', { reach: false }, {}, 'not-held'],
  ['somebody at the desk, for Codex, whose terminal shows nothing meanwhile', { away: false }, { engine: 'codex' }, 'at-desk'],
  ['somebody at the desk, for a sub agent, whose shows nothing either', { away: false }, { helper: 'h1' }, 'at-desk']
];
for (const [name, over, request, why] of NOT_HELD) {
  test(`${name}: the engine asks, and the reason is ${why}`, async () => {
    const o = office(over);
    const hook = o.ask(request);
    assert.equal(hook.held, undefined);
    assert.equal(hook.open, ['no phone within reach', 'somebody at the desk'].includes(name), 'only one that a phone may have later keeps its hook');
    assert.deepEqual(o.desk, { pig: why });
    assert.deepEqual(o.held, []);
    assert.deepEqual(hook.replies, [], 'the caller ends the hook');
    assert.ok(o.approvals.holdsInput('pig'), 'the engine’s prompt is on screen: a typed Enter would answer it');
  });
}

test('a tool’s name may be 256 bytes', () => {
  const tool = `mcp__${'a'.repeat(251)}`;
  assert.equal(office().ask({ tool, input: {} }).held.tool, tool);
});

test('an action of exactly 16 KB is held, and one byte more isn’t', () => {
  const o = office();
  const room = 16_384 - JSON.stringify({ command: '' }).length;
  assert.ok(o.ask({ input: { command: 'a'.repeat(room) } }).held);
  assert.equal(o.ask({ input: { command: 'a'.repeat(room + 1) } }).held, undefined);
});

test('what the spike saw work is held', () => {
  const o = office();
  for (const [engine, tool, input] of [
    ['claude', 'Bash', { command: 'ls', description: 'd', dangerouslyDisableSandbox: true }],
    ['claude', 'Write', WRITE.input],
    ['claude', 'Edit', { file_path: '/w/a', old_string: 'a', new_string: '', replace_all: false }],
    ['claude', 'Monitor', { command: 'tail -f x', description: 'd', timeout_ms: 1000 }],
    ['claude', 'mcp__spike__stamp', { name: 'x' }],
    ['codex', 'Bash', { command: 'ls', description: 'd', sandbox_permissions: 'require_escalated' }],
    ['codex', 'apply_patch', { command: '*** Begin Patch' }],
    ['codex', 'mcp__spike__stamp', {}]
  ]) assert.ok(o.ask({ engine, tool, input }).held, `${engine} ${tool}`);
});

test('a source that throws holds nothing and throws into nobody', () => {
  for (const broken of ['away', 'always', 'reach', 'available', 'paired']) {
    const o = office({ away: broken !== 'always' });
    o.host[broken] = () => { throw new Error('secret text'); };
    assert.equal(o.ask({ helper: 'h1' }).held, undefined, broken);
    assert.ok(o.logs.every((line) => !line.includes('secret text')));
  }
  const o = office();
  o.host.on = () => { throw new Error('no'); };
  const hook = o.ask();
  assert.deepEqual([hook.held, hook.open], [undefined, false]);
  assert.deepEqual(o.desk, {});
});

test('more requests than an office could make are left to the engines', () => {
  const o = office();
  for (let i = 0; i < 50; i++) assert.ok(o.ask({ input: { command: `echo ${i}` } }).held);
  const more = o.ask({ input: { command: 'echo more' } });
  assert.deepEqual([more.held, more.open], [undefined, false]);
  assert.equal(o.desk.pig, 'not-held');
});

test('with phone access off nothing is held, said or counted', () => {
  const o = office({ on: false });
  assert.equal(o.ask().held, undefined);
  o.hook('Notification', { message: 'Claude needs your permission to use Bash', notificationType: 'permission_prompt' });
  assert.deepEqual([o.held, o.desk, o.changes], [[], {}, 0]);
  assert.equal(o.approvals.holdsInput('pig'), false);
});

// ── The answer ───────────────────────────────────────────────────────────────

test('an allow is exactly this, and a deny adds a short message', async () => {
  const o = office();
  const a = o.ask();
  assert.equal(await a.answer('allow'), 'handed');
  assert.equal(JSON.stringify(a.replies), '[{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}]');
  assert.equal(JSON.stringify(a.replies[0]), ALLOW);
  const d = o.ask({ input: { command: 'pwd' } });
  assert.equal(await d.answer('deny'), 'handed');
  const { hookSpecificOutput: { hookEventName, decision } } = d.replies[0];
  assert.equal(hookEventName, 'PermissionRequest');
  assert.deepEqual(Object.keys(decision), ['behavior', 'message']);
  assert.equal(decision.behavior, 'deny');
  assert.ok(decision.message.length > 10 && decision.message.length < 200);
  assert.deepEqual(o.waiting(), []);
  assert.deepEqual(o.held, []);
});

test('an answer needs the ID and the digest, and works once', async () => {
  const o = office();
  const a = o.ask();
  assert.equal(await o.approvals.answer('nope', a.held.digest, 'allow', 'p'), 'gone');
  assert.equal(await a.answer('allow', 'other'), 'changed');
  assert.deepEqual(o.waiting(), [a.id], 'a changed digest leaves it waiting');
  assert.deepEqual(await Promise.all([a.answer('deny'), a.answer('allow')]), ['handed', 'gone']);
  assert.equal(a.replies.length, 1);
  assert.equal(isAllow(a.replies[0]), false);
});

test('anything but the two words is no answer', async () => {
  const o = office();
  const a = o.ask();
  for (const word of ['ALLOW', '', undefined, true, 'toString']) assert.equal(await a.answer(word), 'gone');
  assert.deepEqual(a.replies, []);
  assert.deepEqual(o.waiting(), [a.id]);
});

test('the digest is of who asks, where, and for what, whatever the order of the fields', () => {
  const o = office();
  const of = (more) => o.ask(more).held.digest;
  const base = { engine: 'claude', tool: 'mcp__a__b', input: { a: 1, b: { c: [1, 2], d: 2 } } };
  assert.equal(of(base), of({ ...base, input: { b: { d: 2, c: [1, 2] }, a: 1 } }));
  const others = [{ agent: 'cat' }, { engine: 'codex' }, { session: 's2' }, { cwd: '/x' }, { tool: 'mcp__a__c' }, { input: { a: 1, b: { c: [2, 1], d: 2 } } }]
    .map((more) => of({ ...base, ...more }));
  assert.equal(new Set([of(base), ...others]).size, others.length + 1);
});

test('a hook that hung up as the answer was written is gone', async () => {
  const o = office();
  const a = o.ask();
  a.ok = false;
  assert.equal(await a.answer('allow'), 'gone');
  const b = o.ask({ reply: async () => { throw new Error('EPIPE'); } });
  assert.equal(await b.answer('allow'), 'gone');
  o.hook('Stop');
  assert.deepEqual(o.settled, []);
});

// ── How a request ends ───────────────────────────────────────────────────────

const ENDS = [
  ['the desktop’s button', (o, a) => o.approvals.release(a.id, 'terminal'), 'at-desk'],
  ['nine minutes', (o) => { o.later(9 * MINUTE); o.approvals.tick(o.at); }, 'timed-out'],
  ['a matching PostToolUse', (o) => o.ran()],
  ['a matching PostToolUseFailure', (o) => o.hook('PostToolUseFailure', { tool: 'Bash', input: { command: 'ls' } })],
  ['Stop', (o) => o.hook('Stop')],
  ['StopFailure', (o) => o.hook('StopFailure')],
  ['UserPromptSubmit', (o) => o.hook('UserPromptSubmit')],
  ['SessionStart', (o) => o.hook('SessionStart', { session: 's2' })],
  ['SessionEnd', (o) => o.hook('SessionEnd')],
  ['the terminal’s exit', (o) => o.approvals.noteTerminal('pig', false)],
  ['phone access off', (o) => { o.on = false; o.approvals.tick(o.at); }],
  ['the last phone that could answer removed', (o) => { o.paired = false; o.approvals.tick(o.at); }, 'not-held'],
  ['quitting', (o) => o.approvals.close()]
];
for (const [name, end, why, closed] of ENDS) {
  test(`${name} ends a held request with no decision, and a late answer does nothing`, async () => {
    const o = office();
    const a = o.ask();
    end(o, a);
    assert.deepEqual(a.replies, closed ? [] : [null]);
    assert.deepEqual([o.waiting(), o.held], [[], []]);
    assert.deepEqual(o.desk, why ? { pig: why } : {});
    assert.equal(await a.answer('allow'), 'gone');
    assert.equal(a.replies.some(isAllow), false);
    assert.equal(o.approvals.holdsInput('pig'), !!why, 'typed into only once no prompt can be there');
  });
}

test('an answer that comes when its time is up is too late, with or without a tick', async () => {
  const o = office();
  const a = o.ask();
  o.later(9 * MINUTE);
  assert.equal(await a.answer('allow'), 'gone');
  assert.deepEqual(a.replies, [null]);
  assert.equal(o.desk.pig, 'timed-out');
});

test('an answer after phone access went off is too late, before any tick', async () => {
  const o = office();
  const a = o.ask();
  o.on = false;
  assert.equal(await a.answer('allow'), 'gone');
  assert.deepEqual(a.replies, [null]);
});

test('coming back and an answer in the same second: one of them wins', async () => {
  for (const order of ['back', 'answer']) {
    const o = office();
    const a = o.ask({ helper: 'h1' });
    const come = () => { o.away = false; o.approvals.tick(o.at); };
    if (order === 'back') come();
    const got = a.answer('allow');
    come();
    assert.equal(await got, order === 'back' ? 'gone' : 'handed');
    assert.equal(a.replies.length, 1);
  }
});

test('other agents’ events, other sessions, other tools and other input end nothing', () => {
  const o = office();
  const a = o.ask();
  o.approvals.noteHook('cat', 'Stop', { session: 's1' });
  o.approvals.noteTerminal('cat', false);
  o.approvals.noteTerminal('pig', true);
  o.ran({ session: 's2' });
  o.ran({ input: { command: 'ls ' } });
  o.ran({ tool: 'Write' });
  o.ran({ helper: 'h1' });
  for (const event of ['PreToolUse', 'Notification', 'PreCompact', 'PostCompact', 'Status', 'Whatever']) o.hook(event, { tool: 'Bash', input: { command: 'pwd' } });
  o.hook('SessionStart', { source: 'compact' });
  assert.deepEqual(o.waiting(), [a.id]);
});

test('a request that is let go is let go once', () => {
  const o = office();
  const a = o.ask();
  o.approvals.release(a.id, 'terminal');
  o.approvals.release(a.id, 'back');
  a.close();
  o.approvals.release('nope', 'over');
  assert.deepEqual(a.replies, [null]);
});

// ── What became of an answer ─────────────────────────────────────────────────

const OUTCOMES = [
  ['allow', (o) => o.ran(), 'applied'],
  ['allow', (o) => o.hook('PostToolUseFailure', { tool: 'Bash', input: { command: 'ls' } }), 'applied'],
  ['deny', (o) => o.hook('Stop'), 'applied'],
  ['deny', (o) => o.ran(), 'desk'],
  ['allow', (o) => o.hook('Stop'), 'unconfirmed'],
  ['allow', (o) => o.hook('UserPromptSubmit'), 'unconfirmed'],
  ['allow', (o) => o.approvals.noteTerminal('pig', false), 'unconfirmed'],
  ['allow', (o) => { o.later(20 * MINUTE); o.approvals.tick(o.at); o.ran(); }, 'applied']
];
for (const [decision, then, how] of OUTCOMES) {
  test(`${decision}, then ${then.toString().slice(7, 70)}: ${how}`, async () => {
    const o = office();
    const a = o.ask();
    await a.answer(decision);
    assert.deepEqual(o.settled, []);
    then(o);
    assert.deepEqual(o.settled, [[a.id, how]]);
    o.ran();
    o.hook('Stop');
    assert.equal(o.settled.length, 1, 'said once');
  });
}

test('a "Yes" in the terminal first: the request goes when the tool has run, and a late deny came second', async () => {
  const o = office();
  const a = o.ask();
  o.later(3 * MINUTE);
  o.approvals.tick(o.at);
  assert.equal(await a.answer('deny'), 'handed', 'the hook still waits, and the engine ignores this');
  o.later(17 * MINUTE);
  o.ran();
  assert.deepEqual(o.settled, [[a.id, 'desk']]);
});

test('events that come while the answer is being written are said after it was handed over', async () => {
  const o = office();
  let written;
  const a = o.ask({ reply: () => new Promise((done) => { written = done; }) });
  const order = [];
  o.approvals.onSettled((_id, how) => order.push(how));
  const got = a.answer('allow').then((r) => order.push(r));
  o.ran();
  assert.deepEqual(order, []);
  written(true);
  await got;
  await new Promise(setImmediate);
  assert.deepEqual([...order].sort(), ['applied', 'handed']);
});

test('settling goes on while phone access is off', async () => {
  const o = office();
  const a = o.ask();
  await a.answer('allow');
  o.on = false;
  o.approvals.tick(o.at);
  o.ran();
  assert.deepEqual(o.settled, [[a.id, 'applied']]);
});

test('Codex: only the command is compared, and an MCP tool’s whole input', async () => {
  const o = office();
  const a = o.ask({ engine: 'codex', input: { command: 'ls', description: 'why', sandbox_permissions: 'require_escalated' } });
  await a.answer('allow');
  o.ran({ input: { command: 'ls' } });
  const b = o.ask({ engine: 'codex', tool: 'mcp__a__b', input: { x: 1 } });
  await b.answer('allow');
  o.ran({ tool: 'mcp__a__b', input: { x: 2 } });
  o.ran({ tool: 'mcp__a__b', input: { x: 1 } });
  assert.deepEqual(o.settled, [[a.id, 'applied'], [b.id, 'applied']]);
});

// ── Identical requests ───────────────────────────────────────────────────────

test('identical requests have their own ID, and an answer reaches its own hook only', async () => {
  const o = office();
  const [a, b, c] = [o.ask(), o.ask(), o.ask()];
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
  assert.equal(a.held.digest, b.held.digest);
  await b.answer('allow');
  assert.deepEqual([a.replies.length, b.replies.length, c.replies.length], [0, 1, 0]);
  assert.deepEqual(o.waiting(), [a.id, c.id]);
});

test('one of several that wait ran: all of them go back to the terminal', () => {
  const o = office();
  const three = [o.ask(), o.ask(), o.ask()];
  o.ran();
  assert.deepEqual(o.waiting(), []);
  for (const hook of three) assert.deepEqual(hook.replies, [null]);
  assert.equal(o.desk.pig, 'not-held', 'two of them are still asking there');
  o.ran();
  o.ran();
  assert.deepEqual(o.desk, {});
});

test('the allowed one ran, and the one that still waits goes on waiting', async () => {
  const o = office();
  const [a, b] = [o.ask(), o.ask()];
  await a.answer('allow');
  o.ran();
  assert.deepEqual(o.settled, [[a.id, 'applied']]);
  assert.deepEqual(o.waiting(), [b.id]);
});

test('identical requests with the same answer are settled one by one', async () => {
  const o = office();
  const [a, b] = [o.ask(), o.ask()];
  await a.answer('allow');
  await b.answer('allow');
  o.ran();
  assert.deepEqual(o.settled, [[a.id, 'applied']]);
  o.hook('Stop');
  assert.deepEqual(o.settled, [[a.id, 'applied'], [b.id, 'unconfirmed']]);
  const [c, d] = [o.ask(), o.ask()];
  await c.answer('deny');
  await d.answer('deny');
  o.hook('Stop');
  assert.deepEqual(o.settled.slice(2), [[c.id, 'applied'], [d.id, 'applied']]);
});

for (const then of ['PostToolUse', 'Stop']) {
  test(`identical requests with different answers are never claimed to be known (${then})`, async () => {
    const o = office();
    const [a, b, c] = [o.ask(), o.ask(), o.ask()];
    await a.answer('allow');
    await b.answer('deny');
    await c.answer('allow');
    o.hook(then, { tool: 'Bash', input: { command: 'ls' } });
    assert.deepEqual(o.settled.sort(), [[a.id, 'unconfirmed'], [b.id, 'unconfirmed'], [c.id, 'unconfirmed']].sort());
  });
}

test('one denied, one waiting, and one of them ran: nobody can tell', async () => {
  const o = office();
  const [a, b] = [o.ask(), o.ask()];
  await a.answer('deny');
  o.ran();
  assert.deepEqual(o.settled, [[a.id, 'unconfirmed']]);
  assert.deepEqual(b.replies, [null]);
});

// ── Sub agents ───────────────────────────────────────────────────────────────

test('a sub agent’s request is its parent’s, and only its own end is its end', async () => {
  const o = office();
  const a = o.ask({ helper: 'h1' });
  const b = o.ask({ helper: 'h2' });
  assert.deepEqual([a.held.agent, a.held.helper], ['pig', 'h1']);
  assert.deepEqual(o.held.map((h) => h.agent), ['pig', 'pig']);
  // What the spike saw: the parent's turn ends first, and each notification about a helper starts another one.
  o.hook('Stop');
  o.hook('UserPromptSubmit');
  o.hook('Stop');
  assert.deepEqual(o.waiting(), [a.id, b.id]);
  await a.answer('allow');
  o.hook('Stop');
  assert.deepEqual(o.settled, []);
  o.ran();
  assert.deepEqual(o.settled, [], 'the parent ran the same command itself');
  o.ran({ helper: 'h1' });
  assert.deepEqual(o.settled, [[a.id, 'applied']]);
  o.hook('SubagentStop', { helper: 'h1' });
  assert.deepEqual(o.waiting(), [b.id]);
  o.hook('SubagentStop', { helper: 'h2' });
  assert.deepEqual(o.waiting(), []);
  assert.deepEqual(b.replies, [null]);
});

test('a helper of the engine’s own ends nothing of the parent’s', () => {
  const o = office();
  const a = o.ask();
  o.hook('SubagentStop', { helper: 'x' });
  o.hook('SubagentStop');
  o.hook('SessionStart', { helper: 'x' });
  assert.deepEqual(o.waiting(), [a.id]);
});

test('the session’s end is the end for its helpers too', async () => {
  const o = office();
  const a = o.ask({ helper: 'h1' });
  await a.answer('deny');
  const b = o.ask({ helper: 'h2' });
  o.hook('SessionEnd');
  assert.deepEqual(o.settled, [[a.id, 'applied']]);
  assert.deepEqual(b.replies, [null]);
});

// ── The terminal's side ──────────────────────────────────────────────────────

test('the reason goes when the prompt does', () => {
  const o = office({ reach: false });
  for (const [then, gone] of [
    [() => o.ran(), true], [() => o.hook('Stop'), true], [() => o.hook('UserPromptSubmit'), true],
    [() => o.approvals.noteTerminal('pig', false), true], [() => o.hook('PreToolUse', { tool: 'Read', input: {} }), true],
    [() => o.hook('Notification', { message: 'Claude needs your permission', notificationType: 'permission_prompt' }), false],
    [() => o.ran({ input: { command: 'other' } }), false]
  ]) {
    o.ask();
    assert.equal(o.desk.pig, 'not-held');
    then();
    assert.equal(o.desk.pig, gone ? undefined : 'not-held', String(then));
    o.hook('Stop');
  }
});

test('Codex asks for two at once, so its next PreToolUse says nothing', () => {
  const o = office({ away: false });
  o.ask({ engine: 'codex' });
  o.hook('PreToolUse', { tool: 'Bash', input: { command: 'pwd' } });
  assert.equal(o.desk.pig, 'at-desk');
});

test('a key that answers the prompt clears it, since neither engine says "No" out loud', () => {
  const o = office({ away: false });
  const clears = (key) => { o.ask({ engine: 'codex' }); o.approvals.noteKeys('pig', key); const gone = !o.desk.pig; o.hook('Stop'); return gone; };
  for (const key of ['\r', '\x1b', '\x03', 'y', 'n', '3', 'y\r', '\x1b[27u', '\x1b[13u']) assert.ok(clears(key), JSON.stringify(key));
  for (const key of ['\x1b[A', '\x1b[I', '\x1b[2;5R', 'k', 'hello there', '', '\t']) assert.ok(!clears(key), JSON.stringify(key));
});

test('each engine’s own keys count: a letter that Claude’s prompt doesn’t list says nothing there', () => {
  const o = office({ reach: false });
  const clears = (engine, key) => { o.ask({ engine }); o.approvals.noteKeys('pig', key); const gone = !o.desk.pig; o.hook('Stop'); return gone; };
  for (const key of ['y', 'n', 'a', 'p', 'd', 'c', 'y\r']) {
    assert.ok(clears('codex', key), `Codex: ${key}`);
    assert.ok(!clears('claude', key), `Claude: ${key}`);
  }
  for (const key of ['1', '3', '\r', '\x1b[13u', '\x1b']) for (const engine of ['claude', 'codex']) assert.ok(clears(engine, key), `${engine}: ${JSON.stringify(key)}`);
});

test('two prompts refused one after the other: the reason goes with the second, and typing then needs a look', () => {
  const o = office({ away: false });
  o.ask({ engine: 'codex' });
  o.ask({ engine: 'codex', input: { command: 'pwd' } });
  o.approvals.noteKeys('pig', 'n');
  assert.equal(o.desk.pig, 'at-desk');
  o.approvals.noteKeys('pig', 'n');
  assert.deepEqual(o.desk, {});
  o.later(MINUTE);
  assert.equal(o.approvals.holdsInput('pig'), 'look');
});

test('an answer whose tool ran isn’t counted again for the prompt that is left', () => {
  const o = office({ away: false });
  for (const command of ['a', 'b', 'c']) o.ask({ engine: 'codex', input: { command } });
  o.approvals.noteKeys('pig', 'y');
  o.ran({ input: { command: 'a' } });
  o.approvals.noteKeys('pig', 'y');
  assert.equal(o.desk.pig, 'at-desk', 'the third is still asked');
  o.approvals.noteKeys('pig', 'n');
  assert.deepEqual(o.desk, {});
});

test('answers to earlier prompts aren’t counted for later ones, whether an event or a key ended those', () => {
  const twoAsk = (o) => { o.ask({ engine: 'codex' }); o.ask({ engine: 'codex', input: { command: 'pwd' } }); };
  for (const end of [(o) => o.hook('Stop'), (o) => o.approvals.noteKeys('pig', 'n')]) {
    const o = office({ away: false });
    twoAsk(o);
    o.approvals.noteKeys('pig', 'n');
    end(o);
    assert.deepEqual(o.desk, {});
    twoAsk(o);
    o.approvals.noteKeys('pig', 'n');
    assert.equal(o.desk.pig, 'at-desk');
  }
});

test('a key is a guess: it never ends the hold, it only lets the screen decide', () => {
  const o = office({ away: false });
  o.ask({ engine: 'codex' });
  o.later(MINUTE);
  assert.equal(o.approvals.holdsInput('pig'), true, 'nobody has typed: the prompt may not be drawn yet');
  o.approvals.noteKeys('pig', '\x1b[I');
  o.later(MINUTE);
  assert.equal(o.approvals.holdsInput('pig'), true, 'a report from the terminal is not a person');
  o.approvals.noteKeys('pig', 'n');
  o.later(1999);
  assert.equal(o.approvals.holdsInput('pig'), true, 'the next prompt may be about to come');
  o.later(1);
  assert.equal(o.approvals.holdsInput('pig'), 'look');
  o.later(600 * MINUTE);
  assert.equal(o.approvals.holdsInput('pig'), 'look');
  o.ask({ engine: 'codex', input: { command: 'id' } });
  o.later(MINUTE);
  assert.equal(o.approvals.holdsInput('pig'), true, 'a request after the key');
  assert.equal(o.desk.pig, 'at-desk');
});

test('one key may have ended several prompts, so with some left the screen decides too', () => {
  const o = office({ away: false });
  o.ask({ engine: 'codex' });
  o.ask({ engine: 'codex', input: { command: 'pwd' } });
  o.approvals.noteKeys('pig', 'n');
  o.later(2000);
  assert.equal(o.approvals.holdsInput('pig'), 'look');
  assert.equal(o.desk.pig, 'at-desk');
});

test('after a key, only an event, the end of the terminal or phone access off ends the hold', () => {
  for (const [name, end] of [
    ['its tool ran', (o) => o.ran()], ['Stop', (o) => o.hook('Stop')], ['a new message', (o) => o.hook('UserPromptSubmit')],
    ['the terminal’s end', (o) => o.approvals.noteTerminal('pig', false)], ['access off', (o) => { o.on = false; o.approvals.tick(o.at); }]
  ]) {
    for (const key of ['\r', '\x1b']) {
      const o = office({ away: false });
      o.ask();
      o.approvals.noteKeys('pig', key);
      o.later(MINUTE);
      o.approvals.tick(o.at);
      assert.deepEqual(o.desk, {});
      assert.equal(o.approvals.holdsInput('pig'), 'look', name);
      end(o);
      assert.equal(o.approvals.holdsInput('pig'), false, name);
    }
  }
});

test('a permission notification long after an answered prompt is about a new one', () => {
  const o = office({ away: false });
  o.ask();
  o.approvals.noteKeys('pig', '\r');
  o.later(MINUTE);
  o.hook('Notification', PROMPT);
  assert.deepEqual(o.desk, { pig: 'no-hook' });
  assert.equal(o.approvals.holdsInput('pig'), true);
});

test('keys say nothing about a request that a phone can answer', () => {
  const o = office();
  const a = o.ask({ engine: 'codex' });
  o.approvals.noteKeys('pig', 'n');
  o.later(MINUTE);
  assert.deepEqual(o.waiting(), [a.id]);
  assert.equal(o.approvals.holdsInput('pig'), true);
});

test('with two prompts up, one key clears neither, and Esc both', () => {
  const o = office({ reach: false });
  o.ask();
  o.ask({ input: { command: 'pwd' } });
  o.approvals.noteKeys('pig', '\r');
  assert.equal(o.desk.pig, 'not-held');
  o.approvals.noteKeys('pig', '\x1b');
  assert.deepEqual(o.desk, {});
});

test('keys never answer or end a request whose terminal shows no prompt', () => {
  const o = office();
  const a = o.ask({ engine: 'codex' });
  o.approvals.noteKeys('pig', '\r');
  o.approvals.noteKeys('pig', '\x1b');
  assert.deepEqual(o.waiting(), [a.id]);
});

const PROMPT = { message: 'Claude needs your permission to use Bash', notificationType: 'permission_prompt' };

test('a permission notification with no request behind it says that the hook didn’t fire', () => {
  const o = office();
  o.hook('Notification', PROMPT);
  assert.deepEqual(o.desk, { pig: 'no-hook' });
  o.hook('PostToolUse', { tool: 'Bash', input: { command: 'x' } });
  assert.deepEqual(o.desk, {});
  o.hook('Notification', { message: 'Claude is waiting for your input', notificationType: 'idle_prompt' });
  assert.deepEqual(o.desk, {});
});

test('the notification that follows a request by six seconds is the request’s', async () => {
  const o = office();
  const a = o.ask();
  o.later(6000);
  o.hook('Notification', PROMPT);
  assert.deepEqual(o.desk, {});
  await a.answer('allow');
  o.hook('Notification', PROMPT);
  assert.deepEqual(o.desk, {});
  assert.deepEqual(o.answered, ['pig', 'pig'], 'the terminal isn’t waiting: it was allowed');
  o.ran();
  o.later(1000);
  o.hook('Notification', PROMPT);
  assert.deepEqual(o.desk, {}, 'even once the tool has run');
  o.later(MINUTE);
  o.hook('Notification', PROMPT);
  assert.deepEqual(o.desk, { pig: 'no-hook' });
});

test('Claude Code’s notice about a prompt that a phone has answered comes late, and says nothing, but only once', async () => {
  const o = office({ away: false });
  const a = o.ask();
  o.later(3000);
  await a.answer('allow');
  o.ran();
  o.hook('Stop');
  o.answered.length = 0;
  o.later(3000);
  o.hook('Notification', PROMPT);
  assert.deepEqual([o.answered, o.desk], [['pig'], {}]);
  o.hook('Notification', PROMPT);
  assert.deepEqual(o.answered, ['pig'], 'another is about another prompt');

  // One that came before the answer isn't waited for again.
  const p = office({ away: false });
  const b = p.ask();
  p.later(6000);
  p.hook('Notification', PROMPT);
  await b.answer('allow');
  p.ran();
  p.answered.length = 0;
  p.hook('Notification', PROMPT);
  assert.deepEqual(p.answered, []);
});

test('a helper’s answer says nothing about its parent’s own prompt', async () => {
  const o = office();
  const a = o.ask({ helper: 'h1' });
  await a.answer('allow');
  assert.deepEqual(o.answered, []);
});

test('any number of requests keeps only the newest prompts in mind', () => {
  const o = office({ away: false });
  for (let i = 0; i < 1000; i++) o.ask({ agent: `made-up-${i}` });
  assert.equal(Object.keys(o.desk).length, 200);
  assert.ok(o.approvals.holdsInput('made-up-999'));
});

test('turning phone access off clears every reason', () => {
  const o = office({ away: false });
  o.ask();
  o.ask({ agent: 'cat' });
  o.on = false;
  o.approvals.tick(o.at);
  assert.deepEqual(o.desk, {});
  assert.equal(o.approvals.holdsInput('pig'), false);
});

// ── With somebody at the desk ────────────────────────────────────────────────

/** Claude Code's prompt is on screen, and a phone has the request too. */
function both(more = {}, over = {}) {
  const o = office({ away: false, ...over });
  const hook = o.ask(more);
  o.look = (ms = 1000) => { o.later(ms); o.approvals.tick(o.at); };
  o.later(6000);
  o.hook('Notification', PROMPT);
  return { o, hook };
}

test('Claude Code’s own question goes to the phone at once with somebody there, and an allow reaches its hook', async () => {
  const o = office({ away: false });
  const hook = o.ask();
  assert.deepEqual([o.waiting(), o.desk, hook.replies], [[hook.id], {}, []]);
  assert.equal(await hook.answer('allow'), 'handed');
  assert.equal(hook.replies.length, 1);
  assert.ok(isAllow(hook.replies[0]));
  o.ran();
  assert.deepEqual(o.settled, [[hook.id, 'applied']]);
});

test('it stays with the phone while somebody comes and goes, until its 9 minutes are over', () => {
  const { o, hook } = both();
  const back = [];
  o.approvals.onReturned((held) => back.push(held.id));
  for (const away of [true, false, true, false]) {
    o.away = away;
    o.look();
    assert.deepEqual([o.waiting(), o.desk, hook.replies, back], [[hook.id], {}, [], []]);
  }
  o.look(9 * MINUTE);
  assert.deepEqual([o.waiting(), o.desk, hook.replies, o.approvals.watching()], [[], { pig: 'timed-out' }, [null], false]);
});

test('without Claude Code’s own notice nobody knows that the prompt is there, so with somebody at the desk its hook ends', () => {
  const o = office({ away: false });
  const hook = o.ask();
  o.later(20_000);
  o.approvals.tick(o.at);
  assert.deepEqual([hook.replies, o.waiting()], [[], [hook.id]]);
  o.later(1);
  o.approvals.tick(o.at);
  assert.deepEqual([hook.replies, o.waiting(), o.desk], [[null], [], { pig: 'at-desk' }]);

  // With nobody there it waits, and ends once somebody is.
  const p = office();
  const held = p.ask();
  p.later(MINUTE);
  p.approvals.tick(p.at);
  assert.deepEqual(p.waiting(), [held.id]);
  p.away = false;
  p.approvals.tick(p.at);
  assert.deepEqual([held.replies, p.desk], [[null], { pig: 'at-desk' }]);
});

for (const [name, request] of [['Codex', { engine: 'codex' }], ['a Claude Code sub agent', { helper: 'h1' }]]) {
  test(`${name}: held at the desk only if that was chosen in Settings, and let go when it's turned off`, async () => {
    const o = office({ away: false, always: true });
    const a = o.ask(request);
    o.later(MINUTE);
    o.approvals.tick(o.at);
    assert.deepEqual([o.waiting(), a.replies], [[a.id], []]);
    o.approvals.noteKeys('pig', '1');
    assert.deepEqual(o.waiting(), [a.id], 'its terminal shows nothing that a key could answer');
    assert.equal(await a.answer('allow'), 'handed');
    assert.ok(isAllow(a.replies[0]));

    const b = o.ask({ ...request, input: { command: 'pwd' } });
    o.always = false;
    o.approvals.tick(o.at);
    assert.deepEqual([o.waiting(), b.replies, o.desk], [[], [null], { pig: 'at-desk' }]);
  });

  test(`${name}: held while nobody was there, coming back lets go of it at once`, () => {
    const o = office();
    const a = o.ask(request);
    o.away = false;
    o.approvals.tick(o.at);
    assert.deepEqual([o.waiting(), a.replies, o.desk], [[], [null], { pig: 'at-desk' }]);
  });
}

test('what was answered at the terminal leaves the phone', async () => {
  for (const [name, how, replies] of [
    ['yes', (o) => o.approvals.noteKeys('pig', '1'), [null]], ['Enter', (o) => o.approvals.noteKeys('pig', '\r'), [null]],
    ['Esc', (o) => o.approvals.noteKeys('pig', '\x1b'), [null]],
    ['Esc, which ends the hook', (o, hook) => { hook.replies.push('ended'); hook.close(); }, ['ended']],
    ['it ran', (o) => o.ran(), [null]],
    ['the turn ended', (o) => o.hook('Stop'), [null]], ['its terminal is gone', (o) => o.approvals.noteTerminal('pig', false), [null]]
  ]) {
    for (const away of [true, false]) {
      const { o, hook } = both();
      how(o, hook);
      o.away = away;
      o.look();
      assert.deepEqual([o.waiting(), hook.replies, o.desk], [[], replies, {}], name);
      assert.equal(await hook.answer('allow'), 'gone', name);
    }
  }
});

test('after an answer at the terminal the app doesn’t type at once: the next prompt may be on its way', () => {
  for (const answer of [(o, hook) => hook.close(), (o) => o.approvals.noteKeys('pig', '1')]) {
    const { o, hook } = both();
    answer(o, hook);
    assert.equal(o.approvals.holdsInput('pig'), true);
    o.later(2000);
    assert.equal(o.approvals.holdsInput('pig'), 'look');
    o.hook('Stop');
    assert.equal(o.approvals.holdsInput('pig'), false);
  }
});

test('moving in the menu, the app’s own keys, another agent’s keys and what a terminal reports by itself answer nothing', () => {
  const { o, hook } = both();
  for (const data of ['\x1b[A', '\x1b[B', '\x1b[O', '\x1b[I', '\x1b[1;1R', '\t', 'x', '']) o.approvals.noteKeys('pig', data);
  o.approvals.noteKeys('pig', '1', false);
  o.approvals.noteKeys('cat', '1');
  o.look();
  assert.deepEqual([o.waiting(), hook.replies], [[hook.id], []]);
});

test('a key that may answer the prompt keeps it from the phone, though the prompt may still be there', () => {
  for (const key of ['y', 'n', '\x1bOM', '\x1b[13;129u', '\x1b[Z', '\x1b\r', 'yes\r', '\x1b[200~yes\r\x1b[201~']) {
    const { o, hook } = both();
    o.approvals.noteKeys('pig', key);
    assert.deepEqual([hook.replies, o.desk], [[null], { pig: 'at-desk' }], JSON.stringify(key));
    o.away = true;
    o.look();
    assert.deepEqual(o.waiting(), []);
  }
});

test('beside a helper’s prompt, one answer may have been this one’s, so no phone keeps it', () => {
  const { o, hook } = both();
  o.ask({ helper: 'h1', input: { command: 'pwd' } });
  o.approvals.noteKeys('pig', '1');
  assert.deepEqual([o.waiting(), hook.replies, o.desk], [[], [null], { pig: 'at-desk' }]);
});

test('an answer typed before the hook got here: it may be to this very prompt, so no phone gets it', () => {
  const o = office({ away: false });
  o.approvals.noteKeys('pig', '1');
  o.later(2000);
  const a = o.ask();
  assert.deepEqual([a.held, a.open, o.desk], [undefined, false, { pig: 'at-desk' }]);
  o.later(1);
  assert.ok(o.ask({ input: { command: 'pwd' } }).held);
});

test('the Enter that sent a message, or answered the prompt before, isn’t an answer to the next one', () => {
  for (const event of ['UserPromptSubmit', 'PreToolUse']) {
    const o = office({ away: false });
    o.approvals.noteKeys('pig', '\r');
    o.hook(event, { tool: 'Bash', helper: 'h1' });
    assert.equal(o.ask().held, undefined, 'a helper’s step says nothing');
    o.hook(event, { tool: 'Bash' });
    assert.ok(o.ask({ input: { command: 'pwd' } }).held, event);
  }
});

test('the agent waits for somebody all the time as its prompt changes place', () => {
  const o = office({ away: false, reach: false });
  o.ask();
  o.later(6000);
  o.hook('Notification', PROMPT);
  const seen = [];
  const { setHeld, setDesk } = o.host.attention;
  const note = () => seen.push(o.held.length > 0 || 'pig' in o.desk);
  o.host.attention.setHeld = (list) => { setHeld(list); note(); };
  o.host.attention.setDesk = (agent, why) => { setDesk(agent, why); note(); };
  o.reach = true;
  o.approvals.tick(o.at);
  assert.equal(o.waiting().length, 1);
  o.approvals.noteKeys('pig', 'y');
  assert.deepEqual(o.waiting(), []);
  assert.ok(seen.length >= 4);
  assert.ok(seen.every(Boolean));
});

test('a listener that looks again as an answer is typed can’t hand the request over again', () => {
  for (const answer of [(o) => o.approvals.noteKeys('pig', 'y'), (o) => o.approvals.noteKeys('pig', '1'), (o, hook) => hook.close()]) {
    const { o, hook } = both();
    const { setDesk } = o.host.attention;
    o.host.attention.setDesk = (agent, why) => { setDesk(agent, why); o.approvals.tick(o.at); };
    o.approvals.onChange(() => o.approvals.tick(o.at));
    answer(o, hook);
    o.look();
    assert.deepEqual([o.waiting(), o.approvals.watching()], [[], false]);
    assert.ok(hook.replies.length <= 1);
  }
});

// ── A prompt that came with no phone within reach (#56) ──────────────────────

test('a prompt that came with no phone within reach goes to one that is later, if it may approve', async () => {
  const { o, hook } = both({}, { reach: false });
  assert.deepEqual([o.waiting(), o.desk, hook.replies], [[], { pig: 'not-held' }, []]);
  o.reach = true;
  o.look();
  const [held] = o.approvals.list();
  assert.deepEqual([held.input, held.at, held.until - held.at, o.desk], [{ command: 'ls' }, START, 9 * MINUTE, {}]);
  o.paired = false;
  o.look();
  assert.deepEqual([o.waiting(), hook.replies], [[], [null]]);

  const p = both({}, { reach: false });
  p.o.paired = false;
  p.o.look();
  assert.deepEqual([p.hook.replies, p.o.desk], [[null], { pig: 'not-held' }]);
});

test('no phone in 9 minutes, or no notice of the prompt in 20 seconds: the hook ends, and the prompt stays where it is', () => {
  const { o, hook } = both({}, { reach: false });
  o.look(9 * MINUTE);
  assert.deepEqual([hook.replies, o.desk, o.approvals.watching()], [[null], { pig: 'not-held' }, false]);
  const p = office({ reach: false });
  const unseen = p.ask();
  p.later(20_001);
  p.approvals.tick(p.at);
  assert.deepEqual([unseen.replies, p.desk], [[null], { pig: 'not-held' }]);
});

test('Codex, a helper, and an office with no phone that may approve: the hook ends at once', () => {
  for (const [more, over] of [[{ engine: 'codex' }, {}], [{ helper: 'h1' }, {}], [{}, { paired: false }]]) {
    const o = office({ reach: false, ...over });
    const hook = o.ask(more);
    assert.deepEqual([hook.held, hook.open, o.approvals.watching()], [undefined, false, false]);
  }
});

test('phone access off, quitting and too many prompts end the open hooks', () => {
  for (const reach of [true, false]) {
    for (const end of [(o) => { o.on = false; o.look(); }, (o) => o.approvals.close()]) {
      const { o, hook } = both({}, { reach });
      end(o);
      assert.deepEqual([hook.replies, o.approvals.watching()], [[null], false]);
    }
  }
  const o = office({ reach: false });
  const hooks = Array.from({ length: 300 }, (_, i) => o.ask({ agent: `made-up-${i}` }));
  assert.equal(hooks.filter((h) => h.open && !h.replies.length).length, 50, 'never more than 50 at once');
  assert.ok(hooks.slice(0, 50).every((h) => h.replies.length === 1), 'one that is no longer kept in mind is let go');
});

test('what was let go to the terminal by hand doesn’t come back to the phone', () => {
  const { o, hook } = both();
  o.approvals.release(hook.id, 'terminal');
  o.look();
  assert.deepEqual([o.waiting(), hook.replies, o.desk], [[], [null], { pig: 'at-desk' }]);
});

// ── In the app ───────────────────────────────────────────────────────────────

test('the app looks once a second while something is held, and the window can only let go', async () => {
  const { startApprovals } = loadTs('src/main/approvalDesk.ts');
  const handlers = new Map();
  const timers = new Set();
  const sent = [];
  const a = { idle: { locked: true, idleMs: 0 }, phone: { on: () => true, paired: () => true, reach: () => true, available: () => true, always: () => false } };
  let route;
  const desk = startApprovals({
    ipcMain: { handle: (channel, cb) => handlers.set(channel, cb) }, allowed: (e) => e.ok,
    hookServer: { setApprovals: (r) => { route = r; } }, registry: () => ({ agents: { pig: { provider: 'claude' } } }),
    attention: { setHeld() {}, setDesk() {}, answered() {}, onTerminalGone: (cb) => { a.gone = cb; } }, phone: () => a.phone, idle: () => a.idle, platform: 'darwin', env: {},
    send: (channel, list) => sent.push([channel, list.length ?? list.id]),
    every: (cb) => { timers.add(cb); return () => timers.delete(cb); }
  });
  assert.ok(route);
  const replies = [];
  const ask = (helper = 'h1') => desk.request({
    agent: 'pig', helper, engine: 'claude', cwd: '/w', tool: 'Bash', input: { command: 'ls' }, reply: async (b) => { replies.push(b); return true; }, onClosed() {}
  });
  assert.equal(timers.size, 0);
  const held = ask();
  assert.equal(timers.size, 1);
  assert.deepEqual(handlers.get('approval:list')({ ok: true }), [held]);
  assert.throws(() => handlers.get('approval:list')({ ok: false }));
  assert.throws(() => handlers.get('approval:release')({ ok: false }, held.id));
  assert.deepEqual([...handlers.keys()].sort(), ['approval:dropped', 'approval:forget', 'approval:list', 'approval:release']);
  assert.throws(() => handlers.get('approval:dropped')({ ok: false }));
  assert.throws(() => handlers.get('approval:forget')({ ok: false }, held.id));
  for (const bad of [undefined, 7, {}, 'nope', '__proto__']) handlers.get('approval:release')({ ok: true }, bad);
  assert.equal(desk.list().length, 1);
  handlers.get('approval:release')({ ok: true }, held.id);
  assert.deepEqual([desk.list().length, timers.size, replies], [0, 0, [null]]);
  assert.deepEqual(sent, [['approval:changed', 1], ['approval:changed', 0]]);
  // Somebody comes back: the window hears which request its terminal asks about now.
  sent.length = 0;
  const again = ask();
  a.idle = { locked: false, idleMs: 0 };
  desk.look();
  assert.deepEqual(sent, [['approval:changed', 1], ['approval:changed', 0], ['approval:returned', again.id]]);
  a.idle = { locked: true, idleMs: 0 };

  ask();
  a.idle = { locked: false, idleMs: 60 * MINUTE };
  desk.unlocked();
  assert.equal(desk.list().length, 0, 'an unlock lets go at once');
  a.idle = { locked: true, idleMs: 0 };
  ask();
  a.idle = { locked: false, idleMs: 0 };
  for (const tick of timers) tick();
  assert.equal(desk.list().length, 0);
  assert.equal(desk.tellsAway(), true);

  a.idle = { locked: true, idleMs: 0 };
  ask();
  a.gone('pig');
  assert.equal(desk.list().length, 0, 'its terminal is gone');

  // Claude Code's own is held with somebody there too, and so is a helper's if that was chosen.
  a.idle = { locked: false, idleMs: 0 };
  assert.equal(ask(), undefined);
  assert.ok(ask(null)?.id);
  assert.deepEqual([desk.list().length, timers.size], [1, 1]);
  a.phone.always = () => true;
  assert.ok(ask()?.id);
  for (const tick of timers) tick();
  assert.equal(desk.list().length, 2);
  a.gone('pig');
  assert.equal(timers.size, 0, 'nothing is left to look at');

  a.phone = undefined;
  assert.equal(ask(), undefined, 'before phone access is there');
});

test('the app hands the window what was dropped, and takes its dismissal', () => {
  const { startApprovals } = loadTs('src/main/approvalDesk.ts');
  const handlers = new Map();
  const sent = [];
  let route;
  const desk = startApprovals({
    ipcMain: { handle: (channel, cb) => handlers.set(channel, cb) }, allowed: () => true,
    hookServer: { setApprovals: (r) => { route = r; } }, registry: () => ({ agents: { pig: { provider: 'codex' } } }),
    attention: { setHeld() {}, setDesk() {}, answered() {}, onTerminalGone() {} },
    phone: () => ({ on: () => true, paired: () => true, reach: () => true, available: () => true }),
    idle: () => ({ locked: true, idleMs: 0 }), platform: 'darwin', env: {},
    send: (channel, list) => sent.push([channel, list.length ?? list.id]), every: () => () => {}
  });
  const held = desk.request({ agent: 'pig', engine: 'codex', cwd: '/w', tool: 'Bash', input: { command: 'ls' }, reply: async () => true, onClosed() {} });
  desk.noteHook('pig', 'Stop', {});
  sent.length = 0;
  handlers.get('approval:release')({}, held.id);
  assert.deepEqual(sent, [['approval:changed', 0], ['approval:dropped', 1]]);
  assert.deepEqual(handlers.get('approval:dropped')({}).map((h) => h.id), [held.id]);
  handlers.get('approval:forget')({}, held.id);
  assert.deepEqual([sent.at(-1), handlers.get('approval:dropped')({})], [['approval:dropped', 0], []]);
});

// ── Nothing is an allow ──────────────────────────────────────────────────────

test('nothing but an allow is an allow, whatever happens in whatever order', async () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const pick = (list) => list[random(list.length)];
  let allowed = 0;
  for (let round = 0; round < 300; round++) {
    const o = office();
    const hooks = [];
    const wanted = new Set();
    for (let step = 0; step < 40; step++) {
      const live = hooks.filter((h) => o.waiting().includes(h.id));
      const some = live.length && random(4) ? pick(live) : hooks.length ? pick(hooks) : undefined;
      const helper = pick([undefined, 'h1']);
      pick([
        () => hooks.push(Object.assign(o.ask({ helper, engine: pick(['claude', 'codex']), input: { command: pick(['ls', 'pwd']), ...(random(2) ? {} : { sandbox_permissions: 'require_escalated' }) } }), { n: hooks.length })),
        () => o.hook(pick(['PostToolUse', 'PostToolUseFailure', 'Stop', 'SubagentStop', 'UserPromptSubmit', 'SessionStart', 'SessionEnd', 'PreToolUse', 'Notification']), { helper, tool: 'Bash', input: { command: pick(['ls', 'pwd']) }, ...PROMPT }),
        () => { o.away = !!random(6); o.approvals.tick(o.at); },
        () => { o.on = !!random(8); o.approvals.tick(o.at); },
        () => { o.later(random(4 * MINUTE)); if (random(2)) o.approvals.tick(o.at); },
        () => some?.close(),
        () => some?.id && o.approvals.release(some.id, pick(['terminal', 'back', 'timeout', 'closed', 'over', 'off'])),
        () => some?.id && some.answer('deny'),
        () => some?.id && some.answer(pick(['yes', 'allow ', null])),
        () => some?.id && some.answer('allow', 'other digest'),
        () => { if (some?.id && o.waiting().includes(some.id) && random(2)) { wanted.add(some); some.answer('allow'); } },
        () => o.approvals.noteTerminal('pig', !!random(2)),
        () => o.approvals.noteKeys('pig', pick(['\r', 'y', '\x1b']))
      ])();
    }
    await new Promise(setImmediate);
    for (const hook of hooks) {
      const got = hook.replies.filter(isAllow).length;
      assert.ok(hook.replies.length <= 1, 'one reply at most');
      assert.ok(got === 0 || wanted.has(hook), `round ${round}: an allow nobody gave`);
      allowed += got;
    }
    o.approvals.close();
    for (const hook of hooks) assert.ok(hook.held === undefined || hook.replies.length === 1 || !o.waiting().includes(hook.id));
  }
  assert.ok(allowed > 50, 'and some were given');
});

test('what went back to its terminal because somebody came, or time ran out, is told, and nothing else is', () => {
  const o = office();
  const back = [];
  o.approvals.onReturned((held) => back.push(held.id));
  const first = o.ask({ helper: 'h1' });
  o.away = false;
  o.approvals.tick(o.at);
  assert.deepEqual(back, [first.id]);
  o.away = true;
  const second = o.ask();
  o.later(10 * MINUTE);
  o.approvals.tick(o.at);
  assert.deepEqual(back, [first.id, second.id]);
  o.ask().close();
  o.ask({ input: { command: 'pwd' } }).answer('deny');
  const released = o.ask({ input: { command: 'id' } });
  o.approvals.release(released.id, 'terminal');
  o.on = false;
  o.ask();
  o.approvals.tick(o.at);
  assert.deepEqual(back, [first.id, second.id]);
});

// ── Codex ends its turn while its hook waits ─────────────────────────────────
// Its model stops polling after a few minutes. The command still runs if the hook
// gets an allow, but it shows no prompt, and with no answer nothing runs.

const CODEX = { engine: 'codex', input: { command: 'touch /o/x' } };
const PATCH_RAN = { tool: 'Bash', input: { command: 'touch /o/x' } };
/** A Codex request whose turn has ended. `back` is what the desktop is told went back. */
function stopped(over) {
  const o = office(over);
  o.back = [];
  o.approvals.onReturned((held) => o.back.push(held));
  const a = o.ask(CODEX);
  o.hook('Stop');
  return { o, a };
}

test('Codex: the end of its turn leaves the request held, and an allow is still written and settles', async () => {
  const { o, a } = stopped();
  assert.deepEqual(a.replies, []);
  assert.deepEqual([o.waiting(), o.held.length, o.desk], [[a.id], 1, {}]);
  assert.equal(o.approvals.holdsInput('pig'), true);
  assert.equal(await a.answer('allow'), 'handed');
  assert.equal(a.replies.filter(isAllow).length, 1);
  o.ran(PATCH_RAN);
  assert.deepEqual(o.settled, [[a.id, 'applied']]);
});

test('Codex: a deny after the end of its turn is applied at once, since no further end of turn comes', async () => {
  const { o, a } = stopped();
  assert.equal(await a.answer('deny'), 'handed');
  assert.deepEqual(o.settled, [[a.id, 'applied']]);
});

const DROPS = [
  ['the desktop’s button', (o, a) => o.approvals.release(a.id, 'terminal')],
  ['coming back', (o) => { o.away = false; o.approvals.tick(o.at); }],
  ['nine minutes', (o) => { o.later(9 * MINUTE); o.approvals.tick(o.at); }],
  ['new work', (o) => o.hook('UserPromptSubmit')],
  ['a closed connection', (o, a) => a.close(), 'closed'],
  ['the last phone that could answer removed', (o) => { o.paired = false; o.approvals.tick(o.at); }]
];
for (const [name, end, closed] of DROPS) {
  test(`Codex: after the end of its turn, ${name} drops the request, and says that it did`, async () => {
    const { o, a } = stopped();
    end(o, a);
    assert.deepEqual(a.replies, closed ? [] : [null]);
    assert.deepEqual([o.waiting(), o.desk], [[], { pig: 'dropped' }]);
    assert.equal(await a.answer('allow'), 'gone');
    assert.equal(a.replies.some(isAllow), false);
    // There is no prompt, so the app may type.
    assert.equal(o.approvals.holdsInput('pig'), false);
    // Not as something its terminal asks: it is listed until it's dealt with.
    assert.deepEqual([o.back, o.approvals.dropped().map((h) => [h.id, h.dropped])], [[], [[a.id, true]]]);
  });
}

/** A Codex request dropped because its time ran out. */
function timedOut(more = {}) {
  const o = office();
  o.back = [];
  o.approvals.onReturned((held) => o.back.push(held));
  const a = o.ask({ ...CODEX, ...more });
  o.hook(more.helper ? 'SubagentStop' : 'Stop', more);
  o.later(9 * MINUTE);
  o.approvals.tick(o.at);
  return { o, a };
}

test('Codex: that a request was dropped outlasts turns and other requests, which may all be the app’s own work', async () => {
  const { o } = timedOut();
  const turn = () => { o.hook('UserPromptSubmit'); o.hook('PreToolUse', PATCH_RAN); o.hook('Stop'); };
  turn();
  turn();
  assert.deepEqual(o.desk, { pig: 'dropped' });
  const other = o.ask({ ...CODEX, input: { command: 'npm view x' } });
  assert.equal(o.approvals.dropped().length, 1, 'held beside it');
  await other.answer('allow');
  o.ran({ tool: 'Bash', input: { command: 'npm view x' } });
  turn();
  o.ask({ ...CODEX, tool: 'nobody-knows' });
  assert.deepEqual([o.desk, o.approvals.dropped().length], [{ pig: 'not-proven' }, 1], 'a prompt that is there is said first');
  o.ask({ ...CODEX, agent: 'cat' });
  assert.equal(o.approvals.dropped().length, 1);
});

test('Codex: that a request was dropped goes with a key the person types, or the session', () => {
  const clears = (clear) => {
    const { o } = timedOut();
    clear(o);
    assert.equal(o.approvals.dropped().length, o.desk.pig ? 1 : 0);
    return o.desk.pig;
  };
  assert.equal(clears((o) => o.approvals.noteKeys('pig', '\r')), undefined);
  assert.equal(clears((o) => o.approvals.noteKeys('pig', '\x1b')), undefined);
  assert.equal(clears((o) => o.approvals.noteKeys('pig', 'x')), 'dropped');
  // The app presses Escape by itself to get a waiting compact in: nobody saw anything.
  assert.equal(clears((o) => o.approvals.noteKeys('pig', '\x1b', false)), 'dropped');
  assert.equal(clears((o) => o.hook('SessionEnd')), undefined);
  assert.equal(clears((o) => o.approvals.noteTerminal('pig', false)), undefined);
});

test('Codex: the same request asked again, held or left at the desk, ends what was said of the dropped one', () => {
  for (const [away, desk] of [[true, {}], [false, { pig: 'at-desk' }]]) {
    const { o } = timedOut();
    o.away = away;
    o.ask(CODEX);
    assert.deepEqual([o.desk, o.approvals.dropped()], [desk, []]);
  }
});

test('Codex: when what was dropped runs after all, it isn’t said that nothing ran', () => {
  const { o } = timedOut();
  o.ran(PATCH_RAN);
  assert.deepEqual([o.desk, o.approvals.dropped()], [{}, []]);
});

test('Codex: the window can list what was dropped, and dismiss it', () => {
  const { o, a } = timedOut();
  let changes = 0;
  o.approvals.onDropped(() => changes++);
  assert.deepEqual(o.approvals.dropped().map((h) => [h.id, h.agent, h.dropped]), [[a.id, 'pig', true]]);
  assert.deepEqual(o.back, [], 'not said to be asking in the terminal');
  o.approvals.forget('nope');
  assert.equal(changes, 0);
  o.approvals.forget(a.id);
  assert.deepEqual([o.desk, o.approvals.dropped(), changes], [{}, [], 1]);
});

test('Codex: identical requests with no prompt go on waiting when the allowed one ran', async () => {
  const o = office();
  const a = o.ask(CODEX);
  const b = o.ask(CODEX);
  const c = o.ask(CODEX);
  o.hook('Stop');
  await a.answer('allow');
  o.ran(PATCH_RAN);
  assert.deepEqual([o.waiting(), o.desk, b.replies, c.replies], [[b.id, c.id], {}, [], []]);
});

test('Codex: identical requests with no prompt are let go without a word when a match ran unanswered', () => {
  const o = office();
  const a = o.ask(CODEX);
  const b = o.ask(CODEX);
  o.hook('Stop');
  o.ran(PATCH_RAN);
  assert.deepEqual([o.waiting(), o.desk, a.replies, b.replies], [[], {}, [null], [null]]);
  assert.equal(o.approvals.holdsInput('pig'), false);
});

test('Codex: a deny after the end of its turn, beside an allow of the same, is unconfirmed', async () => {
  const o = office();
  const a = o.ask(CODEX);
  const b = o.ask(CODEX);
  o.hook('Stop');
  await a.answer('allow');
  await b.answer('deny');
  assert.deepEqual(o.settled, [[b.id, 'unconfirmed']]);
});

const BOTH = [['deny', 'allow'], ['allow', 'deny']];
for (const [first, second] of BOTH) {
  for (const stopFirst of [true, false]) {
    test(`Codex: ${first} then ${second} of identical requests, ${stopFirst ? 'after' : 'around'} the end of the turn, are both unconfirmed`, async () => {
      const o = office();
      const a = o.ask(CODEX);
      const b = o.ask(CODEX);
      if (stopFirst) o.hook('Stop');
      await a.answer(first);
      if (!stopFirst) o.hook('Stop');
      await b.answer(second);
      o.ran(PATCH_RAN);
      o.hook('UserPromptSubmit');
      assert.deepEqual(o.settled.map(([, how]) => how), ['unconfirmed', 'unconfirmed']);
    });
  }
}

test('Codex: two denies of identical requests, one after the other, say nothing ran of the last', async () => {
  const o = office();
  const a = o.ask(CODEX);
  o.hook('Stop');
  await a.answer('deny');
  o.hook('UserPromptSubmit');
  const b = o.ask(CODEX);
  o.hook('Stop');
  await b.answer('deny');
  assert.deepEqual(o.settled.map(([, how]) => how), ['applied', 'applied']);
});

test('Codex: an older drop doesn’t speak over a newer prompt, and one key answers for both', () => {
  const o = office();
  const a = o.ask(CODEX);
  o.hook('Stop');
  const b = o.ask({ ...CODEX, input: { command: 'rm y' } });
  o.approvals.release(b.id, 'terminal');
  a.close();
  assert.deepEqual(o.desk, { pig: 'at-desk' });
  o.approvals.noteKeys('pig', 'n');
  assert.deepEqual([o.desk, o.approvals.dropped()], [{}, []]);
});

test('Codex: the session’s end or its terminal’s exit drops nothing that needs saying', () => {
  for (const end of [(o) => o.hook('SessionEnd'), (o) => o.approvals.noteTerminal('pig', false)]) {
    const { o, a } = stopped();
    end(o);
    assert.deepEqual([a.replies, o.waiting(), o.desk], [[null], [], {}]);
  }
});

test('Codex: before the end of its turn, a timeout still sends it to the terminal', () => {
  const o = office();
  o.ask(CODEX);
  o.later(9 * MINUTE);
  o.approvals.tick(o.at);
  assert.equal(o.desk.pig, 'timed-out');
});

test('Codex: a helper that ends its turn has its request dropped, and that is said', () => {
  const o = office();
  const a = o.ask({ ...CODEX, helper: 'h1' });
  o.hook('SubagentStop', { helper: 'h1' });
  assert.deepEqual([a.replies, o.waiting(), o.desk], [[null], [], { pig: 'dropped' }]);
});

test('Claude Code: the end of a turn still ends what is held, with nothing to say', () => {
  for (const [more, event] of [[{}, 'Stop'], [{ helper: 'h1' }, 'SubagentStop']]) {
    const o = office();
    const a = o.ask(more);
    o.hook(event, more);
    assert.deepEqual([a.replies, o.waiting(), o.desk], [[null], [], {}]);
  }
});

test('relay-10: ApprovalDesk enforces replay, changed digest, expiry, simultaneous desktop race, and grant revocation', async () => {
  // 1. Replay and changed digest
  const o = office();
  const a = o.ask();
  assert.equal(await a.answer('allow', 'wrong-digest'), 'changed');
  assert.deepEqual(a.replies, []);
  assert.equal(await a.answer('allow'), 'handed');
  assert.equal(await a.answer('allow'), 'gone');
  assert.equal(a.replies.length, 1);

  // 2. Expired past deadline without waiting for tick
  const b = o.ask();
  o.later(9 * MINUTE);
  assert.equal(await b.answer('allow'), 'gone');
  assert.deepEqual(b.replies, [null]);
  assert.equal(o.desk.pig, 'timed-out');

  // 3. Simultaneous desktop race (release / noteKeys)
  const c = o.ask();
  o.approvals.release(c.id, 'terminal');
  assert.equal(await c.answer('allow'), 'gone');
  assert.deepEqual(c.replies, [null]);

  const d = o.ask();
  o.approvals.noteKeys('pig', '1');
  assert.equal(await d.answer('allow'), 'gone');
  assert.deepEqual(d.replies, [null]);

  // 4. Revoked grant (paired: false) releases held approval cleanly on tick
  const e = o.ask();
  o.paired = false;
  o.approvals.tick(o.at);
  assert.equal(await e.answer('allow'), 'gone');
  assert.deepEqual(e.replies, [null]);
  assert.equal(o.desk.pig, 'not-held');
});
