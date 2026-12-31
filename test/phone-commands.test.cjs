'use strict';
// What a phone with permission can do (phone-12): each command happens at most once, shows how far it
// got, and is recorded without its text. The hive, the controls, the hook server and the jobs are real.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setImmediate: settled } = require('node:timers/promises');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { createCommandGate } = loadTs('src/main/phone/commands.ts');
const { startOf } = loadTs('src/main/phone/view.ts');
const { phoneQuestions } = loadTs('src/main/phone/viewQuestions.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');
const { HookServer } = loadTs('src/core/hookServer.ts');
const { createApprovalDesk } = loadTs('src/core/approvals.ts');
const { answerAsPerson, bindHumanAnswers } = loadTs('src/main/humanAnswers.ts');
const { JobBook } = loadTs('src/shared/jobs.ts');
const { readFromOffice } = loadTs('src/shared/phone/protocol.ts');

const START = Date.parse('2026-12-26T09:00:00.000Z');
const ASKED = '2026-12-26T08:00:00.000Z';
const PHONE = 'phone-one-1';
const OTHER = 'phone-two-2';
const WORD = 'MARKERWORD';
const POINTS = ['known', 'check', 'target', 'save', 'ack', 'run', 'outcome'];
const never = new Promise(() => {});

/** An office with a bear, a pig (Claude) and a frog (Codex), and one phone that may give instructions. */
async function office(t, over = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-commands-'));
  const hive = new HiveManager(() => home);
  t.after(() => removeHive(home, hive));
  await hive.ensureAgent({ id: 'god', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'pig', name: 'Pig', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'frog', name: 'Frog', provider: 'codex', cwd: home });
  bindHumanAnswers({ hive });

  const o = {
    home, hive, time: START, lines: [], sent: [], goes: [], terminals: new Map([['god', START], ['pig', START], ['frog', START]]),
    canStop: { claude: true, codex: true },
    phones: new Map([[PHONE, { name: 'My phone', can: ['command'] }], [OTHER, { name: 'Other phone', can: ['command'] }]]),
    file: path.join(home, 'phone', 'commands.jsonl')
  };
  fs.mkdirSync(path.dirname(o.file));
  o.control = new ControlRegistry();
  o.server = new HookServer(hive, () => ({ send() {} }), () => ({ notifications: false }), o.control);
  o.book = new JobBook(undefined, () => o.time);
  o.goOn = async (job, how) => { o.goes.push([job, how]); o.book.carryOn(job); return { ok: true, problems: [] }; };

  o.deps = {
    file: o.file,
    now: () => o.time,
    log: (line) => o.lines.push(line),
    phone: (id) => o.phones.get(id),
    send: (device, m) => o.sent.push([device, structuredClone(m)]),
    office: {
      registry: () => hive.registry(),
      terminal: (id) => (o.terminals.has(id) ? { id: `pty-${id}`, startedAt: o.terminals.get(id) } : undefined),
      cards: () => hive.tasks().tasks,
      jobs: () => o.book.data.jobs,
      enabled: () => hive.enabled(),
      tellBear: (text) => hive.send({ to: 'god', act: 'request', subject: 'Task from the human', body: text }, 'human'),
      answer: answerAsPerson,
      control: o.control,
      onLanded: (cb) => o.server.onLanded(cb),
      goOn: (job, how) => o.goOn(job, how),
      canStop: (engine) => o.canStop[engine] === true
    },
    ...over
  };
  /** A new run of the app on the same files. */
  o.open = (more = {}) => {
    o.gate?.close();
    o.gate = createCommandGate({ ...o.deps, ...more });
    return o.gate;
  };
  o.open();

  o.session = (device = PHONE) => ({ device, can: () => o.phones.get(device)?.can ?? [], front: () => true, send: (m) => o.deps.send(device, m) });
  let made = 0;
  o.id = () => `command-${String(++made).padStart(4, '0')}`;
  o.start = (agent) => startOf(`pty-${agent}`, o.terminals.get(agent));
  o.message = (command, more = {}) => ({ t: 'command', id: o.id(), expires: o.time + 25_000, do: command, ...more });
  o.take = async (command, more, device) => {
    const m = o.message(command, more);
    await o.gate.take(o.session(device), m);
    return o.last(m.id);
  };
  /** The last thing said about a command, checked as the phone reads it. */
  o.last = (id) => {
    const said = o.sent.filter(([, m]) => m.id === id).at(-1)?.[1];
    if (!said) return undefined;
    assert.deepEqual(readFromOffice(said), said, 'the phone reads all of it');
    const { t: _, id: __, ...rest } = said;
    return rest;
  };
  o.stages = (id) => o.sent.filter(([, m]) => m.id === id).map(([, m]) => m.stage);
  o.inbox = () => hive.inbox('god');
  o.hook = (agent, event) => {
    const conn = new EventEmitter();
    conn.destroyed = false;
    conn.end = (data, cb) => cb?.();
    o.server.serve(conn);
    conn.emit('data', Buffer.from(`${JSON.stringify({ agent_id: agent, hook_event_name: event })}\n`));
  };
  /** An open question, and the command that answers it as the phone would. */
  o.question = (extra = {}) => {
    hive.writeTasks([{
      id: 'ship', title: 'Ship it', status: 'blocked', dependsOn: [], priority: 3, createdAt: ASKED,
      humanQA: [{ q: 'Which one?', askedAt: ASKED, options: [{ label: 'A' }, { label: 'B' }], ...extra }]
    }]);
    const [question] = phoneQuestions(hive.tasks().tasks).questions;
    return { a: 'answer', taskId: question.taskId, ref: question.ref, text: `B ${WORD}`, chosen: [1] };
  };
  o.card = () => hive.tasks().tasks[0];
  return o;
}

const tell = (text = `Do it ${WORD}`) => ({ a: 'tell-bear', text });

// ── The gate ─────────────────────────────────────────────────────────────────

test('a message to the bear is acknowledged, then applied, once it is in the hive', async (t) => {
  const o = await office(t);
  const m = o.message(tell());
  await o.gate.take(o.session(), m);
  assert.deepEqual(o.stages(m.id), ['acknowledged', 'applied']);
  const [message] = o.inbox();
  assert.equal(o.inbox().length, 1);
  assert.deepEqual([message.from, message.to, message.act, message.body], ['human', 'god', 'request', `Do it ${WORD}`]);
});

test('the same ID again says how it went and runs nothing, also after a restart', async (t) => {
  const o = await office(t);
  const m = o.message(tell());
  await o.gate.take(o.session(), m);
  await o.gate.take(o.session(), m);
  o.open();
  await o.gate.take(o.session(), { ...m, expires: o.time + 25_000 });
  assert.deepEqual(o.stages(m.id), ['acknowledged', 'applied', 'applied', 'applied']);
  assert.equal(o.inbox().length, 1);
});

test('two copies at once run once', async (t) => {
  const o = await office(t);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  o.open({ at: (point) => (point === 'ack' ? held : undefined) });
  const m = o.message(tell());
  const first = o.gate.take(o.session(), m);
  const second = o.gate.take(o.session(), m);
  release();
  await Promise.all([first, second]);
  assert.equal(o.inbox().length, 1);
});

test('one phone\'s ID is not another\'s', async (t) => {
  const o = await office(t);
  const m = o.message(tell());
  await o.gate.take(o.session(), m);
  await o.gate.take(o.session(OTHER), m);
  assert.equal(o.inbox().length, 2);
});

test('an expired command, and one dated by a clock an hour ahead, are refused', async (t) => {
  const o = await office(t);
  for (const expires of [o.time - 1, o.time + 30_001, o.time + 3_600_000]) {
    assert.deepEqual(await o.take(tell(), { expires }), { stage: 'refused', reason: 'expired' });
  }
  assert.equal(o.inbox().length, 0);
  assert.equal((await o.take(tell(), { expires: o.time + 30_000 })).stage, 'applied');
});

test('a command that does not fit the protocol is refused as invalid', async (t) => {
  const o = await office(t);
  assert.deepEqual(await o.take(tell('x'.repeat(4001))), { stage: 'refused', reason: 'invalid' });
  assert.deepEqual(await o.take({ ...o.question(), text: 'x'.repeat(4001) }), { stage: 'refused', reason: 'invalid' });
  assert.equal(o.inbox().length, 0);
});

test('a read-only phone is refused every command, and nothing changes', async (t) => {
  const o = await office(t);
  o.phones.set(PHONE, { name: 'My phone', can: [] });
  const before = JSON.stringify([o.inbox(), o.control.snapshot('pig')]);
  for (const command of [
    tell(), o.question(), { a: 'steer', agent: 'pig', start: o.start('pig'), text: 'left' },
    { a: 'pause', agent: 'pig', start: o.start('pig') }, { a: 'resume', agent: 'pig', start: o.start('pig') },
    { a: 'stop', agent: 'pig', start: o.start('pig') }, { a: 'go-on', job: 'job-1', stoppedSeq: 1 },
    { a: 'approve', approval: 'approval-1', digest: 'abc', decision: 'allow' }
  ]) {
    assert.deepEqual(await o.take(command), { stage: 'refused', reason: 'not-permitted' }, command.a);
  }
  assert.equal(JSON.stringify([o.inbox(), o.control.snapshot('pig')]), before);
  assert.equal(o.card().humanQA[0].a, undefined);
  assert.deepEqual(o.goes, []);
});

test('a permission or a phone taken away after the acknowledgement stops it running', async (t) => {
  for (const take of [(o) => o.phones.set(PHONE, { name: 'My phone', can: [] }), (o) => o.phones.delete(PHONE)]) {
    const o = await office(t);
    o.open({ at: (point) => { if (point === 'run') take(o); } });
    const m = o.message(tell());
    await o.gate.take(o.session(), m);
    assert.deepEqual(o.stages(m.id), ['acknowledged', 'refused']);
    assert.equal(o.last(m.id).reason, 'not-permitted');
    assert.equal(o.inbox().length, 0);
  }
});

test('an approval is refused as not available where nothing holds requests', async (t) => {
  const o = await office(t);
  o.phones.set(PHONE, { name: 'My phone', can: ['command', 'approve'] });
  assert.deepEqual(await o.take({ a: 'approve', approval: 'approval-1', digest: 'abc', decision: 'allow' }), { stage: 'refused', reason: 'not-available' });
});

