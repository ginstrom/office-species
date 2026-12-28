'use strict';
// Who needs you (phone-03). The window's own listeners (useHive, usePtyParser)
// and main's rules (core/attention.ts) are fed the same recorded events, and
// after each one the two have to agree.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const { createAttention } = loadTs('src/core/attention.ts');
const { glance } = loadTs('src/shared/glance.ts');
const { OpenQuestionTracker } = loadTs('src/shared/openQuestion.ts');

const ROOT = path.join(__dirname, '..');

/** A renderer module, run with the store, React and the IPC bridge standing in. */
function renderer(file, stubs) {
  const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const out = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const any = () => new Proxy(function () {}, { get: (_t, k) => (k === '__esModule' ? false : any()), apply: () => any() });
  const require_ = (request) => {
    if (request in stubs) return stubs[request];
    if (request.startsWith('../../../shared/')) return loadTs(`src/shared/${request.slice('../../../shared/'.length)}.ts`);
    if (request.startsWith('@shared/')) return loadTs(`src/shared/${request.slice('@shared/'.length)}.ts`);
    if (request === './queueDelivery') return loadTs('src/renderer/src/hooks/queueDelivery.ts');
    return any();
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out)(mod, mod.exports, require_);
  return mod.exports;
}

const PEOPLE = [
  { id: 'god', provider: 'claude', isGod: true },
  { id: 'pig', provider: 'claude' },
  { id: 'frog', provider: 'codex' },
  { id: 'owl', provider: 'cursor' }
];

