'use strict';
// HookServer.onLanded: a steer or a stop counts only once the reply that
// carries it was written to an engine that honors it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const loadTs = require('./load-ts.cjs');

const { HookServer } = loadTs('src/core/hookServer.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');

function office() {
  const sent = [];
  const hive = {
    appendLog() {},
    isGod: () => false,
    recordSession() {},
    registry: () => ({ godId: null, agents: { jim: { provider: 'claude' }, dex: { provider: 'codex' }, old: {} } })
  };
  const control = new ControlRegistry();
  const sink = { send: (channel, payload) => sent.push([channel, payload]) };
  const server = new HookServer(hive, () => sink, () => ({ notifications: false }), control);
  const landed = [];
  server.onLanded((e) => landed.push(e));
  return { server, control, landed, sent };
}

/** One shim connection, as `serve` sees it. */
function socketHook(server, payload, { closed = false } = {}) {
  const conn = new EventEmitter();
  let reply;
  conn.destroyed = closed;
  conn.end = (data, cb) => { reply = JSON.parse(data); cb?.(); };
  server.serve(conn);
  conn.emit('data', Buffer.from(`${JSON.stringify(payload)}\n`));
  return reply;
}

/** One HTTP hook, as `onHttp` sees it. */
function httpHook(server, agentId, payload, { closed = false } = {}) {
  const req = Object.assign(new EventEmitter(), {
    method: 'POST', url: `/hook/${agentId}`, headers: {}, socket: { destroyed: closed }
  });
  const res = { destroyed: closed, writeHead() { return this; }, end(_data, cb) { cb?.(); } };
  server.httpTokenOk = () => true;
  server.onHttp(req, res);
  req.emit('data', Buffer.from(JSON.stringify(payload)));
  req.emit('end');
}

test('a steer lands when the reply that carries it is written', () => {
  for (const hook of [
    (s) => socketHook(s, { agent_id: 'jim', hook_event_name: 'PostToolUse' }),
    (s) => httpHook(s, 'jim', { hook_event_name: 'PostToolUse' })
  ]) {
    const { server, control, landed, sent } = office();
    control.steer('jim', 'go left');
    hook(server);
    assert.deepEqual(landed, [{ agentId: 'jim', what: 'steer', text: 'go left', note: 1 }]);
    assert.ok(sent.some(([channel]) => channel === 'hive:steerLanded'), 'the window still hears it');
  }
});

test('nothing lands on a closed socket, and the steer is kept', () => {
  for (const hook of [
    (s) => socketHook(s, { agent_id: 'jim', hook_event_name: 'PostToolUse' }, { closed: true }),
    (s) => httpHook(s, 'jim', { hook_event_name: 'PostToolUse' }, { closed: true })
  ]) {
    const { server, control, landed } = office();
    control.steer('jim', 'go left');
    hook(server);
    control.halt('jim');
    hook(server);
    assert.deepEqual(landed, []);
    assert.equal(control.snapshot('jim').pendingSteers, 1);
  }
});

test('a stop lands on any event of Claude Code', () => {
  for (const event of ['PreToolUse', 'PostToolUse', 'Stop', 'UserPromptSubmit']) {
    for (const agent of ['jim', 'old']) {
      const { server, control, landed } = office();
      control.halt(agent);
      const reply = socketHook(server, { agent_id: agent, hook_event_name: event });
      assert.equal(reply.continue, false);
      assert.deepEqual(landed, [{ agentId: agent, what: 'stop' }], `${agent} ${event}`);
    }
  }
});

test('a stop on Codex counts when the turn ends or a new one is kept from starting, not on a tool', () => {
  const { server, control, landed } = office();
  control.halt('dex');
  for (const hook_event_name of ['PreToolUse', 'PostToolUse', 'SubagentStop']) {
    httpHook(server, 'dex', { hook_event_name });
    socketHook(server, { agent_id: 'dex', hook_event_name });
  }
  assert.deepEqual(landed, []);
  socketHook(server, { agent_id: 'dex', hook_event_name: 'UserPromptSubmit' });
  httpHook(server, 'dex', { hook_event_name: 'Stop' });
  assert.deepEqual(landed, [{ agentId: 'dex', what: 'stop' }, { agentId: 'dex', what: 'stop' }]);
});

test('a status tick is no stop, and an unsubscribed listener hears nothing', () => {
  const { server, control, landed } = office();
  control.halt('jim');
  socketHook(server, { agent_id: 'jim', hook_event_name: 'Status' });
  socketHook(server, { agent_id: 'jim', hook_event_name: 'CostSample' });
  assert.deepEqual(landed, []);
  const late = [];
  server.onLanded((e) => late.push(e))();
  socketHook(server, { agent_id: 'jim', hook_event_name: 'Stop' });
  assert.equal(landed.length, 1);
  assert.deepEqual(late, []);
});

test('a listener that throws changes nothing for the engine', (t) => {
  const { server, control, landed } = office();
  const logged = t.mock.method(console, 'error', () => {});
  server.onLanded(() => { throw new Error('phone gone'); });
  control.halt('jim');
  assert.equal(socketHook(server, { agent_id: 'jim', hook_event_name: 'Stop' }).continue, false);
  assert.equal(landed.length, 1);
  assert.equal(logged.mock.callCount(), 1);
});