test('a disk that cannot be written refuses, and nothing runs', async (t) => {
  const o = await office(t);
  fs.mkdirSync(o.file);
  const m = o.message(tell());
  await o.gate.take(o.session(), m);
  assert.deepEqual(o.stages(m.id), ['refused']);
  assert.equal(o.last(m.id).reason, 'failed');
  await o.gate.take(o.session(), m);
  assert.equal(o.inbox().length, 0);
});

// ── Approvals ────────────────────────────────────────────────────────────────

/** An office that holds requests, and a phone that may approve. */
async function approving(t) {
  const o = await office(t);
  o.phones.set(PHONE, { name: 'My phone', can: ['command', 'approve'] });
  o.away = true;
  o.desk = createApprovalDesk({
    now: () => o.time, on: () => true, away: () => o.away, paired: () => true, reach: () => true, available: () => true,
    attention: { setHeld() {}, setDesk() {}, answered() {} }
  });
  o.deps.office.approvals = o.desk;
  o.deps.office.awaitingApproval = (agent) => o.desk.list().some((h) => h.agent === agent);
  o.open();
  o.ask = (more = {}) => {
    const replies = [];
    const held = o.desk.request({
      agent: 'pig', engine: 'claude', session: 's1', cwd: '/w', tool: 'Bash', input: { command: `echo ${WORD}` },
      reply: async (body) => { replies.push(body); return true; }, onClosed() {}, ...more
    });
    return { replies, held, command: (decision = 'allow', digest = held.digest) => ({ a: 'approve', approval: held.id, digest, decision }) };
  };
  o.ran = () => o.desk.noteHook('pig', 'PostToolUse', { session: 's1', tool: 'Bash', input: { command: `echo ${WORD}` } });
  return o;
}

test('an approval is acknowledged, handed over, and applied when the engine shows it', async (t) => {
  const o = await approving(t);
  const a = o.ask();
  const m = o.message(a.command());
  await o.gate.take(o.session(), m);
  assert.equal(a.replies.length, 1);
  assert.deepEqual(o.stages(m.id), ['acknowledged', 'acknowledged']);
  assert.deepEqual(o.last(m.id), { stage: 'acknowledged', detail: { handed: true } });
  o.gate.ask(o.session(), [m.id]);
  assert.deepEqual(o.last(m.id), { stage: 'acknowledged', detail: { handed: true } }, 'also when the phone asks again');
  o.ran();
  assert.deepEqual(o.last(m.id), { stage: 'applied', detail: { handed: true } });
  await o.gate.take(o.session(), m);
  assert.equal(a.replies.length, 1);
});

test('what became of it: answered at the desk first, or nobody knows', async (t) => {
  const o = await approving(t);
  let a = o.ask();
  let m = o.message(a.command('deny'));
  await o.gate.take(o.session(), m);
  o.ran();
  assert.deepEqual(o.last(m.id), { stage: 'refused', reason: 'answered', detail: { by: 'desktop', at: new Date(o.time).toISOString(), handed: true } });
  a = o.ask();
  m = o.message(a.command('allow'));
  await o.gate.take(o.session(), m);
  o.desk.noteHook('pig', 'Stop', { session: 's1' });
  assert.deepEqual(o.last(m.id), { stage: 'unknown', detail: { handed: true } });
});

test('a request that is over, was changed, or was never there', async (t) => {
  const o = await approving(t);
  const a = o.ask();
  assert.deepEqual(await o.take(a.command('allow', 'another')), { stage: 'refused', reason: 'changed' });
  o.desk.release(a.held.id, 'terminal');
  assert.deepEqual(await o.take(a.command()), { stage: 'refused', reason: 'gone' });
  assert.deepEqual(await o.take({ a: 'approve', approval: 'approval-1', digest: 'abc', decision: 'allow' }), { stage: 'refused', reason: 'gone' });
  assert.deepEqual(a.replies, [null]);
});

test('a request that goes between the acknowledgement and the answer is gone, and a removed phone allows nothing', async (t) => {
  for (const [go, reason] of [[(o, a) => o.desk.release(a.held.id, 'back'), 'gone'], [(o) => o.phones.delete(PHONE), 'not-permitted']]) {
    const o = await approving(t);
    const a = o.ask();
    o.open({ at: (point) => { if (point === 'run') go(o, a); } });
    const m = o.message(a.command());
    await o.gate.take(o.session(), m);
    assert.deepEqual(o.stages(m.id), ['acknowledged', 'refused']);
    assert.equal(o.last(m.id).reason, reason);
    assert.equal(a.replies.some((b) => b), false);
  }
});

test('two phones answer: one is handed over, the other is too late', async (t) => {
  const o = await approving(t);
  o.phones.set(OTHER, { name: 'Other phone', can: ['command', 'approve'] });
  const a = o.ask();
  const first = o.message(a.command('allow'));
  const second = o.message(a.command('deny'));
  await Promise.all([o.gate.take(o.session(), first), o.gate.take(o.session(OTHER), second)]);
  assert.equal(a.replies.length, 1);
  assert.deepEqual(o.last(first.id).stage, 'acknowledged');
  assert.deepEqual(o.last(second.id), { stage: 'refused', reason: 'gone' });
});

test('a phone that may only command approves nothing', async (t) => {
  const o = await approving(t);
  const a = o.ask();
  assert.deepEqual(await o.take(a.command(), {}, OTHER), { stage: 'refused', reason: 'not-permitted' });
  assert.deepEqual(a.replies, []);
});

test('an agent that waits for an approval is not stopped', async (t) => {
  const o = await approving(t);
  o.ask();
  assert.deepEqual(await o.take({ a: 'stop', agent: 'pig', start: o.start('pig') }), { stage: 'refused', reason: 'not-available' });
  assert.equal(o.control.snapshot('pig').halted, false);
});

for (const [name, reason, on, off] of [
  ['a paused agent', 'paused', (c) => c.pause('pig', true), (c) => c.resume('pig')],
  ['an agent stopped at the computer', 'paused', (c) => c.halt('pig'), (c) => c.resume('pig')],
  ['a blocked tool', 'gated', (c) => c.gateTool('pig', 'Bash', true), (c) => c.gateTool('pig', 'Bash', false)]
]) {
  test(`${name}: a request that already waited can be denied, not allowed, until that is over`, async (t) => {
    const o = await approving(t);
    const first = o.ask();
    const helpers = o.ask({ helper: 'scout', input: { command: 'echo helper' } });
    on(o.control);
    for (const a of [first, helpers]) {
      assert.deepEqual(await o.take(a.command()), { stage: 'refused', reason });
      assert.deepEqual(a.replies, []);
    }
    assert.equal(o.desk.list().length, 2, 'both still wait');
    assert.equal((await o.take(helpers.command('deny'))).stage, 'acknowledged');
    assert.equal(helpers.replies[0].hookSpecificOutput.decision.behavior, 'deny');
    off(o.control);
    assert.deepEqual(await o.take(first.command()), { stage: 'acknowledged', detail: { handed: true } });
    assert.equal(first.replies[0].hookSpecificOutput.decision.behavior, 'allow');
  });

  test(`${name}: set between the acknowledgement and the answer, it still counts`, async (t) => {
    const o = await approving(t);
    const a = o.ask();
    o.open({ at: (point) => { if (point === 'run') on(o.control); } });
    const m = o.message(a.command());
    await o.gate.take(o.session(), m);
    assert.deepEqual(o.stages(m.id), ['acknowledged', 'refused']);
    assert.equal(o.last(m.id).reason, reason);
    assert.deepEqual(a.replies, []);
    assert.equal(o.desk.list().length, 1);
  });
}

test('a pause on one agent, or a block on another tool, holds nobody else\'s request', async (t) => {
  const o = await approving(t);
  const a = o.ask();
  o.control.pause('frog', true);
  o.control.gateTool('pig', 'Write', true);
  assert.equal((await o.take(a.command())).stage, 'acknowledged');
  assert.equal(a.replies[0].hookSpecificOutput.decision.behavior, 'allow');
});

test('the record names the tool, the decision and the digest, never the action', async (t) => {
  const o = await approving(t);
  const a = o.ask();
  const m = o.message(a.command());
  await o.gate.take(o.session(), m);
  const row = { at: START, device: PHONE, name: 'My phone', a: 'approve', on: 'Pig', tool: 'Bash', decision: 'allow', digest: a.held.digest, stage: 'acknowledged' };
  assert.deepEqual(o.gate.record(), [row]);
  assert.doesNotMatch(fs.readFileSync(o.file, 'utf8') + o.lines.join(), new RegExp(WORD));
  o.open();
  assert.deepEqual(o.gate.record(), [{ ...row, stage: 'unknown' }], 'after a restart nobody can say');
});

// ── The record ───────────────────────────────────────────────────────────────

test('the record says when, which phone, what, on whom and how it ended, and never the text', async (t) => {
  const o = await office(t);
  await o.take(tell());
  o.time += 1000;
  await o.take({ a: 'steer', agent: 'pig', start: 'yesterday-session', text: `left ${WORD}` });
  o.time += 1000;
  await o.take(o.question());
  assert.deepEqual(o.gate.record(), [
    { at: START + 2000, device: PHONE, name: 'My phone', a: 'answer', on: o.card().id, stage: 'applied' },
    { at: START + 1000, device: PHONE, name: 'My phone', a: 'steer', on: 'Pig', stage: 'refused', reason: 'changed' },
    { at: START, device: PHONE, name: 'My phone', a: 'tell-bear', on: 'Michael', stage: 'applied' }
  ]);
  assert.doesNotMatch(fs.readFileSync(o.file, 'utf8') + o.lines.join(), new RegExp(WORD));
});

test('the record keeps 30 days and 1,000 rows, and IDs for a day however many there are', async (t) => {
  const o = await office(t);
  const old = o.message(tell());
  await o.gate.take(o.session(), old);
  o.time += 30 * 86_400_000 + 1;
  assert.deepEqual(o.gate.record(), []);
  const rows = Array.from({ length: 1005 }, (_, i) => ({
    id: `made-up-${String(i).padStart(4, '0')}`, device: PHONE, name: 'My phone', a: 'tell-bear', stage: 'applied', at: o.time - 86_400_000 - 2000 + i
  }));
  const today = { id: 'made-up-today', device: PHONE, name: 'My phone', a: 'tell-bear', stage: 'applied', at: o.time - 1000 };
  fs.writeFileSync(o.file, [today, ...rows].map((r) => `${JSON.stringify(r)}\n`).join(''));
  o.open();
  assert.equal(o.gate.record().length, 1000);
  assert.equal(o.gate.record()[0].at, today.at);
  assert.equal(fs.readFileSync(o.file, 'utf8').trim().split('\n').length, 1000);
});