/** One office, seen twice: by the window's code and by main's. */
function office() {
  let now = 1_000_000;
  const roster = PEOPLE.map((p) => ({ ...p }));
  let jobs = [];
  let cards = [];
  const quiet = new Map();
  const attention = createAttention({
    now: () => now,
    roster: () => roster,
    jobs: () => jobs,
    cards: () => cards,
    lastOutputAt: (id) => quiet.get(id)
  });
  for (const p of roster) attention.noteTerminal(p.id, true);

  const agents = roster.map((p) => ({ id: p.id, isGod: !!p.isGod, status: 'idle', ptyId: `pty-${p.id}`, command: p.provider, provider: p.provider }));
  const update = (id, patch) => Object.assign(agents.find((a) => a.id === id), patch);
  const store = { getState: () => ({ agents, updateAgent: update, bumpToolCount() {}, settleHumanSend() {}, removeQueuedMessage() {}, messageQueues: {}, sentLog: {} }) };
  const heard = {};
  const registry = { agents: {} };
  let ptys = [];
  global.window = {
    cth: new Proxy({
      listPtys: async () => ptys,
      hiveRegistry: async () => registry,
      attentionScreen: (id, status) => attention.screen(id, status)
    }, { get: (t, k) => t[k] ?? ((cb) => { if (String(k).startsWith('on')) heard[k] = cb; return () => {}; }) })
  };

  const effects = [];
  const react = { useEffect: (f) => effects.push(f), useRef: (current) => ({ current }), useCallback: (f) => f };
  const questions = new OpenQuestionTracker();
  const hive = renderer('src/renderer/src/hooks/useHive.ts', {
    react,
    '@/store/store': { useStore: Object.assign(() => undefined, store) },
    '@/store/openQuestions': { openQuestions: questions }
  });
  hive.useHive({ onboardingComplete: true });
  const run = (mark) => {
    const found = effects.filter((f) => f.toString().includes(mark));
    assert.ok(found.length, `the window's ${mark} effect`);
    const timers = [];
    const real = global.setInterval;
    global.setInterval = (f) => { timers.push(f); return 0; };
    try { for (const f of found) f(); } finally { global.setInterval = real; }
    return timers;
  };
  for (const mark of ['onHiveHookEvent', 'onBreakerState', 'onHiveAgentExited']) run(mark);
  const [quiesce] = run('forgetExitedTerminals');

  const parser = renderer('src/renderer/src/hooks/usePtyParser.ts', {
    react,
    '@/store/store': { useStore: Object.assign((pick) => pick({ updateAgent: update, pushFeed() {} }), store) },
    '@/components/ansiText': { createAnsiStripper: () => (s) => s }
  });

  const parsers = {};
  const kind = (status) => (['waiting', 'blocked', 'looping'].includes(status) ? 'waiting'
    : ['working', 'thinking', 'compacting'].includes(status) ? 'working' : status === 'sleeping' ? 'asleep' : 'idle');

  const o = {
    attention, agents, roster,
    set jobs(v) { jobs = v; },
    set cards(v) { cards = v; },
    same(what) {
      const there = glance(agents, jobs);
      assert.deepEqual(attention.glance(), there, `the tray, ${what}`);
      assert.equal(attention.now().people, there.needYou, `people, ${what}`);
      for (const a of agents) {
        const seen = attention.now().agents[a.id];
        if (seen === 'unknown' || seen === 'gone') continue;
        assert.equal(seen, kind(a.status), `${a.id}, ${what}`);
      }
    },
    hook(id, event, more = {}) {
      heard.onHiveHookEvent({ agentId: id, event, ...more });
      attention.noteHook(id, event, more);
      o.same(`after ${id} ${event}`);
    },
    breaker(id, level) {
      heard.onBreakerState({ agentId: id, level });
      attention.noteBreaker(id, level);
      o.same(`after the breaker said ${level}`);
    },
    crash(id) {
      heard.onHiveAgentExited({ agentId: id, exitCode: 1 });
      attention.noteExit(id);
      attention.noteTerminal(id, false);
      o.same(`after ${id} crashed`);
    },
    async sleep(id, asleep) {
      registry.agents[id] = { sleeping: asleep };
      roster.find((r) => r.id === id).sleeping = asleep;
      const stop = effects.filter((f) => f.toString().includes('hiveRegistry') && f.toString().includes("'Sleeping'")).map((f) => f());
      await new Promise((r) => setImmediate(r));
      stop.forEach((f) => f());
      attention.refresh();
      o.same(`after ${id} ${asleep ? 'slept' : 'woke'}`);
    },
    /** The terminal has printed nothing for `ms`. */
    async silent(id, ms) {
      quiet.set(id, now - ms);
      ptys = agents.filter((a) => quiet.has(a.id)).map((a) => ({ id: a.ptyId, lastOutputAt: Date.now() - (now - quiet.get(a.id)) }));
      await quiesce();
      attention.tick();
      o.same(`after ${ms} ms of quiet`);
    },
    screen(id, chunk) {
      parsers[id] ??= parser.usePtyParser(id);
      parsers[id](chunk);
      o.same(`after ${id}'s screen showed ${JSON.stringify(chunk)}`);
    },
    delivered(id, text) {
      const { statusAfterDelivery } = loadTs('src/shared/agentStatus.ts');
      // The window judges the message as queued, main as typed.
      const mark = statusAfterDelivery(text.replace(/^<response_style>[\s\S]*<\/response_style>\s*/, ''), false);
      if (mark) update(id, mark);
      attention.delivered(id, text);
      o.same(`after ${JSON.stringify(text)} was typed`);
    },
    later(ms) { now += ms; },
    needs: () => attention.now().needs
  };
  return o;
}

const PERMISSION = { notificationType: 'permission_prompt', message: 'Claude needs your permission' };

test('a permission prompt, then answered', () => {
  const o = office();
  o.hook('pig', 'UserPromptSubmit');
  o.hook('pig', 'PreToolUse', { tool: 'Bash' });
  o.hook('pig', 'Notification', PERMISSION);
  assert.equal(o.attention.now().people, 1);
  assert.deepEqual(o.needs().map((n) => [n.kind, n.agent]), [['terminal', 'pig']]);
  o.hook('pig', 'PostToolUse', { tool: 'Bash' });
  assert.equal(o.attention.now().people, 0);
  o.hook('pig', 'Stop');
  o.hook('pig', 'Notification', { notificationType: 'idle_prompt' });
});