test('an agent that was told to stop is told once that it may go on', () => {
  const context = (r) => r.hookSpecificOutput?.additionalContext ?? '';
  const LIFTED = /stop from the floor is over/;
  for (const id of ['jim', 'dex']) {
    const { server, control } = office();
    const hook = (hook_event_name, more = {}, how) => socketHook(server, { agent_id: id, session_id: 's1', hook_event_name, ...more }, how);
    control.halt(id);
    hook('PreToolUse');
    control.resume(id);
    // The CLI hung up before it was told, so it is told at the next one.
    hook('UserPromptSubmit', {}, { closed: true });
    httpHook(server, id, { session_id: 's1', hook_event_name: 'UserPromptSubmit' }, { closed: true });
    control.steer(id, 'go left');
    const said = context(hook('UserPromptSubmit'));
    assert.match(said, LIFTED, id);
    assert.ok(said.indexOf('is over') < said.indexOf('go left'), 'the note stays last');
    assert.doesNotMatch(context(hook('UserPromptSubmit')), LIFTED, `${id} is told once`);

    // Resumed while its turn was still going.
    control.halt(id);
    hook('PreToolUse');
    control.unhalt(id);
    assert.match(context(hook('PostToolUse')), LIFTED, id);

    // Stopped again before it was told: nothing about going on.
    control.halt(id);
    hook('PreToolUse');
    assert.doesNotMatch(JSON.stringify(hook('PostToolUse')), LIFTED, id);
    // A new session never heard of the stop.
    control.resume(id);
    assert.doesNotMatch(context(hook('UserPromptSubmit', { session_id: 's2' })), LIFTED, id);
    assert.doesNotMatch(context(hook('UserPromptSubmit')), LIFTED, id);
  }
});

test('an agent that never heard of the stop is not told it was lifted', () => {
  const { server, control } = office();
  control.halt('jim');
  // Its sub agent was refused a tool, and nobody stopped the other.
  socketHook(server, { agent_id: 'helper-1', hive_agent: 'jim', session_id: 's1', hook_event_name: 'PreToolUse' });
  socketHook(server, { agent_id: 'dex', session_id: 's1', hook_event_name: 'PreToolUse' });
  control.resume('jim');
  for (const id of ['jim', 'dex']) {
    assert.doesNotMatch(JSON.stringify(socketHook(server, { agent_id: id, session_id: 's1', hook_event_name: 'UserPromptSubmit' })), /is over/, id);
  }
});

test('word that a stop is over goes to the one that heard the stop', () => {
  const OVER = /stop from the floor is over/;
  const { server, control } = office();
  const say = (hook_event_name, more = {}, how) => JSON.stringify(socketHook(server, { agent_id: 'jim', session_id: 's1', hook_event_name, ...more }, how) ?? {});
  // The engine hung up before it heard of the stop.
  control.halt('jim');
  say('PreToolUse', {}, { closed: true });
  httpHook(server, 'jim', { session_id: 's1', hook_event_name: 'PreToolUse' }, { closed: true });
  // Nor did it hear what its sub agent was told.
  say('PreToolUse', { agent_id: 'helper-1', agent_type: 'helper', hive_agent: 'jim' });
  control.resume('jim');
  assert.doesNotMatch(say('UserPromptSubmit'), OVER);

  // Its sub agent doesn't use it up, and a paused agent isn't told to use tools.
  control.halt('jim');
  say('PreToolUse');
  control.resume('jim');
  assert.doesNotMatch(say('PostToolUse', { agent_id: 'helper-1', agent_type: 'helper', hive_agent: 'jim' }), OVER);
  control.pause('jim', true);
  assert.doesNotMatch(say('UserPromptSubmit'), OVER);
  control.pause('jim', false);

  // Claude Code started with --agent has a type on its own hooks too. And a reply that fails is no reply.
  const roster = server.hive.isGod;
  server.hive.isGod = () => { throw new Error('broken'); };
  assert.equal(say('UserPromptSubmit', { agent_type: 'reviewer' }), '{}');
  server.hive.isGod = roster;
  assert.match(say('UserPromptSubmit', { agent_type: 'reviewer' }), OVER);
  control.halt('jim');
  say('PreToolUse', { agent_type: 'reviewer' });
  control.resume('jim');

  // Stopped again while that reply is still being written.
  const slow = { agent_id: 'jim', session_id: 's1', hook_event_name: 'PostToolUse' };
  assert.match(JSON.stringify(server.handle(slow)), OVER);
  assert.doesNotMatch(say('PostToolUse'), OVER, 'told once, whatever else is on its way');
  control.halt('jim');
  say('PreToolUse');
  server.replyWritten(slow);
  control.resume('jim');
  assert.match(say('UserPromptSubmit'), OVER);
});

test('a pause and a gated tool hold for sub agents, which report under their own id', () => {
  const { server, control, sent } = office();
  const use = (tool_name, more = {}) => socketHook(server, { agent_id: 'helper-1', agent_type: 'helper', hive_agent: 'jim', hook_event_name: 'PreToolUse', tool_name, ...more });
  const refused = (reply, why) => {
    assert.equal(reply.hookSpecificOutput?.permissionDecision, 'deny', JSON.stringify(reply));
    assert.match(reply.hookSpecificOutput.permissionDecisionReason, why);
  };
  assert.deepEqual(use('Bash'), {});

  control.pause('jim', true);
  refused(use('Bash'), /Paused by operator/);
  // The window knows the agent, not its helper.
  assert.deepEqual(sent.filter(([channel]) => channel === 'control:approvalRequest').map(([, e]) => e.agentId), ['jim']);
  assert.deepEqual(use('Bash', { hive_agent: 'dex' }), {}, 'another agent\u2019s helper goes on');
  control.resume('jim');
  assert.deepEqual(use('Bash'), {});

  control.gateTool('jim', 'WebFetch', true);
  refused(use('WebFetch'), /WebFetch is gated/);
  assert.deepEqual(use('Bash'), {});
});