// ── Each command ─────────────────────────────────────────────────────────────

const agentCommand = (o, a, agent = 'pig', more = {}) => ({ a, agent, start: o.start(agent), ...more });

test('an answer goes on the card by the desktop\'s own function, and the agent is told', async (t) => {
  const o = await office(t);
  assert.deepEqual(await o.take(o.question()), { stage: 'applied' });
  assert.equal(o.card().humanQA[0].a, `B ${WORD}`);
  assert.deepEqual(o.card().humanQA[0].chosen, [1]);
  assert.match(o.inbox()[0].subject, /^HUMAN ANSWER/);
});

test('the positions a phone picked are those of the options it was shown', async (t) => {
  const o = await office(t);
  const command = o.question({ options: [{ label: '' }, { label: 'A' }, { label: 'B' }] });
  assert.equal((await o.take({ ...command, chosen: [1] })).stage, 'applied');
  assert.deepEqual(o.card().humanQA[0].chosen, [2]);
});

test('a pick that is no option is refused as invalid', async (t) => {
  const o = await office(t);
  assert.deepEqual(await o.take({ ...o.question(), chosen: [5] }), { stage: 'refused', reason: 'invalid' });
  assert.equal(o.card().humanQA[0].a, undefined);
});

test('both answers at once: one wins, and the other hears who was first and when', async (t) => {
  const o = await office(t);
  const command = o.question();
  const [a, b] = [o.message(command), o.message({ ...command, text: 'A' })];
  await Promise.all([o.gate.take(o.session(), a), o.gate.take(o.session(OTHER), b)]);
  assert.equal(o.last(a.id).stage, 'applied');
  assert.deepEqual(o.last(b.id), { stage: 'refused', reason: 'answered', detail: { by: 'phone', at: new Date(o.time).toISOString() } });
  assert.equal(o.card().humanQA[0].a, command.text);
  assert.deepEqual(o.gate.answeredBy(command), { device: PHONE, at: o.time });
  assert.equal(o.inbox().length, 1);
});

test('a question already answered at the desk says so, and when', async (t) => {
  const o = await office(t);
  const command = o.question();
  const answeredAt = '2026-12-26T08:59:00.000Z';
  assert.equal(answerAsPerson({ taskId: command.taskId, ref: command.ref, change: { a: 'A', answeredAt } }).ok, true);
  assert.deepEqual(await o.take(command), { stage: 'refused', reason: 'answered', detail: { by: 'desktop', at: answeredAt } });
});

test('options rewritten since are a change, and a question taken away is gone', async (t) => {
  const o = await office(t);
  const command = o.question();
  o.question({ options: [{ label: 'C' }, { label: 'D' }] });
  assert.equal((await o.take({ ...command, taskId: o.card().id })).reason, 'changed');
  o.hive.writeTasks([]);
  assert.equal((await o.take(command)).reason, 'gone');
});

test('pause and resume are the desktop\'s, and applied once set', async (t) => {
  const o = await office(t);
  assert.deepEqual(await o.take(agentCommand(o, 'pause')), { stage: 'applied' });
  assert.equal(o.control.snapshot('pig').paused, true);
  assert.deepEqual(await o.take(agentCommand(o, 'resume')), { stage: 'applied' });
  assert.equal(o.control.snapshot('pig').paused, false);
});

test('a command meant for yesterday\'s session, or for somebody who left, does nothing', async (t) => {
  const o = await office(t);
  const commands = ['pause', 'resume', 'stop'].map((a) => agentCommand(o, a)).concat(agentCommand(o, 'steer', 'pig', { text: 'left' }));
  o.terminals.set('pig', START + 1);
  for (const command of commands) assert.equal((await o.take(command)).reason, 'changed', command.a);
  o.terminals.delete('pig');
  assert.equal((await o.take(commands[0])).reason, 'changed');
  assert.equal((await o.take({ a: 'pause', agent: 'nobody', start: 'a' })).reason, 'gone');
  assert.deepEqual(o.control.snapshot('pig'), new ControlRegistry().snapshot('pig'));
});

test('stop, pause and steer need the engine\'s stop feature; resume does not', async (t) => {
  const o = await office(t);
  o.canStop.claude = false;
  for (const a of ['pause', 'stop']) assert.equal((await o.take(agentCommand(o, a))).reason, 'not-available', a);
  assert.equal((await o.take(agentCommand(o, 'steer', 'pig', { text: 'left' }))).reason, 'not-available');
  assert.equal((await o.take(agentCommand(o, 'resume'))).stage, 'applied');
  assert.equal((await o.take(agentCommand(o, 'pause', 'frog'))).stage, 'applied');
});

test('an agent waiting for an approval is not stopped', async (t) => {
  const o = await office(t);
  o.deps.office.awaitingApproval = (agent) => agent === 'pig';
  o.open();
  assert.equal((await o.take(agentCommand(o, 'stop'))).reason, 'not-available');
  assert.equal(o.control.snapshot('pig').halted, false);
});

test('a stop is applied once the reply that carries it is written, and only the first time', async (t) => {
  const o = await office(t);
  const m = o.message(agentCommand(o, 'stop'));
  await o.gate.take(o.session(), m);
  assert.deepEqual(o.stages(m.id), ['acknowledged']);
  assert.equal(o.control.snapshot('pig').halted, true);
  o.hook('pig', 'PostToolUse');
  o.hook('pig', 'Stop');
  assert.deepEqual(o.stages(m.id), ['acknowledged', 'applied']);
});

test('a stop on Codex is applied when its turn ends, not on a tool, and one taken back is refused', async (t) => {
  const o = await office(t);
  const m = o.message(agentCommand(o, 'stop', 'frog'));
  await o.gate.take(o.session(), m);
  for (const event of ['PreToolUse', 'PostToolUse', 'SubagentStop', 'PreToolUse']) o.hook('frog', event);
  assert.deepEqual(o.stages(m.id), ['acknowledged'], 'Codex goes on after all of these');
  o.hook('frog', 'Stop');
  assert.deepEqual(o.stages(m.id), ['acknowledged', 'applied']);

  const taken = o.message(agentCommand(o, 'stop', 'frog'));
  o.control.resume('frog');
  await o.gate.take(o.session(), taken);
  o.hook('frog', 'PreToolUse');
  o.control.resume('frog');
  assert.deepEqual(o.stages(taken.id), ['acknowledged', 'refused']);
  assert.equal(o.last(taken.id).reason, 'changed');
});

test('a stop refuses the tools of an agent\'s sub agents too, and that does not count as applied', async (t) => {
  const o = await office(t);
  const helper = (hive_agent, hook_event_name = 'PreToolUse') => o.server.handle({ agent_id: 'helper-1', agent_type: 'general-purpose', hive_agent, hook_event_name, tool_name: 'Bash' });
  const m = o.message(agentCommand(o, 'stop'));
  await o.gate.take(o.session(), m);
  o.control.halt('frog');
  for (const id of ['pig', 'frog']) assert.equal(helper(id).hookSpecificOutput.permissionDecision, 'deny', id);
  assert.equal('continue' in helper('frog'), false);
  assert.deepEqual(helper('god'), {}, 'someone else\'s helper goes on');
  assert.deepEqual(helper('pig', 'PostToolUse'), {});
  assert.deepEqual(o.stages(m.id), ['acknowledged']);

  const at = await o.server.startHttp();
  t.after(() => o.server.stopHttp());
  const res = await fetch(`http://127.0.0.1:${at.port}/hook/pig`, {
    method: 'POST', headers: { authorization: `Bearer ${at.token}` },
    body: JSON.stringify({ agent_id: 'helper-1', hook_event_name: 'PreToolUse', tool_name: 'Bash' })
  });
  assert.equal((await res.json()).hookSpecificOutput.permissionDecision, 'deny', 'over HTTP the address says whose it is');
  o.control.resume('pig');
  assert.deepEqual(helper('pig'), {});
});

test('a stop that keeps a new Codex turn from starting is applied', async (t) => {
  const o = await office(t);
  const m = o.message(agentCommand(o, 'stop', 'frog'));
  await o.gate.take(o.session(), m);
  assert.equal(o.server.handle({ agent_id: 'frog', hook_event_name: 'UserPromptSubmit', prompt: 'more' }).continue, false);
  o.hook('frog', 'UserPromptSubmit');
  assert.deepEqual(o.stages(m.id), ['acknowledged', 'applied']);
});

test('a stop refuses the next tool, in the words each engine takes', async (t) => {
  const o = await office(t);
  const use = (agent_id, hook_event_name = 'PreToolUse') => o.server.handle({ agent_id, hook_event_name, tool_name: 'Bash' });
  for (const id of ['pig', 'frog']) { o.control.halt(id); o.control.pause(id, true); }
  // Seen with Claude Code 2.1.358: `continue: false` alone still runs the tool.
  assert.equal(use('pig').continue, false);
  // Seen with Codex 0.180.0: a reply with `continue` in it is thrown away, the deny too.
  assert.deepEqual(Object.keys(use('frog')), ['hookSpecificOutput']);
  for (const id of ['pig', 'frog', 'nobody-we-know']) {
    o.control.halt(id);
    const said = use(id).hookSpecificOutput;
    assert.equal(said.hookEventName, 'PreToolUse', id);
    assert.equal(said.permissionDecision, 'deny', id);
    assert.match(said.permissionDecisionReason, /end your turn/, id);
  }
  // Here `continue: false` would only swap the tool's result for our words.
  assert.equal('continue' in use('frog', 'PostToolUse'), false);
  assert.equal(use('pig', 'PostToolUse').continue, false);
  for (const event of ['PreCompact', 'SessionStart']) assert.deepEqual(use('frog', event), {}, event);
  o.control.resume('frog');
  assert.deepEqual(use('frog'), {});
});