test('a question menu, opened, then dismissed', () => {
  const o = office();
  o.hook('god', 'UserPromptSubmit');
  o.hook('god', 'PreToolUse', { tool: 'AskUserQuestion' });
  o.hook('god', 'Notification', { notificationType: 'idle_prompt' });
  assert.equal(o.attention.now().people, 1, 'an unanswered menu is not idle');
  o.hook('god', 'Stop');
  assert.equal(o.attention.now().people, 0);
});

test('compaction, and a per turn engine', () => {
  const o = office();
  o.hook('pig', 'PreCompact');
  o.hook('pig', 'PostCompact');
  o.hook('frog', 'PreInvocation');
  o.hook('frog', 'PostInvocation');
  o.hook('frog', 'PreToolUse', { tool: 'run_command' });
  o.hook('frog', 'SessionStart', { source: 'startup' });
});

test("a card's question outlasts its turn, and counts its owner once", () => {
  const o = office();
  const cards = [{ id: 'T1', status: 'doing', humanQA: [{ q: 'Which?', options: ['a', 'b'] }, { q: 'Which?' }] }];
  o.cards = cards;
  o.jobs = [{ id: 'job-1', state: 'open', pieces: [{ id: 'job-1.1', owner: 'pig', card: 'T1', state: 'blocked', question: true }] }];
  o.attention.refresh();
  o.hook('pig', 'PreToolUse', { tool: 'Bash' });
  o.hook('pig', 'Stop');
  const needs = o.needs();
  assert.equal(o.attention.now().people, 1);
  assert.deepEqual(needs.map((n) => [n.kind, n.agent, n.job, n.question.taskId, n.question.ref.nth]), [
    ['question', 'pig', 'job-1', 'T1', 0], ['question', 'pig', 'job-1', 'T1', 1]
  ]);
  assert.deepEqual(needs[0].question.ref.labels, ['a', 'b']);
});

test('a sub agent finishing beside its parent', () => {
  const o = office();
  o.hook('pig', 'PreToolUse', { tool: 'Task' });
  o.hook('pig', 'SubagentStop');
  o.hook('pig', 'PreToolUse', { tool: 'Read' });
  o.hook('pig', 'PreToolUse', { tool: 'AskUserQuestion' });
  o.hook('pig', 'PostToolUse', { tool: 'Read' });
  o.hook('pig', 'PostToolUse', { tool: 'AskUserQuestion' });
});

test('the Bobs stop an agent and let it go', () => {
  const o = office();
  o.hook('pig', 'PreToolUse', { tool: 'Bash' });
  o.breaker('pig', 'constrained');
  assert.deepEqual(o.needs().map((n) => n.kind), ['held']);
  o.hook('pig', 'PostToolUse', { tool: 'Bash' });
  o.hook('pig', 'Notification', PERMISSION);
  o.breaker('pig', 'healthy');
  assert.equal(o.attention.now().people, 0);
  o.breaker('pig', 'stopped');
  o.hook('pig', 'Stop');
  o.breaker('pig', 'steering');
});

test('a crash', () => {
  const o = office();
  o.hook('pig', 'Notification', PERMISSION);
  o.crash('pig');
  assert.equal(o.attention.now().agents.pig, 'gone');
  assert.equal(o.attention.now().people, 0);
  o.attention.noteTerminal('pig', true);
  assert.equal(o.attention.now().agents.pig, 'idle');
});

test('sleep and waking', async () => {
  const o = office();
  o.hook('pig', 'Notification', PERMISSION);
  await o.sleep('pig', true);
  assert.equal(o.attention.now().agents.pig, 'asleep');
  await o.sleep('pig', false);
  assert.equal(o.attention.now().people, 0);
});

test('a turn that ends without a hook goes idle after twelve seconds of quiet', async () => {
  const o = office();
  o.hook('pig', 'PreToolUse', { tool: 'Bash' });
  await o.silent('pig', 11_000);
  await o.silent('pig', 13_000);
  assert.equal(o.attention.now().agents.pig, 'idle');
});