test('a steer is applied when its own words land, after the same words queued before it', async (t) => {
  const o = await office(t);
  o.control.steer('pig', 'again');
  const steer = (text) => o.message(agentCommand(o, 'steer', 'pig', { text }));
  const [a, b, c] = [steer(' again '), steer('again'), steer(`other ${WORD}`)];
  for (const m of [a, b, c]) await o.gate.take(o.session(), m);
  const stages = () => [a, b, c].map((m) => o.last(m.id).stage);
  o.hook('pig', 'PostToolUse');
  assert.deepEqual(stages(), ['acknowledged', 'acknowledged', 'acknowledged'], 'the desktop\'s own note went first');
  o.hook('pig', 'PostToolUse');
  assert.deepEqual(stages(), ['applied', 'acknowledged', 'acknowledged']);
  o.hook('pig', 'PostToolUse');
  o.hook('pig', 'PostToolUse');
  assert.deepEqual(stages(), ['applied', 'applied', 'applied']);
});

test('a phone that is removed is no longer waited for', async (t) => {
  const o = await office(t);
  const m = o.message(agentCommand(o, 'stop'));
  await o.gate.take(o.session(), m);
  o.gate.dropDevice(PHONE);
  o.hook('pig', 'PostToolUse');
  assert.deepEqual(o.stages(m.id), ['acknowledged']);
  assert.equal(o.gate.record()[0].stage, 'unknown');
});

/** A job the app cut off, and the command that goes on with it. */
function cutOff(o) {
  const job = o.book.request('Make the invoices', 'request-1');
  o.book.mail({ id: 'mail-1', from: 'god', to: 'pig', act: 'request', subject: 'Invoices', job: job.id }, { godId: 'god', delivered: ['pig'], current: null, people: new Set(['human']) });
  o.book.read('pig', ['mail-1'], 'god');
  o.book.interrupt('god');
  return { a: 'go-on', job: job.id, stoppedSeq: o.book.data.jobs[0].events.filter((e) => e.kind === 'stopped').at(-1).seq };
}

test('go on runs the desktop\'s own, with a new session only for whoever was chosen', async (t) => {
  const o = await office(t);
  const command = cutOff(o);
  assert.deepEqual(await o.take({ ...command, fresh: ['pig'] }), { stage: 'applied' });
  assert.deepEqual(o.goes, [[command.job, { fresh: ['pig'] }]]);
  assert.equal((await o.take(command)).reason, 'changed', 'it is not cut off any more');
  assert.equal(o.goes.length, 1);
});

test('go on for a job that stopped again since is changed, and for one that is not there, gone', async (t) => {
  const o = await office(t);
  const command = cutOff(o);
  assert.equal((await o.take({ ...command, stoppedSeq: command.stoppedSeq - 1 })).reason, 'changed');
  assert.equal((await o.take({ ...command, job: 'job-99' })).reason, 'gone');
  assert.deepEqual(o.goes, []);
});

test('problems come back in the desktop\'s words, without secrets, and are not written down', async (t) => {
  const o = await office(t);
  const command = cutOff(o);
  const key = `sk-ant-api03-${'a1B2'.repeat(24)}`;
  o.goOn = async () => ({ ok: false, problems: [{ agent: 'pig', kind: 'failed', why: `${WORD} ${key}` }] });
  const said = await o.take(command);
  assert.equal(said.reason, 'problems');
  assert.equal(said.detail.problems[0].kind, 'failed');
  assert.ok(said.detail.problems[0].why.startsWith(WORD) && !said.detail.problems[0].why.includes(key));
  assert.doesNotMatch(fs.readFileSync(o.file, 'utf8'), new RegExp(WORD));
});

test('a command that breaks halfway is unknown, and is not run again', async (t) => {
  const o = await office(t);
  const command = cutOff(o);
  let tries = 0;
  o.goOn = async () => { tries++; throw new Error(`boom ${WORD}`); };
  const m = o.message(command);
  await o.gate.take(o.session(), m);
  await o.gate.take(o.session(), m);
  assert.equal(o.last(m.id).stage, 'unknown');
  assert.equal(tries, 1);
  assert.doesNotMatch(o.lines.join(), new RegExp(WORD));
});

test('the message a phone sent to the bear is known as its own', async (t) => {
  const o = await office(t);
  const m = o.message(tell());
  await o.gate.take(o.session(), m);
  assert.deepEqual(o.gate.sentBy(o.inbox()[0].id), { device: PHONE, id: m.id });
  o.open();
  assert.deepEqual(o.gate.sentBy(o.inbox()[0].id), { device: PHONE, id: m.id });
  assert.equal(o.gate.sentBy('another'), undefined);
});

// ── Cut off, and killed (A17, A18, A19) ──────────────────────────────────────

/** How often each command's effect happened. */
async function effects(t) {
  const o = await office(t);
  let steers = 0;
  const steer = o.control.steer.bind(o.control);
  o.control.steer = (...args) => { steers++; steer(...args); };
  return {
    o,
    each: {
      'tell-bear': { command: () => tell(), count: () => o.inbox().length },
      steer: { command: () => agentCommand(o, 'steer', 'pig', { text: 'left' }), count: () => steers },
      answer: { command: () => o.question(), count: () => (o.card().humanQA[0].a ? 1 : 0) },
      'go-on': { command: () => cutOff(o), count: () => o.goes.length }
    }
  };
}

const KINDS = ['tell-bear', 'steer', 'answer', 'go-on'];
/** What \`ask\` must say, by the point the connection or the app went. */
const AFTER_KILL = { known: 'never-arrived', check: 'never-arrived', target: 'never-arrived', save: 'never-arrived', ack: 'unknown', run: 'unknown', outcome: 'unknown' };

for (const kind of KINDS) {
  test(`${kind}: the connection goes at each point, and ask says how it went`, async (t) => {
    for (const point of POINTS) {
      const { o, each } = await effects(t);
      let connected = true;
      o.deps.send = (device, m) => { if (connected) o.sent.push([device, structuredClone(m)]); };
      o.open({ at: (reached) => { if (reached === point) connected = false; } });
      const m = o.message(each[kind].command());
      await o.gate.take(o.session(), m);
      connected = true;
      o.gate.ask(o.session(), [m.id]);
      assert.equal(o.last(m.id).stage, kind === 'steer' ? 'acknowledged' : 'applied', point);
      assert.equal(each[kind].count(), 1, point);
    }
  });

  test(`${kind}: the app dies at each point, and after a restart nothing runs again`, async (t) => {
    for (const point of POINTS) {
      const { o, each } = await effects(t);
      let dead = false;
      o.open({ at: (reached) => { if (reached === point) { dead = true; return never; } } });
      const m = o.message(each[kind].command());
      void o.gate.take(o.session(), m);
      await settled();
      assert.equal(dead, true, `${point} was reached`);
      o.open();
      o.gate.ask(o.session(), [m.id]);
      const said = o.last(m.id);
      assert.equal(said.reason ?? said.stage, AFTER_KILL[point], point);
      // A late copy changes nothing, whatever it said.
      await o.gate.take(o.session(), m);
      assert.equal(each[kind].count(), point === 'outcome' ? 1 : 0, point);
    }
  });
}

test('an ID asked about that never arrived is refused when it does', async (t) => {
  const o = await office(t);
  const m = o.message(tell());
  o.gate.ask(o.session(), [m.id, m.id]);
  assert.deepEqual(o.stages(m.id), ['refused']);
  o.open();
  await o.gate.take(o.session(), m);
  assert.deepEqual(o.last(m.id), { stage: 'refused', reason: 'never-arrived' });
  assert.equal(o.inbox().length, 0);
  assert.deepEqual(o.gate.record(), [], 'there is nothing to list');
});

test('asking about a command that is still on its way in says nothing', async (t) => {
  const o = await office(t);
  let release;
  o.open({ at: (point) => (point === 'save' ? new Promise((resolve) => { release = resolve; }) : undefined) });
  const m = o.message(tell());
  const taking = o.gate.take(o.session(), m);
  await settled();
  o.gate.ask(o.session(), [m.id]);
  assert.deepEqual(o.stages(m.id), []);
  release();
  await taking;
  assert.deepEqual(o.stages(m.id), ['acknowledged', 'applied']);
});

test('one phone cannot fill the disk: past a day\'s worth, nothing runs and nothing more is kept', async (t) => {
  const o = await office(t);
  for (let i = 0; i < 20; i++) o.gate.ask(o.session(), Array.from({ length: 100 }, (_, n) => `made-up-${i}-${n}`));
  const size = fs.statSync(o.file).size;
  const said = o.sent.length;
  o.gate.ask(o.session(), ['one-more-id']);
  assert.equal(o.sent.length, said);
  assert.equal((await o.take(tell())).reason, 'not-available');
  assert.equal(fs.statSync(o.file).size, size);
  assert.equal((await o.take(tell(), {}, OTHER)).stage, 'applied');
});

test('a damaged record is set aside, its good rows kept, and the app goes on', async (t) => {
  const o = await office(t);
  const m = o.message(tell());
  await o.gate.take(o.session(), m);
  fs.appendFileSync(o.file, '{"half');
  o.open();
  assert.equal(o.gate.record().length, 1);
  assert.equal(fs.readdirSync(path.dirname(o.file)).filter((name) => name.includes('.unreadable-')).length, 1);
});

// ── What the step's review found ─────────────────────────────────────────────

/** `fs.writeSync` that writes what `cut` lets through: a number of bytes, or nothing to do with it. */
function shortWrites(t, cut) {
  const real = fs.writeSync;
  t.after(() => { fs.writeSync = real; });
  fs.writeSync = (fd, data, offset = 0, length) => {
    const bytes = Buffer.isBuffer(data) ? data.subarray(offset, offset + (length ?? data.length - offset)) : Buffer.from(data);
    const some = cut(bytes);
    return some === undefined ? real(fd, bytes) : real(fd, bytes.subarray(0, some));
  };
  return () => { fs.writeSync = real; };
}

test('a write that takes only part of a line is carried on until all of it is down', async (t) => {
  const o = await office(t);
  const restore = shortWrites(t, (bytes) => (bytes.length > 20 ? 20 : undefined));
  const m = o.message(tell());
  await o.gate.take(o.session(), m);
  restore();
  assert.equal(o.last(m.id).stage, 'applied');
  o.open();
  await o.gate.take(o.session(), m);
  assert.equal(o.last(m.id).stage, 'applied');
  assert.equal(o.inbox().length, 1);
});

test('a write that stops halfway is a save that failed, and nothing runs', async (t) => {
  const o = await office(t);
  let calls = 0;
  const restore = shortWrites(t, () => (calls++ === 0 ? 20 : 0));
  const m = o.message(tell());
  await o.gate.take(o.session(), m);
  restore();
  assert.deepEqual([o.last(m.id).stage, o.last(m.id).reason], ['refused', 'failed']);
  assert.equal(o.inbox().length, 0);
  // The half line does not spoil the next one.
  assert.equal((await o.take(tell())).stage, 'applied');
  o.open();
  assert.deepEqual(o.gate.record().map((r) => r.stage), ['applied']);
});

const stopPig = (o) => agentCommand(o, 'stop');

test('a waiting stop does not reach the next session: it is changed, and the halt is gone', async (t) => {
  const o = await office(t);
  const m = o.message(stopPig(o));
  await o.gate.take(o.session(), m);
  o.terminals.set('pig', START + 5000);
  assert.equal(o.control.shouldHalt('pig'), false);
  assert.equal(o.control.snapshot('pig').halted, false);
  o.hook('pig', 'PostToolUse');
  assert.deepEqual([o.last(m.id).stage, o.last(m.id).reason], ['refused', 'changed']);
});

test('the desktop\'s own stop stays for the next session, and the phone\'s is still changed', async (t) => {
  const o = await office(t);
  o.control.halt('pig');
  const m = o.message(stopPig(o));
  await o.gate.take(o.session(), m);
  o.terminals.set('pig', START + 5000);
  assert.equal(o.control.shouldHalt('pig'), true);
  o.hook('pig', 'PostToolUse');
  assert.deepEqual([o.last(m.id).stage, o.last(m.id).reason], ['refused', 'changed']);
});

test('a session that ends and runs no hook is noticed by the clock', async (t) => {
  const o = await office(t);
  const m = o.message(stopPig(o));
  await o.gate.take(o.session(), m);
  o.gate.tick();
  assert.equal(o.last(m.id).stage, 'acknowledged');
  o.terminals.delete('pig');
  o.gate.tick();
  assert.deepEqual([o.last(m.id).stage, o.last(m.id).reason], ['refused', 'changed']);
  assert.equal(o.control.snapshot('pig').halted, false);
});

const steerPig = (o, text) => agentCommand(o, 'steer', 'pig', { text });

test('a note pushed out of a full queue is refused, and another with its words does not settle it', async (t) => {
  const o = await office(t);
  const m = o.message(steerPig(o, 'same'));
  await o.gate.take(o.session(), m);
  for (let i = 0; i < 20; i++) o.control.steer('pig', `note ${i}`);
  assert.deepEqual([o.last(m.id).stage, o.last(m.id).reason], ['refused', 'not-available']);
  o.control.clearSteers('pig');
  o.control.steer('pig', 'same');
  o.hook('pig', 'PostToolUse');
  assert.equal(o.last(m.id).stage, 'refused');
});

test('two notes with the same words, the second sent while the first is being written: one each', async (t) => {
  const o = await office(t);
  const first = o.message(steerPig(o, 'same'));
  await o.gate.take(o.session(), first);
  // The reply is on its way out, and not yet written.
  let written;
  const conn = new EventEmitter();
  conn.destroyed = false;
  conn.end = (data, cb) => { written = cb; };
  o.server.serve(conn);
  conn.emit('data', Buffer.from(`${JSON.stringify({ agent_id: 'pig', hook_event_name: 'PostToolUse' })}\n`));
  const second = o.message(steerPig(o, 'same'));
  await o.gate.take(o.session(), second);
  written();
  assert.equal(o.last(first.id).stage, 'applied');
  assert.equal(o.last(second.id).stage, 'acknowledged');
  o.hook('pig', 'PostToolUse');
  assert.equal(o.last(second.id).stage, 'applied');
});

test('a closed gate writes nothing more', async (t) => {
  const o = await office(t);
  let done;
  o.goOn = () => new Promise((resolve) => { done = resolve; });
  const going = o.gate.take(o.session(), o.message(cutOff(o)));
  await settled();
  o.gate.close();
  fs.rmSync(o.file);
  done({ ok: true, problems: [] });
  await going;
  o.gate.ask(o.session(), ['never-seen-1']);
  await o.gate.take(o.session(), o.message(tell()));
  assert.equal(fs.existsSync(o.file), false);
  assert.equal(o.inbox().length, 0);
});

test('a row whose shown fields are not what they should be is left out', async (t) => {
  const o = await office(t);
  const good = { device: 'd', id: 'good-row-1', at: o.time, name: 'P', a: 'tell-bear', stage: 'applied' };
  const bad = [
    { name: {} }, { name: undefined }, { on: {} }, { stage: 'done' }, { a: 'reboot' }, { reason: {} }, { by: 'somebody' }, { byAt: 5 }, { at: 'now' }, { mail: {} }, { asked: 1 }
  ].map((wrong, i) => ({ ...good, id: `bad-row-${i}`, ...wrong }));
  fs.writeFileSync(o.file, [good, ...bad].map((r) => `${JSON.stringify(r)}\n`).join(''));
  o.open();
  assert.deepEqual(o.gate.record().map((r) => r.name), ['P']);
});

test('an answer that does not say which options it saw is refused', async (t) => {
  const o = await office(t);
  const { ref: { labels: _, ...ref }, ...command } = o.question();
  assert.deepEqual(await o.take({ ...command, ref }), { stage: 'refused', reason: 'invalid' });
  assert.equal(o.card().humanQA[0].a, undefined);
});

// ── Over a real connection, in the app's own parts (A11, A12) ────────────────

const WebSocket = require('ws');
const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { createPhone } = loadTs('src/main/phone/index.ts');
const { createKeyCipher } = loadTs('src/core/secrets.ts');
const { signedText, PHONE_PROTOCOL, MIN_PHONE_PROTOCOL } = loadTs('src/shared/phone/protocol.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const relayProto = loadTs('src/shared/phone/relayProtocol.ts');

async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = check();
    if (got) return got;
    assert.ok(Date.now() < end, `never happened: ${what}`);
    await wait(10);
  }
}