test('an engine without hooks is unknown, and still counts as the window counts it', async () => {
  const o = office();
  assert.equal(o.attention.now().agents.owl, 'unknown');
  o.delivered('owl', '<response_style>\nbriefly\n</response_style>\n\n/clear');
  o.delivered('owl', '<response_style>\nbriefly\n</response_style>\n\nDo the thing');
  assert.equal(o.attention.glance().working, 1);
  await o.silent('owl', 13_000);
  o.screen('owl', 'Overwrite? (y/n)');
  assert.equal(o.attention.now().people, 1);
  assert.equal(o.attention.now().agents.owl, 'unknown');
  o.screen('owl', 'thinking (esc to interrupt)');
  assert.equal(o.attention.now().people, 0);
});

test("an approval prompt seen on the screen, before any hook says so", () => {
  const o = office();
  o.hook('frog', 'PreToolUse', { tool: 'Bash' });
  o.screen('frog', 'Do you want to proceed?');
  assert.equal(o.attention.now().people, 1);
  o.screen('frog', '● Bash npm test (esc to interrupt)');
  assert.equal(o.attention.now().people, 0);
});

test('a reloaded window starts over, and main with it', () => {
  const o = office();
  o.hook('pig', 'Notification', PERMISSION);
  for (const a of o.agents) a.status = 'idle';
  o.attention.windowReloaded();
  o.same('after a reload');
});

test('a need that comes back just after a reload is the same need', () => {
  let time = 1000;
  const attention = loadTs('src/core/attention.ts').createAttention({
    now: () => time, roster: () => [{ id: 'pig' }], jobs: () => [], cards: () => [], lastOutputAt: () => undefined
  });
  attention.noteTerminal('pig', true);
  const ids = () => attention.now().needs.map((n) => n.id);
  attention.screen('pig', 'waiting');
  const [first] = ids();
  attention.windowReloaded();
  assert.deepEqual(ids(), []);
  time += 5000;
  attention.screen('pig', 'waiting');
  assert.deepEqual(ids(), [first]);
  // Much later it is another wait.
  attention.windowReloaded();
  time += 120_000;
  attention.tick();
  attention.screen('pig', 'waiting');
  assert.notDeepEqual(ids(), [first]);
});

test('an archived agent and one main has never heard of need nobody', () => {
  const o = office();
  o.attention.noteHook('pig', 'Notification', PERMISSION);
  o.attention.noteHook('stranger', 'Notification', PERMISSION);
  assert.equal(o.attention.now().people, 1);
  o.roster.find((r) => r.id === 'pig').archived = true;
  o.attention.refresh();
  assert.equal(o.attention.now().people, 0);
  assert.equal(o.attention.now().agents.pig, undefined);
});

test('a job cut off by a restart is no need', () => {
  const o = office();
  o.jobs = [{ id: 'job-1', state: 'open', pieces: [{ id: 'job-1.1', owner: 'pig', state: 'working' }] }];
  o.attention.refresh();
  assert.deepEqual(o.needs(), []);
  assert.equal(o.attention.glance().jobs, 1);
});

test('a need keeps its ID while it lasts, and the next one gets a new one', () => {
  const o = office();
  o.hook('pig', 'Notification', PERMISSION);
  const [first] = o.needs();
  o.later(5000);
  o.hook('pig', 'Notification', PERMISSION);
  assert.deepEqual(o.needs()[0], first);
  o.hook('pig', 'Stop');
  o.later(5000);
  o.hook('pig', 'Notification', PERMISSION);
  const [second] = o.needs();
  assert.notEqual(second.id, first.id);
  assert.equal(second.since, first.since + 10_000);
});

test('a held approval takes the place of the terminal need, and the desk says why', () => {
  const o = office();
  o.attention.noteHook('pig', 'PreToolUse', { tool: 'Bash' });
  o.attention.setHeld([{ id: 'a1', agent: 'pig', at: 5 }, { id: 'a2', agent: 'pig', at: 6 }]);
  assert.equal(o.attention.now().people, 1);
  assert.equal(o.attention.now().agents.pig, 'waiting');
  assert.equal(o.attention.glance().working, 0);
  o.attention.noteHook('pig', 'Notification', PERMISSION);
  assert.deepEqual(o.needs().map((n) => [n.kind, n.approval, n.since]), [['approval', 'a1', 5], ['approval', 'a2', 6]]);
  assert.equal(o.attention.now().people, 1);
  o.attention.setHeld([]);
  o.attention.setDesk('pig', 'timed-out');
  assert.deepEqual(o.needs().map((n) => [n.kind, n.why]), [['terminal', 'timed-out']]);
  o.attention.setDesk('pig', null);
  assert.equal(o.needs()[0].why, undefined);
});

test('a dropped request is a need of its own, with one ID for as long as it stands', () => {
  const o = office();
  o.attention.setDesk('pig', 'dropped', true);
  const [drop] = o.needs();
  assert.deepEqual([drop.kind, drop.why], ['terminal', 'dropped']);

  // A held request shows instead of it.
  o.attention.setHeld([{ id: 'a1', agent: 'pig', at: 5 }]);
  assert.deepEqual(o.needs().map((n) => n.kind), ['approval']);
  o.attention.setHeld([]);
  assert.equal(o.needs()[0].id, drop.id);

  // So does a prompt that the desk knows is there.
  o.attention.setDesk('pig', 'cannot-show', true);
  const [live] = o.needs();
  assert.equal(live.why, 'cannot-show');
  assert.notEqual(live.id, drop.id);
  o.attention.setDesk('pig', 'dropped', true);
  assert.equal(o.needs()[0].id, drop.id);

  // And one that only the hooks or the screen speak of.
  o.attention.noteHook('pig', 'Notification', PERMISSION);
  const [asked] = o.needs();
  assert.equal(asked.why, undefined, 'the prompt that is there is not the dropped one');
  assert.notEqual(asked.id, drop.id);
  o.attention.noteHook('pig', 'PostToolUse', { tool: 'Bash' });
  assert.equal(o.needs()[0].id, drop.id);

  // Once it no longer stands, the next one is news.
  o.attention.setDesk('pig', null);
  assert.deepEqual(o.needs(), []);
  o.attention.setDesk('pig', 'dropped', true);
  assert.notEqual(o.needs()[0].id, drop.id);
});

test('a request that the terminal has is a need, though its engine never says it waits', () => {
  const o = office();
  o.attention.noteHook('pig', 'PreToolUse', { tool: 'Bash' });
  o.attention.setDesk('pig', 'at-desk');
  assert.deepEqual(o.needs().map((n) => [n.kind, n.why]), [['terminal', 'at-desk']]);
  assert.equal(o.attention.now().people, 1);
  assert.equal(o.attention.now().agents.pig, 'waiting');
  o.attention.setDesk('pig', null);
  assert.deepEqual(o.needs(), []);
  assert.equal(o.attention.now().agents.pig, 'working', 'it goes on with what it was doing');
});

test('an answered prompt is no need, and a guardrail stop stays one', () => {
  const o = office();
  o.attention.noteHook('pig', 'Notification', PERMISSION);
  o.attention.answered('pig');
  assert.deepEqual(o.needs(), []);
  assert.equal(o.attention.now().agents.pig, 'working');
  o.attention.noteBreaker('pig', 'stopped');
  o.attention.answered('pig');
  assert.deepEqual(o.needs().map((n) => n.kind), ['held']);
});

test('an open question outlasts another request’s answer', () => {
  const o = office();
  o.attention.noteHook('pig', 'PreToolUse', { tool: 'AskUserQuestion' });
  o.attention.answered('pig');
  assert.equal(o.attention.now().agents.pig, 'waiting');
});