/** The app's phone parts around the office, wired to the stand-in relay, with one paired phone over Noise KK. */
async function app(t, can = ['command']) {
  const o = await office(t);
  o.gate.close();
  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const PWA_ORIGIN = 'https://phone-staging.officespecies.com';
  const relay = await startStandinRelay({ allowedPwaOrigin: PWA_ORIGIN, inviteCodes: ['BETA-CMD'] });
  t.after(() => relay.close());

  const dir = path.join(o.home, 'userData', 'phone');
  const key = createKeyCipher(randomBytes(32));
  const handlers = new Map();
  const window = { id: 1, send() {}, isDestroyed: () => false, once() {}, removeListener() {} };
  const stop = Object.fromEntries(['resume', 'background', 'computer', 'approvals', 'stop'].map((f) => [f, { state: 'available' }]));
  o.away = true;
  o.changes = 0;
  o.desk = createApprovalDesk({
    now: Date.now, away: () => o.away, on: () => o.phone.approvals.on(), paired: () => o.phone.approvals.paired(),
    reach: () => o.phone.approvals.reach(), available: (engine) => o.phone.approvals.available(engine), always: () => o.phone.approvals.always(),
    attention: { setHeld() {}, setDesk: (agent, why) => { o.why = why; }, answered() {} }
  });
  t.after(() => o.desk.close());
  o.request = (more = {}) => {
    const replies = [];
    const held = o.desk.request({
      agent: 'pig', engine: 'claude', session: 's1', cwd: '/w', tool: 'Bash', input: { command: 'ls' }, ...more,
      reply: async (body) => { replies.push(body); return true; }, onClosed() {}
    });
    return { held, replies };
  };
  o.phone = createPhone({
    accessChanged: () => o.desk.tick(Date.now()),
    tellsAway: () => o.tells !== false,
    dir, lang: () => 'en', text: (k) => k, floor: false,
    relayOrigin: relay.relayOrigin,
    pwaOrigin: PWA_ORIGIN,
    pingIntervalMs: 0,
    cipher: () => ({ available: () => true, encrypt: (x) => key.encrypt(x), decrypt: (b) => key.decrypt(b) }),
    send: async () => {},
    log: (line) => o.lines.push(line),
    ipc: { handle: (channel, cb) => handlers.set(channel, cb) },
    allowed: () => true,
    windows: () => [window],
    view: {
      office: () => ({ name: 'Office', lang: 'en' }),
      jobs: () => o.book.data.jobs,
      cards: () => o.hive.tasks().tasks,
      registry: () => o.hive.registry(),
      terminal: o.deps.office.terminal,
      attention: { now: () => ({ agents: { god: 'idle', pig: 'working', frog: 'idle' }, needs: [], people: 0 }), onChange: () => () => {} },
      controls: o.control,
      approvals: o.desk,
      probeFeatures: async () => ['claude', 'codex'].map((engine) => ({ engine, features: stop }))
    },
    act: {
      enabled: o.deps.office.enabled,
      tellBear: (text) => {
        const sent = o.deps.office.tellBear(text);
        o.book.request(sent.body, sent.id);
        return sent;
      },
      answer: answerAsPerson,
      control: o.control,
      onLanded: o.deps.office.onLanded,
      goOn: o.deps.office.goOn,
      approvals: o.desk
    }
  });
  t.after(() => o.phone.stop('quit'));
  await o.phone.start();
  o.call = (channel, arg) => handlers.get(channel)({ sender: window }, arg);
  const { error } = await o.call('phone:enable', { inviteCode: 'BETA-CMD' });
  assert.equal(error, undefined);
  await until('relay connected', async () => (await o.call('phone:state')).relayStatus === 'connected');

  await noise.readyNoise();
  const phoneKeys = noise.generateStaticKeyPair();
  const store = o.phone.store();
  await o.call('phone:newCode');
  const got = store.beginCandidate({
    publicKey: relayProto.encodeBase64Url(phoneKeys.publicKey),
    kind: 'ios',
    verificationCode: '123456'
  });
  const paired = store.confirm(got.request, 'My phone');
  o.device = paired.id;
  o.channelId = paired.channelId;
  assert.equal(store.permit(o.device, can), true);

  o.connect = async () => {
    const cfg = store.keys().relay;
    const ticketRes = await fetch(`${cfg.relayOrigin}/v1/tickets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.desktopToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeId: cfg.routeId, role: 'phone', channelId: o.channelId })
    });
    const { ticket } = await ticketRes.json();
    const wsUrl = `${cfg.relayOrigin.replace(/^http/, 'ws')}/v1/ws/phone?route=${encodeURIComponent(cfg.routeId)}`;
    const socket = new WebSocket(wsUrl, [relayProto.RELAY_SUBPROTOCOL, `ticket.${ticket}`], { headers: { Origin: PWA_ORIGIN } });
    socket.binaryType = 'arraybuffer';
    t.after(() => socket.terminate());

    const hs = noise.createSessionHandshake({
      role: 'phone',
      protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
      routeId: cfg.routeId,
      channelId: o.channelId,
      localStatic: phoneKeys,
      remoteStaticPublicKey: relayProto.decodeBase64UrlExact(cfg.desktopPublicKey, 32)
    });
    let session = null;
    const heard = [];
    const textEncoder = new TextEncoder();
    const textDecoder = new TextDecoder('utf-8', { fatal: true });

    socket.on('open', () => {
      const msg1 = hs.writeMessage(textEncoder.encode(JSON.stringify({
        protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
        minProtocolVersion: relayProto.RELAY_MIN_PROTOCOL_VERSION,
        innerProtocol: PHONE_PROTOCOL,
        minInnerProtocol: MIN_PHONE_PROTOCOL
      })));
      socket.send(msg1, { binary: true });
    });
    socket.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const bytes = new Uint8Array(data);
      if (!session) {
        hs.readMessage(bytes);
        session = hs.split();
        return;
      }
      heard.push(JSON.parse(textDecoder.decode(session.decrypt(bytes))));
    });
    socket.on('error', () => {});

    const sendEncrypted = (obj) => {
      socket.send(session.encrypt(textEncoder.encode(JSON.stringify(obj))), { binary: true });
    };
    const hello = await until('hello', () => heard.find((m) => m.t === 'hello'));
    const text = signedText({ office: hello.office, run: hello.run, nonce: hello.nonce, device: o.device, origin: PWA_ORIGIN });
    const sig = relayProto.encodeBase64Url(noise.computeHandshakeProof(session.handshakeHash, text));
    sendEncrypted({ t: 'auth', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, device: o.device, sig });
    const welcome = await until('welcome', () => heard.find((m) => m.t === 'welcome'));
    let made = 0;
    return {
      socket, heard, welcome,
      send(command) {
        const id = `real-command-${++made}-${randomBytes(4).toString('hex')}`;
        sendEncrypted({ t: 'command', id, expires: Date.now() + 25_000, do: command });
        return id;
      },
      outcome: (id, stage) => until(`${stage} for ${id}`, () => heard.find((m) => m.t === 'outcome' && m.id === id && m.stage === stage)),
      ask: (ids) => sendEncrypted({ t: 'ask', ids })
    };
  };
  return o;
}

test('A11: a read-only phone sends every command over a real connection, and nothing changes', async (t) => {
  const o = await app(t, []);
  const phone = await o.connect();
  const question = o.question();
  const cut = cutOff(o);
  const before = JSON.stringify([o.inbox(), o.hive.tasks().tasks, o.book.data.jobs]);
  const ids = [
    tell(), question, agentCommand(o, 'steer', 'pig', { text: 'left' }), agentCommand(o, 'pause'), agentCommand(o, 'resume'),
    agentCommand(o, 'stop'), cut, { a: 'approve', approval: 'approval-1', digest: 'abc', decision: 'allow' }
  ].map((command) => phone.send(command));
  for (const id of ids) assert.equal((await phone.outcome(id, 'refused')).reason, 'not-permitted');
  assert.equal(JSON.stringify([o.inbox(), o.hive.tasks().tasks, o.book.data.jobs]), before);
  assert.deepEqual(o.control.snapshot('pig'), new ControlRegistry().snapshot('pig'));
  assert.deepEqual(o.goes, []);
});

test('A12: a command from a phone does what the button does, is listed, and links its job', async (t) => {
  const o = await app(t);
  const phone = await o.connect();
  await until('the engines are asked', () => true);
  const told = phone.send(tell());
  await phone.outcome(told, 'applied');
  assert.equal(o.inbox()[0].body, `Do it ${WORD}`);
  await until('the job carries the command', () => phone.heard.find((m) => m.t === 'update' && m.change.job?.sent === told));

  const paused = phone.send(agentCommand(o, 'pause'));
  await phone.outcome(paused, 'applied');
  assert.equal(o.control.snapshot('pig').paused, true);

  const stopped = phone.send(agentCommand(o, 'stop'));
  await phone.outcome(stopped, 'acknowledged');
  o.hook('pig', 'PostToolUse');
  await phone.outcome(stopped, 'applied');

  const rows = await o.call('phone:record');
  assert.deepEqual(rows.map((r) => [r.name, r.a, r.on, r.stage]), [
    ['My phone', 'stop', 'Pig', 'applied'], ['My phone', 'pause', 'Pig', 'applied'], ['My phone', 'tell-bear', 'Michael', 'applied']
  ]);
  assert.doesNotMatch(fs.readFileSync(path.join(o.home, 'userData', 'phone', 'commands.jsonl'), 'utf8') + o.lines.join(), new RegExp(WORD));
});

test('after a dropped connection the phone asks, over its new one, how a stop went', async (t) => {
  const o = await app(t);
  const phone = await o.connect();
  const stopped = phone.send(agentCommand(o, 'stop'));
  await phone.outcome(stopped, 'acknowledged');
  phone.socket.terminate();
  o.hook('pig', 'PostToolUse');
  const again = await o.connect();
  again.ask([stopped, 'never-sent-1']);
  await again.outcome(stopped, 'applied');
  assert.equal((await again.outcome('never-sent-1', 'refused')).reason, 'never-arrived');
});

test('removing a phone stops its waiting command, and removing everything removes the record', async (t) => {
  const o = await app(t);
  const phone = await o.connect();
  const stopped = phone.send(agentCommand(o, 'stop'));
  await phone.outcome(stopped, 'acknowledged');
  await o.call('phone:remove', { id: o.device });
  o.hook('pig', 'PostToolUse');
  assert.equal((await o.call('phone:record'))[0].stage, 'unknown');
  await o.call('phone:reset');
  assert.deepEqual(await o.call('phone:record'), []);
  assert.equal(fs.existsSync(path.join(o.home, 'userData', 'phone', 'commands.jsonl')), false);
});

test('A14: a phone that may approve is connected, so a request is held, shown to it, and answered once', async (t) => {
  const o = await app(t, ['command', 'approve']);
  assert.equal(o.request({ helper: 'h1' }).held, undefined, 'no phone is there, and none can be reached');
  assert.equal(o.why, 'not-held');
  const phone = await o.connect();
  await until('the engines are asked', () => o.phone.approvals.available('claude'));
  assert.equal(o.phone.approvals.available('gemini'), false);
  const { held, replies } = o.request();
  assert.ok(held);
  const shown = await until('the request', () => phone.heard.find((m) => m.change?.approvals?.length)?.change.approvals[0]);
  assert.deepEqual([shown.id, shown.action.digest, shown.action.input], [held.id, held.digest, { command: 'ls' }]);
  const id = phone.send({ a: 'approve', approval: shown.id, digest: shown.action.digest, decision: 'allow' });
  await until('handed over', () => phone.heard.find((m) => m.id === id && m.detail?.handed));
  assert.equal(replies[0].hookSpecificOutput.decision.behavior, 'allow');
  o.desk.noteHook('pig', 'PostToolUse', { session: 's1', tool: 'Bash', input: { command: 'ls' } });
  await phone.outcome(id, 'applied');
  const late = phone.send({ a: 'approve', approval: shown.id, digest: shown.action.digest, decision: 'allow' });
  assert.equal((await phone.outcome(late, 'refused')).reason, 'gone');
  assert.equal(replies.length, 1);
});

test('a phone without the permission sees that somebody asks, not what, and nothing is held for it', async (t) => {
  const o = await app(t, ['command']);
  await o.connect();
  await until('the engines are asked', () => o.phone.approvals.available('claude'));
  assert.equal(o.phone.approvals.paired(), false);
  assert.equal(o.request().held, undefined);
});

test('turning phone access off, taking the permission away or quitting lets go of everything at once', async (t) => {
  for (const [end, on] of [
    [(o) => o.call('phone:disable'), false], [(o) => o.call('phone:permit', { id: o.device, can: ['command'] }), true],
    [(o) => o.call('phone:remove', { id: o.device }), true], [(o) => o.call('phone:reset'), false], [(o) => o.phone.stop('quit'), false]
  ]) {
    const o = await app(t, ['command', 'approve']);
    await o.connect();
    await until('the engines are asked', () => o.phone.approvals.available('claude'));
    const { held, replies } = o.request();
    assert.ok(held);
    await end(o);
    assert.deepEqual(replies, [null]);
    assert.equal(o.phone.approvals.on(), on);
    assert.equal(o.request().held, undefined);
  }
});

test('Settings hears that this computer can’t tell when nobody is there', async (t) => {
  const o = await app(t);
  assert.equal((await o.call('phone:state')).approvalsAtDesk, undefined);
  o.tells = false;
  assert.equal((await o.call('phone:state')).approvalsAtDesk, true);
});

test('Settings chooses whether phones also answer Codex and helpers at the desk, and what is held is looked at again', async (t) => {
  const o = await app(t, ['command', 'approve']);
  const saved = () => JSON.parse(fs.readFileSync(path.join(o.home, 'userData', 'phone', 'office.json'), 'utf8')).always;
  assert.equal((await o.call('phone:state')).always, false);
  assert.equal(o.phone.approvals.always(), false);
  assert.equal((await o.call('phone:always', { on: true })).state.always, true);
  assert.deepEqual([o.phone.approvals.always(), saved()], [true, true]);
  await o.connect();
  await until('the engines are asked', () => o.phone.approvals.available('codex'));
  o.away = false;
  const { held, replies } = o.request({ engine: 'codex' });
  assert.ok(held?.id);
  for (const bad of [undefined, {}, { on: 'yes' }, { on: 1 }]) assert.equal((await o.call('phone:always', bad)).error, 'failed');
  assert.equal(o.phone.approvals.always(), true);
  assert.equal((await o.call('phone:always', { on: false })).state.always, false);
  assert.deepEqual([o.phone.approvals.always(), saved(), replies], [false, undefined, [null]]);
});

test('turning that off holds even if it can’t be saved, and is saved as soon as it can', async (t) => {
  const o = await app(t, ['command', 'approve']);
  const file = path.join(o.home, 'userData', 'phone', 'office.json');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).always;
  await o.call('phone:always', { on: true });
  const real = fs.renameSync;
  t.after(() => { fs.renameSync = real; });
  fs.renameSync = (from, to) => { if (to === file) throw new Error('full'); return real(from, to); };
  const got = await o.call('phone:always', { on: false });
  assert.deepEqual([got.error, got.state.always, o.phone.approvals.always(), saved()], ['not-saved', false, false, true]);
  assert.deepEqual([(await o.call('phone:always', { on: true })).error, o.phone.approvals.always()], ['not-saved', false]);
  await o.phone.tick();
  assert.equal(saved(), true);
  fs.renameSync = real;
  await o.phone.tick();
  assert.equal(saved(), undefined);
});

test('a reply goes to the office for the job as the phone saw it waiting', async (t) => {
  const replies = [];
  const o = await office(t);
  o.deps.office.reply = (job, text) => { replies.push([job.id, text]); delete job.asks; };
  o.open();
  const job = o.book.request('Make the release');
  o.book.ask(job, 'god', 'Cancel, or again?');
  const command = { a: 'reply', job: job.id, since: job.asks.at, text: `Again ${WORD}` };
  assert.equal((await o.take({ ...command, since: 'another' })).reason, 'changed', 'it asked again since');
  assert.equal((await o.take({ ...command, job: 'job-99' })).reason, 'gone');
  assert.deepEqual(await o.take(command), { stage: 'applied' });
  assert.deepEqual(replies, [[job.id, command.text]]);
  assert.equal((await o.take(command)).reason, 'answered', 'it does not wait any more');
  assert.equal(replies.length, 1);
  assert.equal(o.gate.record()[0].a, 'reply');
  assert.doesNotMatch(fs.readFileSync(o.file, 'utf8'), new RegExp(WORD));
});

// ── relay-09: CommandRow.payloadHash, grant/office rechecks & recovery ───────

test('X8: duplicate (device, id) with altered content is refused as invalid and never dispatched, even across restart', async (t) => {
  const o = await office(t);
  const first = o.message(tell(`First ${WORD}`));
  await o.gate.take(o.session(), first);
  assert.equal(o.last(first.id).stage, 'applied');
  assert.equal(o.inbox().length, 1);

  const lines = fs.readFileSync(o.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const savedRow = lines.at(-1);
  assert.match(savedRow.payloadHash, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(fs.readFileSync(o.file, 'utf8'), new RegExp(WORD));

  // Altered text with same (device, id)
  await o.gate.take(o.session(), { ...first, do: tell(`Altered ${WORD}`) });
  assert.deepEqual(o.last(first.id), { stage: 'refused', reason: 'invalid' });
  assert.equal(o.inbox().length, 1);

  // Altered command kind with same (device, id)
  await o.gate.take(o.session(), { ...first, do: { a: 'pause', agent: 'pig', start: o.start('pig') } });
  assert.deepEqual(o.last(first.id), { stage: 'refused', reason: 'invalid' });
  assert.equal(o.control.snapshot('pig').paused, false);

  // Across desktop restart: altered duplicate still refused, identical duplicate returns stored receipt
  o.open();
  await o.gate.take(o.session(), { ...first, do: tell(`After restart ${WORD}`) });
  assert.deepEqual(o.last(first.id), { stage: 'refused', reason: 'invalid' });
  await o.gate.take(o.session(), { ...first, expires: o.time + 25_000 });
  assert.deepEqual(o.last(first.id), { stage: 'applied' });
  assert.equal(o.inbox().length, 1);
});

test('X8: payloadHash covers answer choices, steer target, and approval decisions even after target settles', async (t) => {
  const o = await approving(t);
  const a = o.ask();
  const cmd = o.message(a.command('allow'));
  await o.gate.take(o.session(), cmd);
  o.ran();
  assert.equal(o.last(cmd.id).stage, 'applied');

  // Target is now settled/gone, yet identical retry returns stored receipt while altered decision is refused as invalid
  await o.gate.take(o.session(), cmd);
  assert.equal(o.last(cmd.id).stage, 'applied');
  await o.gate.take(o.session(), { ...cmd, do: a.command('deny') });
  assert.deepEqual(o.last(cmd.id), { stage: 'refused', reason: 'invalid' });

  // Answer with different chosen option on same ID is refused as invalid
  const q = o.question();
  const ans = o.message(q);
  await o.gate.take(o.session(), ans);
  assert.equal(o.last(ans.id).stage, 'applied');
  await o.gate.take(o.session(), { ...ans, do: { ...q, chosen: [0] } });
  assert.deepEqual(o.last(ans.id), { stage: 'refused', reason: 'invalid' });
});

test('X8: concurrent in-flight duplicate with altered payload is refused immediately', async (t) => {
  const o = await office(t);
  let release;
  o.open({ at: (point) => (point === 'target' ? new Promise((r) => { release = r; }) : undefined) });
  const m = o.message(tell(`First ${WORD}`));
  const p1 = o.gate.take(o.session(), m);
  await settled();
  const p2 = o.gate.take(o.session(), { ...m, do: tell(`Tampered ${WORD}`) });
  release();
  await Promise.all([p1, p2]);
  assert.equal(o.inbox().length, 1);
  assert.equal(o.inbox()[0].body, `First ${WORD}`);
  assert.equal(o.sent.some(([, msg]) => msg.id === m.id && msg.stage === 'refused' && msg.reason === 'invalid'), true);
});

test('C-SAFETY: session without completed auth and initial snapshot is read-only and refused', async (t) => {
  const o = await office(t);
  const unreadySession = { ...o.session(), ready: () => false, can: () => [] };
  const m = o.message(tell());
  await o.gate.take(unreadySession, m);
  assert.deepEqual(o.last(m.id), { stage: 'refused', reason: 'not-permitted' });
  assert.equal(o.inbox().length, 0);
});

test('C-SAFETY: active office ID change between ack and run refuses execution and invalidates waiting commands', async (t) => {
  const o = await office(t);
  let activeOffice = 'office-A';
  o.deps.officeId = () => activeOffice;

  // 1. Mid-flight office switch between ack and run
  o.open({ at: (point) => { if (point === 'run') activeOffice = 'office-B'; } });
  const m1 = o.message(tell());
  await o.gate.take(o.session(), m1);
  assert.deepEqual(o.stages(m1.id), ['acknowledged', 'refused']);
  assert.equal(o.last(m1.id).reason, 'changed');
  assert.equal(o.inbox().length, 0);

  // 2. Waiting stop command invalidated immediately when office changes
  activeOffice = 'office-B';
  o.open();
  const stopMsg = o.message(agentCommand(o, 'stop'));
  await o.gate.take(o.session(), stopMsg);
  assert.equal(o.last(stopMsg.id).stage, 'acknowledged');
  assert.equal(o.control.snapshot('pig').halted, true);

  activeOffice = 'office-C';
  o.gate.tick();
  assert.deepEqual(o.last(stopMsg.id), { stage: 'refused', reason: 'changed' });
  assert.equal(o.control.snapshot('pig').halted, false);
  // Late hook does not re-apply
  o.hook('pig', 'PostToolUse');
  assert.equal(o.last(stopMsg.id).stage, 'refused');
});

test('R8: grant downgrade immediately invalidates waiting instructions in app wiring and releases halt', async (t) => {
  const o = await app(t, ['command']);
  const phone = await o.connect();
  const stopped = phone.send(agentCommand(o, 'stop'));
  await phone.outcome(stopped, 'acknowledged');
  assert.equal(o.control.snapshot('pig').halted, true);

  // Downgrade phone from ['command'] to read-only []
  await o.call('phone:permit', { id: o.device, can: [] });
  await phone.outcome(stopped, 'refused');
  const refused = phone.heard.find((m) => m.t === 'outcome' && m.id === stopped && m.stage === 'refused');
  assert.equal(refused.reason, 'not-permitted');
  assert.equal(o.control.snapshot('pig').halted, false);
  assert.equal((await o.call('phone:record'))[0].stage, 'refused');
  assert.equal((await o.call('phone:record'))[0].reason, 'not-permitted');
});

test('Stage 4 Exit: disconnect after dispatch reconciles via ask with zero duplicate jobs, and desktop restart transitions acknowledged to unknown', async (t) => {
  const { PhoneConnection, captureAndStripInvitation } = loadTs('src/phone/connection.ts');
  const { PhoneCommands } = loadTs('src/phone/commands.ts');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-stage4-'));
  const hive = new HiveManager(() => home);
  t.after(() => removeHive(home, hive));
  await hive.ensureAgent({ id: 'god', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  bindHumanAnswers({ hive });

  const { startStandinRelay } = await import('../relay/local/standin.mjs');
  const PWA_ORIGIN = 'https://phone-staging.officespecies.com';
  const relay = await startStandinRelay({ allowedPwaOrigin: PWA_ORIGIN, inviteCodes: ['BETA-S4'] });
  t.after(() => relay.close());

  const dir = path.join(home, 'userData', 'phone');
  const key = createKeyCipher(randomBytes(32));
  const book = new JobBook(undefined, Date.now);
  const control = new ControlRegistry();
  const server = new HookServer(hive, () => ({ send() {} }), () => ({ notifications: false }), control);
  const handlers = new Map();
  const window = { id: 1, send() {}, isDestroyed: () => false, once() {}, removeListener() {} };
  const stopFeatures = Object.fromEntries(['resume', 'background', 'computer', 'approvals', 'stop'].map((f) => [f, { state: 'available' }]));

  let holdGate = null;
  let phoneInstance = null;
  const startDesktop = async () => {
    await phoneInstance?.stop('quit');
    handlers.clear();
    phoneInstance = createPhone({
      dir, lang: () => 'en', text: (k) => k, floor: false,
      relayOrigin: relay.relayOrigin, pwaOrigin: PWA_ORIGIN, pingIntervalMs: 0,
      cipher: () => ({ available: () => true, encrypt: (x) => key.encrypt(x), decrypt: (b) => key.decrypt(b) }),
      send: async () => {}, log: () => {},
      ipc: { handle: (ch, cb) => handlers.set(ch, cb) },
      allowed: () => true, windows: () => [window],
      at: (point) => holdGate?.(point),
      view: {
        office: () => ({ name: 'Stage4 Office', lang: 'en' }),
        jobs: () => book.data.jobs, cards: () => hive.tasks().tasks, registry: () => hive.registry(),
        terminal: () => undefined,
        attention: { now: () => ({ agents: { god: 'idle' }, needs: [], people: 0 }), onChange: () => () => {} },
        controls: control, probeFeatures: async () => ['claude', 'codex'].map((engine) => ({ engine, features: stopFeatures }))
      },
      act: {
        enabled: () => hive.enabled(),
        tellBear: (text) => {
          const sent = hive.send({ to: 'god', act: 'request', subject: 'Task from the human', body: text }, 'human');
          book.request(sent.body, sent.id);
          return sent;
        },
        answer: answerAsPerson, control, onLanded: (cb) => server.onLanded(cb),
        goOn: async () => ({ ok: true, problems: [] })
      }
    });
    await phoneInstance.start();
    return {
      call: (ch, arg) => handlers.get(ch)({ sender: window }, arg)
    };
  };
  t.after(() => phoneInstance?.stop('quit'));

  const untilAsync = async (what, fn, ms = 15_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const got = await fn();
      if (got) return got;
      assert.ok(Date.now() < end, `never happened: ${what}`);
      await wait(10);
    }
  };

  let desktop = await startDesktop();
  assert.equal((await desktop.call('phone:enable', { inviteCode: 'BETA-S4' })).error, undefined);
  await untilAsync('desktop connected', async () => (await desktop.call('phone:state')).relayStatus === 'connected');

  // Pair real PhoneConnection + PhoneCommands
  let pairing = null; let savedView = null; let savedOpen = null; let prefs = {};
  const storage = {
    async load() { return pairing ? { pairing: structuredClone(pairing), ...(savedView ? { view: structuredClone(savedView) } : {}), ...(savedOpen ? { open: structuredClone(savedOpen) } : {}) } : null; },
    async save(next) { pairing = structuredClone(next); savedView = null; savedOpen = null; },
    async keep(id, v) { if (pairing?.deviceId === id) savedView = structuredClone(v); },
    async keepOpen(id, o) { if (pairing?.deviceId === id) savedOpen = structuredClone(o); },
    async forget() { pairing = null; savedView = null; savedOpen = null; return true; },
    async loadPrefs() { return structuredClone(prefs); },
    async savePrefs(p) { prefs = { ...prefs, ...p }; }
  };

  const sockets = [];
  let dropOnNextSend = false;
  const conn = new PhoneConnection({
    socket: (url, protocols) => {
      const ws = new WebSocket(url, protocols, { headers: { Origin: PWA_ORIGIN } });
      const link = {
        binaryType: 'arraybuffer',
        get protocol() { return ws.protocol; },
        send(data) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(data, { binary: typeof data !== 'string' });
            if (dropOnNextSend && typeof data !== 'string') {
              dropOnNextSend = false;
              ws.terminate();
            }
          }
        },
        close(code, reason) { try { ws.close(code, reason); } catch {} },
        onopen: null, onmessage: null, onclose: null, onerror: null
      };
      ws.on('open', () => link.onopen?.());
      ws.on('message', (data, isBinary) => link.onmessage?.({ data: isBinary ? new Uint8Array(data) : data.toString('utf8') }));
      ws.on('close', (code, reason) => link.onclose?.({ code, reason: reason?.toString('utf8') }));
      ws.on('error', () => {});
      sockets.push(ws);
      return link;
    },
    fetch: (url, init = {}) => {
      const headers = new Headers(init.headers ?? {});
      headers.set('Origin', PWA_ORIGIN);
      return fetch(url, { ...init, headers });
    },
    clock: { now: Date.now, setTimeout: (cb, ms) => { const h = setTimeout(cb, ms); h.unref(); return h; }, clearTimeout },
    storage, origin: PWA_ORIGIN, relayOrigin: relay.relayOrigin, kind: 'ios',
    reload: { once: () => false, done() {} }, allowInsecureLocalhost: true, isOnline: () => true
  });
  t.after(() => { conn.stop(); for (const ws of sockets) ws.terminate(); });

  let cmdSeq = 0;
  const phoneCommands = new PhoneCommands({
    connection: conn, now: Date.now, newId: () => `stage4-cmd-${++cmdSeq}-${randomBytes(4).toString('hex')}`
  });

  const qr = await desktop.call('phone:newCode');
  const cap = captureAndStripInvitation(qr.state.pairing.url, () => {}, { allowInsecureLocalhost: true });
  await conn.start({ invitation: cap.invitation });
  conn.confirmConnect();
  const waiting = await untilAsync('waiting candidate', async () => (await desktop.call('phone:state')).waiting);
  await desktop.call('phone:confirm', { request: waiting.request, name: 'Stage 4 Phone' });
  await until('phone connected', () => conn.view().link === 'connected');
  const devId = (await desktop.call('phone:state')).phones[0].id;
  await desktop.call('phone:permit', { id: devId, can: ['command'] });
  await until('phone granted command', () => conn.view().can.includes('command'));

  // 1. Drop phone/relay connection immediately after command dispatch; reconnect and verify `ask` reconciles cleanly with 0 duplicates
  dropOnNextSend = true;
  assert.equal(phoneCommands.send({ a: 'tell-bear', text: 'Run Stage 4 check' }), true);
  await until('phone dropped to reconnecting', () => conn.view().link !== 'connected');
  assert.equal(phoneCommands.list()[0].checking, true);

  await until('phone reconnected and reconciled', () => phoneCommands.list()[0].stage === 'applied');
  assert.equal(phoneCommands.list()[0].checking, undefined);
  assert.equal(hive.inbox('god').length, 1);
  assert.equal(book.data.jobs.length, 1);

  // 2. Desktop restart between dispatch (persisted acknowledged) and reconnect: transitions to `unknown`, requires human review, 0 duplicates
  let releaseAck = null;
  holdGate = (point) => (point === 'run' ? new Promise((r) => { releaseAck = r; }) : undefined);
  assert.equal(phoneCommands.send({ a: 'tell-bear', text: 'Restart recovery check' }), true);
  await until('desktop paused at run after saving acknowledged', () => releaseAck !== null);
  conn.offline();
  assert.equal(phoneCommands.list()[1].checking, true);

  // Simulate desktop crash/restart before `run` executes
  holdGate = null;
  desktop = await startDesktop();
  await untilAsync('desktop reconnected after restart', async () => (await desktop.call('phone:state')).relayStatus === 'connected');
  conn.online();
  await until('phone reconciled to unknown after desktop restart', () => phoneCommands.list()[1].stage === 'unknown');
  assert.equal(phoneCommands.list()[1].checking, undefined);
  assert.equal(phoneCommands.busy({ a: 'tell-bear' }), true, 'requires human review before sending again');
  assert.equal(hive.inbox('god').length, 1, 'no duplicate job ran across restart');
  assert.equal(book.data.jobs.length, 1);
  assert.equal((await desktop.call('phone:record'))[0].stage, 'unknown');
});

test('relay-09 review: initial welcome snapshot includes approval.action when pending before connect, while pre-welcome commands are refused', async (t) => {
  const o = await app(t, ['command', 'approve']);
  await until('engines probed', () => o.phone.approvals.available('claude'));

  // Hold an approval BEFORE the phone connects (on a second channel/device check or directly via desk with reach stubbed, or after first connect->disconnect)
  // First connect once so reach() can see an enrolled/connected history or connect while desk holds a request:
  const p1 = await o.connect();
  const { held } = o.request();
  assert.ok(held, 'approval held while approver phone reachable');
  p1.socket.terminate();
  await until('first socket dropped', () => true);

  // Reconnect while approval is already pending: initial welcome snapshot must keep approval.action & tool
  const p2 = await o.connect();
  const pendingInWelcome = p2.welcome.snapshot.approvals.find((a) => a.id === held.id);
  assert.ok(pendingInWelcome, 'pending approval present in initial welcome snapshot');
  assert.equal(pendingInWelcome.tool, 'Bash');
  assert.deepEqual(pendingInWelcome.action?.input, { command: 'ls' });
  assert.equal(pendingInWelcome.action?.digest, held.digest);

  // Verify createSessions keeps session.ready() false during snapshotFor (pre-welcome) and true after welcome
  const { createSessions } = loadTs('src/main/phone/sessions.ts');
  const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
  const sDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-ready-'));
  t.after(() => fs.rmSync(sDir, { recursive: true, force: true }));
  const key = createKeyCipher(randomBytes(32));
  const store = createDeviceStore({ dir: sDir, cipher: () => ({ available: () => true, encrypt: (x) => key.encrypt(x), decrypt: (b) => key.decrypt(b) }), log: () => {} });
  const { code } = store.newCode();
  const { generateKeyPairSync, sign } = require('node:crypto');
  const kp = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const req = store.tryCode(code, { publicKey: pub, kind: 'ios', nonce: randomBytes(32).toString('base64url') });
  const dev = store.confirm(req.request, 'Approver');
  store.permit(dev.id, ['command', 'approve']);

  let readyDuringSnapshot = null;
  let canDuringSnapshot = null;
  const sessions = createSessions({
    store, office: () => 'office-1', run: 'run-1', origin: () => 'https://phone.example', lang: () => 'en',
    snapshotFor: (sess, can) => {
      readyDuringSnapshot = sess.ready();
      canDuringSnapshot = can ?? sess.can();
      return {
        n: 1,
        snapshot: { office: { name: 'Office', lang: 'en' }, people: 0, needs: [], questions: [], approvals: [], jobs: [], agents: [], controls: [], features: { claude: null, codex: null } }
      };
    },
    log: () => {}
  });
  const out = [];
  const conn = sessions.connect('127.0.0.1', { send: (txt) => out.push(JSON.parse(txt)), end() {}, drop() {}, buffered: () => 0 });
  const hello = out[0];
  const sig = sign('sha256', Buffer.from(signedText({ office: hello.office, run: hello.run, nonce: hello.nonce, device: dev.id, origin: 'https://phone.example' })), { key: kp.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  conn.receive(JSON.stringify({ t: 'auth', v: PHONE_PROTOCOL, minV: MIN_PHONE_PROTOCOL, device: dev.id, sig }));
  assert.equal(readyDuringSnapshot, false, 'session must not be ready before welcome finishes');
  assert.deepEqual(canDuringSnapshot, ['command', 'approve'], 'welcome snapshot receives stored device grants');
  assert.equal(sessions.list()[0].ready(), true, 'session is ready once welcome completes');
});