test('listeners hear changes only, and a failing source throws into nobody', () => {
  const o = office();
  const seen = [];
  const off = o.attention.onChange((now) => seen.push(now.people));
  o.attention.noteHook('pig', 'Notification', PERMISSION);
  o.attention.noteHook('pig', 'Notification', PERMISSION);
  assert.deepEqual(seen, [1]);
  off();
  o.attention.noteHook('pig', 'Stop');
  assert.deepEqual(seen, [1]);
  o.jobs = null;
  const error = console.error;
  console.error = () => {};
  try { assert.doesNotThrow(() => o.attention.noteHook('pig', 'Stop')); } finally { console.error = error; }
});

test('a guardrail stop: the terminal goes with no exit, and the agent still needs somebody', () => {
  const o = office();
  o.hook('pig', 'PreToolUse', { tool: 'Bash' });
  o.breaker('pig', 'stopped');
  // Main kills it and tears it down. The window is sent no exit event, so its row stays looping.
  o.attention.noteTerminal('pig', false);
  assert.deepEqual(o.needs().map((n) => [n.kind, n.agent]), [['held', 'pig']]);
  assert.equal(o.attention.now().people, 1);
  o.same('after a guardrail stop');
  o.breaker('pig', 'healthy');
});

test('a screen reading is said again when main may have moved on', async () => {
  const o = office();
  const real = Date.now;
  let clock = 50_000;
  Date.now = () => clock;
  try {
    const busy = 'thinking (esc to interrupt)';
    o.screen('owl', busy);
    // Main's quiet fallback takes it back while the window's row still says working.
    await o.silent('owl', 13_000);
    o.agents.find((a) => a.id === 'owl').status = 'working';
    clock += 10_000;
    o.screen('owl', busy);
    assert.equal(o.attention.glance().working, 1);
  } finally { Date.now = real; }
});

/** One agent, and an open job with a piece that waits on card C-1. */
function asking(cards) {
  const jobs = [{ id: 'job-1', state: 'open', pieces: [{ id: 'job-1.1', owner: 'pig', state: 'blocked', question: true, card: 'C-1' }] }];
  return createAttention({ now: () => 1, roster: () => [{ id: 'pig', provider: 'claude' }], jobs: () => jobs, cards: () => cards, lastOutputAt: () => undefined });
}

test('a null on the board does not stop main working out who needs you', () => {
  const attention = asking([null, { id: 'C-1', status: 'blocked', humanQA: [{ q: 'Which DB?' }] }]);
  attention.refresh();
  assert.equal(attention.now().needs[0]?.question?.ref.q, 'Which DB?');
});

test('a null or a half written entry on a card is passed over', () => {
  const attention = asking([{ id: 'C-1', status: 'blocked', humanQA: [null, 'text', { a: 'x' }, { q: 'Which DB?' }] }]);
  attention.refresh();
  assert.deepEqual(attention.now().needs[0]?.question?.ref, { q: 'Which DB?', nth: 0, labels: [] });
});

test('a job the bear stopped on needs an answer, under one ID until he stops on it again', () => {
  let jobs = [{ id: 'job-1', state: 'open', pieces: [], asks: { at: '2026-12-28T13:00:00.000Z', by: 'bear', text: 'Cancel, or again?' } }];
  const attention = createAttention({ now: () => 5, roster: () => [{ id: 'bear', provider: 'claude' }], jobs: () => jobs, cards: () => [], lastOutputAt: () => undefined });
  attention.refresh();
  const [need] = attention.now().needs;
  assert.deepEqual(need, { id: need.id, kind: 'question', reply: true, job: 'job-1', agent: 'bear', since: Date.parse('2026-12-28T13:00:00.000Z') });
  attention.refresh();
  assert.deepEqual(attention.now().needs.map((n) => n.id), [need.id]);
  jobs = [{ ...jobs[0], asks: { at: '2026-12-28T13:05:00.000Z', by: 'bear' } }];
  attention.refresh();
  assert.notEqual(attention.now().needs[0].id, need.id);
  jobs = [{ ...jobs[0], state: 'delivered' }];
  attention.refresh();
  assert.deepEqual(attention.now().needs, []);
});

test('a menu the bear puts up with AskUserQuestion or ExitPlanMode needs the person', () => {
  for (const tool of ['AskUserQuestion', 'ExitPlanMode']) {
    const attention = createAttention({ now: () => 5, roster: () => [{ id: 'bear', provider: 'claude' }], jobs: () => [], cards: () => [], lastOutputAt: () => undefined });
    attention.noteTerminal('bear', true);
    attention.noteHook('bear', 'PreToolUse', { tool });
    assert.deepEqual(attention.now().needs.map((n) => [n.kind, n.agent]), [['terminal', 'bear']], tool);
  }
});

test('the bear is one of the people who need you while a job waits for a reply', () => {
  const asks = { at: '2026-12-28T13:00:00.000Z', by: 'bear' };
  const jobs = [{ id: 'job-1', state: 'open', pieces: [], asks }, { id: 'job-2', state: 'open', pieces: [], asks }];
  const attention = createAttention({ now: () => 5, roster: () => [{ id: 'bear', provider: 'claude' }], jobs: () => jobs, cards: () => [], lastOutputAt: () => undefined });
  attention.refresh();
  assert.equal(attention.now().people, 1);
});

test('a request the bear still hasn\'t taken after a while needs the person, unless he is at work or already asking', () => {
  const { createAttention, TAKEN_MS } = loadTs('src/core/attention.ts');
  let now = 1_000_000;
  let waits = { agent: 'god', job: 'job-1' };
  const attention = createAttention({
    now: () => now, roster: () => [{ id: 'god' }], jobs: () => [], cards: () => [], lastOutputAt: () => undefined, untaken: () => waits
  });
  attention.noteTerminal('god', true);
  const needs = () => { attention.refresh(); return attention.now().needs; };
  const later = (ms) => { now += ms; return needs(); };
  assert.deepEqual(needs(), []);
  assert.deepEqual(later(TAKEN_MS - 1), []);
  const [need] = later(1);
  assert.deepEqual({ ...need, id: 'x' }, { id: 'x', kind: 'terminal', agent: 'god', job: 'job-1', why: 'not-taken', since: 1_000_000 });
  assert.equal(attention.now().people, 1);
  // At work, he'll get to it.
  attention.noteHook('god', 'UserPromptSubmit');
  assert.deepEqual(attention.now().needs, []);
  assert.deepEqual(later(TAKEN_MS * 2), []);
  attention.noteHook('god', 'Stop');
  assert.deepEqual(later(TAKEN_MS - 1), []);
  assert.equal(later(1).length, 1);
  // A prompt that is already shown is not said twice.
  attention.setDesk('god', 'at-desk');
  assert.deepEqual(needs().map((n) => n.why), ['at-desk']);
  attention.setDesk('god', null);
  waits = null;
  assert.deepEqual(needs(), []);
});

test('with the office not open, a request says so at once, and the wait to be taken starts when it opens', () => {
  const { createAttention, TAKEN_MS } = loadTs('src/core/attention.ts');
  let now = 1_000_000;
  let closed = true;
  const attention = createAttention({
    now: () => now, roster: () => [{ id: 'god' }], jobs: () => [], cards: () => [], lastOutputAt: () => undefined,
    untaken: () => ({ agent: 'god', job: 'job-1', ...(closed ? { closed: true } : {}) })
  });
  const needs = () => { attention.refresh(); return attention.now().needs.map((n) => [n.why, n.job]); };
  assert.deepEqual(needs(), [['office-closed', 'job-1']]);
  now += TAKEN_MS * 3;
  closed = false;
  attention.noteTerminal('god', true);
  assert.deepEqual(needs(), []);
  now += TAKEN_MS;
  assert.deepEqual(needs(), [['not-taken', 'job-1']]);
});
