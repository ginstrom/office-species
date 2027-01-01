'use strict';
// What the phone sees (phone-07): a snapshot built field by field, and the
// numbered updates after it.
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { createOfficeView, VIEW_BYTES } = loadTs('src/main/phone/view.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { JobBook } = loadTs('src/shared/jobs.ts');
const { readFromOffice } = loadTs('src/shared/phone/protocol.ts');

const PHONE = 'phone-one-1';
const START = Date.parse('2026-12-26T09:00:00.000Z');

/** A stand-in clock and timer: nothing here waits. */
function clock() {
  let now = START;
  let waiting = [];
  return {
    now: () => now,
    later: (cb, ms) => { waiting.push({ cb, at: now + ms }); },
    pass(ms) {
      now += ms;
      const due = waiting.filter((w) => w.at <= now);
      waiting = waiting.filter((w) => w.at > now);
      for (const w of due) w.cb();
    },
    get pending() { return waiting.length; }
  };
}

function source(first) {
  let value = first;
  const listeners = new Set();
  return {
    now: () => value,
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    set(next) { value = next; for (const cb of listeners) cb(value); },
    get size() { return listeners.size; }
  };
}

const context = { godId: 'god', delivered: ['god', 'pig', 'shark', 'frog'], current: null, people: new Set(['human']) };

/** An office made of plain data around a real JobBook. */
function office({ data, extra = {} } = {}) {
  const time = clock();
  const o = {
    time,
    book: new JobBook(data, time.now),
    cards: [],
    registry: {
      godId: 'god',
      agents: {
        god: { id: 'god', name: 'Michael', isGod: true, provider: 'claude', role: 'orchestrator', cwd: '/x' },
        pig: { id: 'pig', name: 'Pig', provider: 'claude', role: 'Builds the screens', cwd: '/x' }
      }
    },
    attention: source({ agents: { god: 'idle', pig: 'working' }, needs: [], people: 0 }),
    controls: {
      set: {},
      listeners: new Set(),
      snapshot(id) { return this.set[id] ?? { paused: false, halted: false, autoDeliveryPaused: false, gatedTools: [], pendingSteers: 0 }; },
      onChange(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb); },
      change(id, patch) { this.set[id] = { ...this.snapshot(id), ...patch }; for (const cb of this.listeners) cb(id); }
    }
  };
  o.deps = {
    office: () => ({ name: 'Dog Tech', lang: 'ja' }),
    jobs: () => o.book.data.jobs,
    cards: () => o.cards,
    registry: () => o.registry,
    terminal: (id) => ({ id: `pty-${id}`, startedAt: START - 5000 }),
    attention: o.attention,
    controls: o.controls,
    probeFeatures: async () => [],
    now: time.now,
    later: time.later,
    ...extra
  };
  o.view = createOfficeView(o.deps);
  return o;
}

/** The welcome the server would send, read back as the phone reads it. */
function welcome(o, can = [], device = PHONE) {
  const { n, snapshot } = o.view.snapshotFor(device, can);
  const message = { t: 'welcome', time: 1, can, n, snapshot, alerts: { key: 'k', kinds: [], stopped: false, n } };
  const sent = JSON.parse(JSON.stringify(message));
  assert.deepEqual(readFromOffice(sent), sent, 'the phone reads every field, and there is nothing else');
  return { n, snapshot: sent.snapshot };
}

let mails = 0;
const mail = (from, to, act, extra = {}) => ({ id: `m-${++mails}`, from, to, act, ...extra });

/** One job in each stage, made the way the harness makes them. */
function everyStage(book) {
  const ask = (words) => book.request(words, `req-${++mails}`);
  const give = (job, to = 'pig') => {
    const m = mail('god', to, 'request', { subject: `${job.title} work`, job: job.id });
    book.mail(m, context);
    return { m, piece: job.pieces.at(-1) };
  };
  const start = (m, to = 'pig') => book.read(to, [m.id], 'god');
  const done = (job, extra = {}) => book.mail(mail('god', 'human', 'done', { job: job.id, subject: 'all done', final: true, ...extra }), context);

  const jobs = {};
  jobs.asked = ask('asked');
  jobs.waiting = ask('waiting'); give(jobs.waiting);
  jobs.working = ask('working'); start(give(jobs.working).m);
  jobs.blocked = ask('blocked'); book.mail(mail('pig', 'god', 'refuse', { in_reply_to: give(jobs.blocked).m.id }), context);
  jobs.question = ask('question'); give(jobs.question);
  const card = { id: 'C-1', title: 'DB', status: 'blocked', assignee: 'pig', job: jobs.question.id, humanQA: [{ q: 'Which DB?', askedAt: 'a' }] };
  book.board([{ ...card, alias: undefined, title: jobs.question.pieces[0].title }], null);
  jobs.finishing = ask('finishing');
  { const g = give(jobs.finishing); book.mail(mail('pig', 'god', 'done', { in_reply_to: g.m.id }), context); }
  jobs.delivered = ask('delivered'); done(jobs.delivered, { link: 'https://example.com/out' });
  jobs.failed = ask('failed'); book.mail(mail('god', 'human', 'refuse', { job: jobs.failed.id, subject: 'cannot' }), context);
  jobs.dismissed = ask('dismissed'); book.dismiss(jobs.dismissed.id);
  jobs.joined = ask('joined'); book.mail(mail('god', 'human', 'note', { job: jobs.joined.id, joins: jobs.asked.id }), context);
  jobs.lapsed = book.request('lapsed');
  book.request('the next thing typed');
  return { jobs, card };
}

test('the snapshot has each job in its stage, and only the fields a phone is told', () => {
  const o = office();
  const { jobs } = everyStage(o.book);
  const { n, snapshot } = welcome(o);

  assert.equal(n, 0);
  const stages = Object.fromEntries(snapshot.jobs.map((j) => [j.id, j.stage]));
  for (const [stage, job] of Object.entries(jobs)) assert.equal(stages[job.id], stage, `${stage}: ${job.id}`);
  const delivered = snapshot.jobs.find((j) => j.id === jobs.delivered.id);
  assert.equal(delivered.link, 'https://example.com/out');
  assert.equal(delivered.result, 'all done');
  assert.equal(delivered.state, 'delivered');
  assert.deepEqual(snapshot.office, { name: 'Dog Tech', lang: 'ja' });
});

test('a link goes along only if it is https or an absolute path', () => {
  const o = office();
  const links = ['https://a.example/x', '/Users/a/out.txt', 'C:\\out.txt', '~/out.txt', 'http://a.example', 'javascript:alert(1)', 'out.txt'];
  o.book.data.jobs.push(...links.map((link, i) => ({ id: `job-${i + 1}`, title: 't', state: 'delivered', openedAt: 'x', link, replies: [], pieces: [], events: [] })));
  const { snapshot } = welcome(o);
  assert.deepEqual(snapshot.jobs.map((j) => j.link ?? null), ['https://a.example/x', '/Users/a/out.txt', 'C:\\out.txt', null, null, null, null]);
});

test('the phone that sent a job sees its own command ID, and no other phone does', () => {
  const o = office({ extra: { sentBy: (m) => (m === 'mail-1' ? { device: PHONE, id: 'command-0001' } : undefined) } });
  o.book.request('from the phone', 'mail-1');
  assert.equal(welcome(o).snapshot.jobs[0].sent, 'command-0001');
  assert.equal(welcome(o, [], 'phone-two-2').snapshot.jobs[0].sent, undefined);
});

/** A connected phone: it takes a snapshot, then applies what it's sent. */
function phone(o, can = [], device = PHONE) {
  const p = { can, sent: [], lose: 0 };
  p.connect = () => { const w = welcome(o, p.can, device); p.n = w.n; p.has = w.snapshot; p.missed = false; };
  p.stop = o.view.onChange((changesFor) => {
    for (const { n, change } of changesFor(device, p.can)) {
      const message = JSON.parse(JSON.stringify({ t: 'update', n, change }));
      assert.deepEqual(readFromOffice(message), message, 'the phone reads every field, and there is nothing else');
      if (p.lose > 0) { p.lose--; continue; }
      p.sent.push(message.change);
      if (n !== p.n + 1) { p.missed = true; continue; }
      p.n = n;
      apply(p.has, message.change);
    }
  });
  p.connect();
  return p;
}

function apply(has, change) {
  if (change.job) {
    const at = has.jobs.findIndex((j) => j.id === change.job.id);
    if (at < 0) has.jobs.push(change.job); else has.jobs[at] = change.job;
  } else if (change.dropJob) has.jobs = has.jobs.filter((j) => j.id !== change.dropJob);
  else Object.assign(has, change);
}

/** What a fresh connection would be told now. */
const fresh = (o, can = []) => welcome(o, can, 'phone-fresh').snapshot;
/** Something changed in the office; the view hears, and the burst goes out. */
function settle(o) {
  o.view.refresh();
  o.time.pass(100);
}

test('A2: after a string of updates the phone has what a fresh snapshot has', () => {
  const o = office();
  const p = phone(o);
  const job = o.book.request('tidy the desk', 'req-a');
  settle(o);
  const m = mail('god', 'pig', 'request', { subject: 'tidy', job: job.id });
  o.book.mail(m, context);
  settle(o);
  o.book.read('pig', [m.id], 'god');
  settle(o);
  o.book.mail(mail('pig', 'god', 'done', { in_reply_to: m.id }), context);
  o.book.mail(mail('god', 'human', 'done', { job: job.id, subject: 'tidied' }), context);
  settle(o);

  assert.deepEqual(p.has, fresh(o));
  assert.equal(p.has.jobs[0].stage, 'delivered');
  // The pig's current work came and went with the job.
  assert.deepEqual(p.sent.map((c) => Object.keys(c)[0]), ['job', 'job', 'agents', 'job', 'agents', 'job']);
  assert.equal(p.n, 6);
});

test('a burst goes out once, 100 ms after it began, and what did not change is not sent', () => {
  const o = office();
  const p = phone(o);
  o.book.request('one', 'req-b');
  o.view.refresh();
  o.time.pass(60);
  o.book.request('two', 'req-c');
  o.view.refresh();
  assert.equal(p.sent.length, 0);
  assert.equal(o.time.pending, 1);
  o.time.pass(40);
  assert.equal(p.sent.length, 2);
  settle(o);
  assert.equal(p.sent.length, 2, 'nothing changed');
});

test('a job the office forgets is dropped, and each connection counts its own updates', () => {
  const o = office();
  o.book.request('one', 'req-d');
  const early = phone(o);
  o.book.request('two', 'req-e');
  settle(o);
  const late = phone(o, [], 'phone-two-2');
  o.book.data.jobs.shift();
  settle(o);
  assert.deepEqual(early.sent.at(-1), { dropJob: 'job-1' });
  assert.equal(early.n, 2);
  assert.equal(late.n, 1);
  assert.deepEqual(early.has, fresh(o));
  assert.deepEqual(late.has, fresh(o));
});

test('A10: a missed update is put right by a new snapshot, and so is a restart in the middle of a job', () => {
  const o = office();
  const p = phone(o);
  const job = o.book.request('long work', 'req-f');
  const m = mail('god', 'pig', 'request', { subject: 'long', job: job.id });
  p.lose = 1;
  settle(o);
  o.book.mail(m, context);
  o.book.read('pig', [m.id], 'god');
  settle(o);
  assert.equal(p.missed, true, 'n skipped');
  p.connect();
  assert.deepEqual(p.has, fresh(o));

  // The app restarts: the same saved jobs, a new book and a new view.
  const after = office({ data: structuredClone(o.book.data) });
  after.book.interrupt('god');
  const again = phone(after);
  assert.deepEqual(again.has.jobs[0].stopped, { agents: ['pig'], seq: after.book.data.seq });
  after.book.carryOn(job.id);
  settle(after);
  assert.equal(again.has.jobs[0].stopped, undefined);
  assert.deepEqual(again.has, fresh(after));
});

test('a closed view sends nothing more and stops listening', () => {
  const o = office();
  const p = phone(o);
  o.book.request('one', 'req-g');
  o.view.refresh();
  o.view.close();
  o.time.pass(100);
  assert.equal(p.sent.length, 0);
  assert.equal(o.attention.size, 0);
  assert.equal(o.controls.listeners.size, 0);
});

const { startOf } = loadTs('src/main/phone/view.ts');

test('agents: who they are, their state, the work they are on and which run they are', () => {
  const o = office({ extra: { card: (id) => (id === 'pig' ? { character: 'pig' } : undefined) } });
  Object.assign(o.registry.agents, {
    frog: { id: 'frog', name: 'Frog', provider: 'codex', character: 'frog', cwd: '/x' },
    owl: { id: 'owl', name: 'Owl', cwd: '/x' },
    gone: { id: 'gone', name: 'Archived', archived: true, cwd: '/x' }
  });
  o.attention.set({ agents: { god: 'idle', pig: 'working', frog: 'asleep', owl: 'gone' }, needs: [], people: 0 });
  const job = o.book.request('screens', 'req-h');
  const m = mail('god', 'pig', 'request', { subject: 'Draw the home screen', job: job.id });
  o.book.mail(m, context);
  o.book.read('pig', [m.id], 'god');

  const { snapshot } = welcome(o);
  assert.deepEqual(snapshot.agents, [
    { id: 'god', name: 'Michael', character: '', title: 'orchestrator', engine: 'claude', state: 'idle', bear: true, start: startOf('pty-god', START - 5000) },
    { id: 'pig', name: 'Pig', character: 'pig', title: 'Builds the screens', engine: 'claude', state: 'working', bear: false,
      start: startOf('pty-pig', START - 5000), work: 'Draw the home screen' },
    { id: 'frog', name: 'Frog', character: 'frog', title: '', engine: 'codex', state: 'asleep', bear: false, start: null },
    { id: 'owl', name: 'Owl', character: '', title: '', engine: 'claude', state: 'gone', bear: false, start: null }
  ]);
  assert.match(startOf('pty-pig', 1), /^[A-Za-z0-9_-]{16}$/);
  assert.notEqual(startOf('pty-pig', 1), startOf('pty-pig', 2), 'a new run is a new start');
});

test('pause, stop and steers waiting are listed for the agents that have any', () => {
  const o = office();
  const p = phone(o);
  assert.deepEqual(p.has.controls, []);
  o.controls.change('pig', { paused: true, pendingSteers: 2 });
  o.time.pass(100);
  assert.deepEqual(p.sent, [{ controls: [{ agent: 'pig', paused: true, stopping: false, steers: 2 }] }]);
  o.controls.change('pig', { paused: false, pendingSteers: 0, halted: true });
  o.time.pass(100);
  assert.deepEqual(p.has.controls, [{ agent: 'pig', paused: false, stopping: true, steers: 0 }]);
  assert.deepEqual(p.has, fresh(o));
});

test('who needs you, and how many, as main works it out', () => {
  const o = office();
  const p = phone(o);
  const needs = [{ id: 'need-1', kind: 'terminal', agent: 'pig', since: 5, why: 'at-desk' }, { id: 'need-2', kind: 'held', agent: 'god', job: 'job-1', since: 6 }];
  o.attention.set({ agents: { god: 'waiting', pig: 'waiting' }, needs: needs.map((n) => ({ ...n, key: 'not for a phone' })), people: 2 });
  o.time.pass(100);
  assert.deepEqual(p.has.needs, needs);
  assert.equal(p.has.people, 2);
  assert.deepEqual(p.has, fresh(o));
});

const { askRef } = loadTs('src/shared/askOptions.ts');

test('the questions come from the cards, with the ref an answer needs and earlier answers', () => {
  const o = office();
  const open = {
    q: 'Which DB?', from: 'pig', options: [{ label: '' }, { label: 'SQLite', detail: 'one file' }, 'Postgres'], recommended: 2, multi: true
  };
  const humanQA = [{ q: 'Which DB?', a: 'Not decided', answeredAt: 'then' }, null, open, { q: 'Dropped?', dismissedAt: 'x' }, { q: 'And the port?', askedAt: '2026-12-26' }];
  o.cards = [
    { id: 'C-1', title: 'Storage', status: 'doing', assignee: 'shark', humanQA, description: 'not for a phone' },
    { id: 'C-2', title: 'Over', status: 'done', humanQA: [{ q: 'Too late?' }] }
  ];
  const { snapshot } = welcome(o);
  assert.deepEqual(snapshot.questions, [
    {
      taskId: 'C-1', ref: { q: 'Which DB?', nth: 1, labels: ['SQLite', 'Postgres'] }, card: 'Storage', agent: 'pig', q: 'Which DB?',
      options: [{ label: 'SQLite', detail: 'one file' }, { label: 'Postgres' }], recommended: 1, multi: true,
      earlier: [{ q: 'Which DB?', a: 'Not decided', answeredAt: 'then' }]
    },
    {
      taskId: 'C-1', ref: { q: 'And the port?', askedAt: '2026-12-26', labels: [] }, card: 'Storage', agent: 'shark', q: 'And the port?',
      earlier: [{ q: 'Which DB?', a: 'Not decided', answeredAt: 'then' }]
    }
  ]);
  assert.deepEqual(snapshot.questions[0].ref, askRef({ humanQA: humanQA.filter(Boolean) }, open), 'as the desktop makes it');
});

test('an answered question leaves with the next update', () => {
  const o = office();
  o.cards = [{ id: 'C-1', title: 'Storage', status: 'blocked', humanQA: [{ q: 'Which DB?' }] }];
  const p = phone(o);
  o.cards = [{ id: 'C-1', title: 'Storage', status: 'blocked', humanQA: [{ q: 'Which DB?', a: 'SQLite' }] }];
  settle(o);
  assert.deepEqual(p.has.questions, []);
  assert.deepEqual(p.has, fresh(o));
});

const KEY = `sk-ant-${'a1b2c3d4'.repeat(3)}`;

test('secrets in any free text are redacted', () => {
  const o = office();
  const job = o.book.request('rotate the key', 'req-i');
  Object.assign(job, { title: `use ${KEY}`, result: `token=abcdef123456`, names: { pig: `Pig ${KEY}` } });
  job.pieces.push({ id: `${job.id}.1`, title: `paste ${KEY}`, owner: 'pig', state: 'working', attempt: 1, mail: [], oldMail: [] });
  o.registry.agents.pig.name = `Pig ${KEY}`;
  o.registry.agents.pig.role = `Holds ${KEY}`;
  o.cards = [{ id: 'C-1', title: `card ${KEY}`, status: 'blocked', humanQA: [
    { q: `old ${KEY}`, a: `answer ${KEY}`, answeredAt: KEY },
    { q: 'fine', options: [{ label: 'yes', detail: `with ${KEY}` }] }
  ] }];
  o.deps.office = () => ({ name: `Office ${KEY}`, lang: 'ja' });
  const json = JSON.stringify(welcome(o).snapshot);
  assert.ok(!json.includes('a1b2c3d4'), json);
  assert.ok(!json.includes('abcdef123456'));
});

test('a question whose words hold a secret is shown redacted, with nothing to answer it by', () => {
  const o = office();
  const humanQA = [
    { q: `Is ${KEY} right?` },
    { q: 'Which key?', options: [KEY, 'another'] },
    { q: 'When?', askedAt: KEY },
    { q: 'x'.repeat(20000) },
    { q: 'Plain?', askedAt: 'a' }
  ];
  o.cards = [{ id: 'C-1', title: 'Keys', status: 'blocked', humanQA }];
  const need = (e, i) => {
    const ref = askRef({ humanQA }, e);
    return { id: `need-${i}`, kind: 'question', since: 1, question: { taskId: 'C-1', ref } };
  };
  o.attention.set({ agents: {}, needs: humanQA.map(need), people: 5 });
  const { snapshot } = welcome(o);
  const refs = snapshot.questions.map((q) => q.ref);
  assert.deepEqual(refs.slice(0, 4), [{ q: '', nth: 0 }, { q: '', nth: 1 }, { q: '', nth: 2 }, { q: '', nth: 3 }]);
  assert.deepEqual(refs[4], { q: 'Plain?', askedAt: 'a', labels: [] });
  assert.deepEqual(snapshot.needs.map((n) => n.question.ref), refs, 'a need still finds its question');
  assert.equal(snapshot.questions[0].q, 'Is [redacted] right?');
  assert.ok(!JSON.stringify(snapshot).includes('a1b2c3d4'));
});

function desk(list = []) {
  const d = source(list);
  return { list: d.now, onChange: d.onChange, set: d.set };
}

const held = (patch = {}) => ({
  id: 'approval-0001', digest: 'DIGEST-MARK', agent: 'pig', engine: 'claude', cwd: '/CWD-MARK', tool: 'Bash',
  input: { command: `INPUT-MARK ${KEY}` }, reason: 'REASON-MARK', session: 'SESSION-MARK', at: 10, until: 20, ...patch
});
const ACTION = /DIGEST-MARK|CWD-MARK|INPUT-MARK|REASON-MARK/;

test('without the desk there are no approvals and no job was sent from a phone', () => {
  const o = office();
  o.book.request('typed', 'mail-1');
  const { snapshot } = welcome(o, ['command', 'approve']);
  assert.deepEqual(snapshot.approvals, []);
  assert.equal(snapshot.jobs[0].sent, undefined);
});

test('a phone with approve gets the whole action, unchanged; identical requests are counted', () => {
  const approvals = desk([held(), held({ id: 'approval-0002', digest: 'other' }), held({ id: 'approval-0003', agent: 'god', input: undefined, reason: undefined, helper: 'scout' })]);
  const o = office({ extra: { approvals } });
  const { snapshot } = welcome(o, ['command', 'approve']);
  assert.deepEqual(snapshot.approvals[0], {
    id: 'approval-0001', agent: 'pig', engine: 'claude', tool: 'Bash', at: 10, until: 20, same: 2,
    action: { digest: 'DIGEST-MARK', cwd: '/CWD-MARK', input: { command: `INPUT-MARK ${KEY}` }, reason: 'REASON-MARK' }
  });
  assert.deepEqual(snapshot.approvals[2], {
    id: 'approval-0003', agent: 'god', helper: 'scout', engine: 'claude', tool: 'Bash', at: 10, until: 20,
    action: { digest: 'DIGEST-MARK', cwd: '/CWD-MARK', input: null }
  });
});

test('a tool’s name reaches the phone as the engine gave it', () => {
  // The approvals refuse a name that a redaction would change, so two tools never look the same.
  const o = office({ extra: { approvals: desk([held({ tool: 'mcp__task-manager__create_task' })]) } });
  assert.equal(phone(o, ['command', 'approve']).has.approvals[0].tool, 'mcp__task-manager__create_task');
});

test('A11: without approve, nothing of an action is in the snapshot or in any update', () => {
  const approvals = desk([held()]);
  const o = office({ extra: { approvals } });
  const reader = phone(o, ['command'], 'phone-reader');
  const approver = phone(o, ['command', 'approve'], 'phone-approver');
  // Not what for, not even the tool's name.
  assert.deepEqual(reader.has.approvals, [{ id: 'approval-0001', agent: 'pig', engine: 'claude', tool: '', at: 10, until: 20 }]);
  assert.doesNotMatch(JSON.stringify(reader.has), ACTION);

  approvals.set([held(), held({ id: 'approval-0002' })]);
  o.time.pass(100);
  assert.equal(reader.has.approvals.length, 2);
  assert.ok(approver.has.approvals[1].action);
  assert.doesNotMatch(JSON.stringify(reader.sent), ACTION);

  // The permission is taken away, and the next burst already goes without it.
  approver.can = ['command'];
  approvals.set([held({ id: 'approval-0004' })]);
  approver.sent.length = 0;
  o.time.pass(100);
  assert.equal(approver.sent.length, 1);
  assert.doesNotMatch(JSON.stringify(approver.sent), ACTION);
  assert.doesNotMatch(JSON.stringify(approver.has), ACTION);
  // Neither a later update nor a new welcome names a tool to it.
  assert.deepEqual(approver.sent.flatMap((c) => c.approvals ?? []).map((a) => [a.tool, a.action]), [['', undefined]]);
  assert.doesNotMatch(JSON.stringify([reader.sent, approver.sent]), /Bash/);
  assert.deepEqual(welcome(o, ['command'], 'phone-approver').snapshot.approvals.map((a) => a.tool), ['']);
});

test('taking approve away removes the actions a phone holds, though nothing else changed', () => {
  const o = office({ extra: { approvals: desk([held()]) } });
  const p = phone(o, ['command', 'approve']);
  p.can = [];
  settle(o);
  assert.equal(p.sent.length, 1);
  assert.doesNotMatch(JSON.stringify(p.has), ACTION);
  p.connect();
  assert.doesNotMatch(JSON.stringify(p.has), ACTION, 'and in the new welcome');
});

const answers = { resume: { state: 'available' }, background: { state: 'unknown', reason: 'undocumented' },
  computer: { state: 'unavailable', reason: 'os' }, approvals: { state: 'available' }, stop: { state: 'available' } };

test('engine features are asked at start and when a phone connects, at most every 10 minutes', async () => {
  let asked = 0;
  const o = office({ extra: { probeFeatures: async () => {
    asked++;
    return [{ engine: 'claude', installed: true, version: `${asked}`, signedIn: 'signed-in', features: asked < 2 ? answers : { ...answers, stop: { state: 'unknown', reason: 'no-answer' } } }];
  } } });
  assert.equal(asked, 1, 'at start');
  const p = phone(o);
  assert.equal(asked, 1);
  await new Promise(setImmediate);
  o.time.pass(100);
  assert.deepEqual(p.has.features, { claude: answers, codex: null });

  o.time.pass(10 * 60_000);
  assert.equal(asked, 1, 'not by the clock alone');
  p.connect();
  assert.equal(asked, 2);
  await new Promise(setImmediate);
  o.time.pass(100);
  assert.equal(p.has.features.claude.stop.state, 'unknown');
});

test('a failure is one line without anybody\'s words, and the next change still goes out', async () => {
  const lines = [];
  const o = office({ extra: { log: (line) => lines.push(line), probeFeatures: async () => { throw new Error('PRIVATE'); } } });
  await new Promise(setImmediate);
  const p = phone(o);
  const cards = o.deps.cards;
  o.deps.cards = () => { throw new TypeError('PRIVATE'); };
  assert.doesNotThrow(() => settle(o));
  o.deps.cards = cards;
  o.book.request('after', 'req-j');
  settle(o);
  assert.equal(p.has.jobs.length, 1);
  assert.equal(lines.length, 2);
  assert.ok(!lines.join().includes('PRIVATE'), lines.join());
});

test('nothing that is left out gets into the JSON, wherever the hive keeps it', () => {
  const M = 'MARKER';
  const o = office({ extra: {
    office: () => ({ name: 'Office', lang: 'ja', folder: M }),
    card: () => ({ character: 'pig', cwd: M, command: M, note: M, model: M, description: M }),
    terminal: () => ({ id: M, startedAt: 1, command: M }),
    sentBy: () => ({ device: PHONE, id: 'command-0001', note: M }),
    approvals: desk([{ ...held({ digest: 'd', cwd: '/c', input: {}, reason: 'r', tool: 'Bash' }), session: M, command: M }]),
    probeFeatures: async () => [{ engine: 'codex', installed: true, version: M, signedIn: M, path: M,
      features: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, { ...v, detail: M }])) }]
  } });
  o.book.data.turn = M;
  o.book.data.jobs.push({
    id: 'job-1', title: 't', state: 'open', openedAt: 'x', mail: M, replies: [M], extra: M, stopped: ['pig'],
    events: [{ seq: 1, at: 'x', job: 'job-1', kind: 'stopped', extra: M }],
    pieces: [{ id: 'job-1.1', title: 'p', owner: 'pig', state: 'working', attempt: 1, card: M, alias: M, cardStatus: M, work: M, mail: [M], oldMail: [M],
      conversation: M, seen: { at: M, tool: M }, place: { path: M, repo: M, branch: M, commit: M }, extra: M }]
  });
  Object.assign(o.registry.agents.pig, { cwd: M, sessionId: M, sessionHistory: [M], refusedSessions: [M], goal: M, accent: M, capabilities: [M],
    status: M, lastSeen: M, restoreHold: M, notes: M, memory: M, tokens: M, command: M });
  o.controls.set.pig = { paused: true, halted: false, autoDeliveryPaused: M, gatedTools: [M], pendingSteers: 0, steerQueue: [M] };
  o.cards = [{ id: 'C-1', title: 'card', status: 'blocked', description: M, result: M, alias: M, dependsOn: [M], priority: M, createdAt: M,
    slack: { channel: M, thread_ts: M }, webhook: { tokenHash: M }, job: M,
    humanQA: [{ q: 'q', a: '', dismissedAt: M, extra: M }, { q: 'done', a: 'yes', chosen: [M], from: M, extra: M },
      { q: 'open', chosen: [M], extra: M, options: [{ label: 'a', detail: 'b', send: M }] }] }];
  o.attention.set({ agents: { pig: 'working' }, people: 1, extra: M,
    needs: [{ id: 'need-1', kind: 'question', since: 1, key: M, question: { taskId: 'C-1', ref: { q: 'open', nth: 0, labels: ['a'], extra: M }, extra: M } }] });

  const { snapshot } = welcome(o, ['command', 'approve']);
  const json = JSON.stringify(snapshot);
  assert.ok(!json.includes(M), json);
  assert.equal(snapshot.jobs[0].sent, 'command-0001');
});

test('the job the bear\'s turn is about is marked, and no other', () => {
  let turn;
  const o = office({ extra: { turn: () => turn } });
  const first = o.book.request('first', 'req-turn-1');
  o.book.request('second', 'req-turn-2');
  const marked = () => welcome(o).snapshot.jobs.filter((j) => j.turn).map((j) => j.id);
  assert.deepEqual(marked(), []);
  turn = first.id;
  assert.deepEqual(marked(), [first.id]);
});

test('100 full jobs, as many as the office keeps, all reach a phone', (t) => {
  const o = office();
  const words = (n) => 'ホーム画面を作り直して、電卓の結果を確かめてから納品してください。'.repeat(8).slice(0, n);
  const hands = ['pig', 'shark', 'frog'];
  for (let j = 0; j < 100; j++) {
    const job = o.book.request(words(120), `req-size-${j}`);
    const given = Array.from({ length: 8 }, (_, i) => {
      const m = mail('god', hands[i % 3], 'request', { subject: words(120), job: job.id, work: `w-${j}-${i}` });
      o.book.mail(m, context);
      o.book.read(m.to, [m.id], 'god');
      return m;
    });
    for (const m of given) o.book.mail(mail(m.to, 'god', 'done', { in_reply_to: m.id }), context);
    o.book.mail(mail('god', 'human', 'done', { job: job.id, subject: words(120), link: `/Users/someone/office/out/${'folder/'.repeat(8)}result.html` }), context);
    job.names = { god: 'Michael', pig: 'Pig', shark: 'Shark', frog: 'Frog' };
  }
  const { snapshot } = welcome(o);
  const last = snapshot.jobs.at(-1);
  assert.equal(last.id, o.book.data.jobs.at(-1).id);
  assert.equal(last.pieces.length, 8);
  assert.equal(last.title, o.book.data.jobs.at(-1).title);
  const bytes = Buffer.byteLength(JSON.stringify(snapshot));
  t.diagnostic(`${snapshot.jobs.length} of 100 jobs of 8 pieces: ${bytes} bytes, ${last.events.length} events a job`);
  assert.ok(bytes <= VIEW_BYTES, `${bytes} bytes`);
  assert.equal(snapshot.jobs.length, 100);
  assert.equal(snapshot.office.left, undefined);
});

test('a listener that fails does not keep the others from hearing', () => {
  const lines = [];
  const o = office({ extra: { log: (line) => lines.push(line) } });
  o.view.onChange(() => { throw new Error('PRIVATE'); });
  const p = phone(o);
  o.book.request('still arrives', 'req-k');
  settle(o);
  assert.equal(p.has.jobs.length, 1);
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes('PRIVATE'));
});

test('A2 and A10: with an update after every step the phone equals a fresh snapshot in every stage, and after a restart', () => {
  const o = office(); const p = phone(o);
  for (const m of ['request','mail','read','board','dismiss']) {
    const was = o.book[m].bind(o.book);
    o.book[m] = (...a) => { const r = was(...a); settle(o); return r; };
  }
  const { jobs, card } = everyStage(o.book);
  o.cards = [card]; settle(o);
  assert.equal(p.missed, false);
  assert.deepEqual(p.has, fresh(o));
  assert.equal(new Set(p.has.jobs.map((j) => j.stage)).size, 11);
  const after = office({ data: structuredClone(o.book.data) });
  after.cards = [card];
  after.book.interrupt('god');
  const q = phone(after);
  assert.ok(q.has.jobs.some((j) => j.stopped));
  after.book.carryOn(jobs.working.id); after.book.dismiss(jobs.asked.id); settle(after);
  assert.deepEqual(q.has, fresh(after));
});

const { createAttention } = loadTs('src/core/attention.ts');
const { readFromPhone } = loadTs('src/shared/phone/protocol.ts');

/** The cards with main's own "who needs you" over them, and an open job whose pieces wait on them. */
function withAttention(cards, assignee = 'pig') {
  const o = office();
  const job = o.book.request('ask', `req-att-${++mails}`);
  o.book.board(cards.map((c) => ({ assignee, status: 'blocked', job: job.id, ...c })), null);
  o.cards = cards.map((c) => ({ assignee, status: 'blocked', job: job.id, ...c }));
  const attention = createAttention({
    now: o.time.now, roster: () => Object.values(o.registry.agents), jobs: () => o.book.data.jobs, cards: () => o.cards, lastOutputAt: () => undefined
  });
  attention.refresh();
  o.view = createOfficeView({ ...o.deps, attention });
  return { o, attention };
}

/** Would the office take an answer made of what the phone was sent? */
const answerable = ({ taskId, ref }) => !!readFromPhone({ t: 'command', id: 'command-0001', expires: 1, do: { a: 'answer', taskId, ref, text: 'yes' } });

test('a secret written where an ID belongs never reaches a phone, and needs and questions still match', () => {
  const { o, attention } = withAttention([
    { id: 'C-1', title: 't', humanQA: [{ q: 'ok?' }] },
    { id: KEY, title: 'u', humanQA: [{ q: 'and this?' }] }
  ], KEY);
  o.book.data.jobs[0].names = { [KEY]: 'Somebody' };
  assert.equal(attention.now().needs.length, 2, 'main has them');

  const { snapshot } = welcome(o);
  assert.ok(!JSON.stringify(snapshot).includes('a1b2c3d4'), JSON.stringify(snapshot));
  const pairs = (list) => list.map(({ taskId, ref }) => ({ taskId, ref }));
  assert.deepEqual(pairs(snapshot.needs.map((n) => n.question)), pairs(snapshot.questions));
  assert.deepEqual(snapshot.questions[1].ref, { q: '', nth: 0 });
  assert.equal(snapshot.questions[1].taskId, '[redacted]');
  assert.equal(answerable(snapshot.questions[0]), true);
  assert.equal(answerable(snapshot.questions[1]), false);
});

test('a blank question, or a card ID too long to send back, has nothing to answer it by', () => {
  const long = 'C'.repeat(201);
  const { o } = withAttention([
    { id: 'C-1', title: 't', humanQA: [{ q: '   ' }] },
    { id: long, title: 'u', humanQA: [{ q: 'ok?' }] }
  ]);
  const { snapshot } = welcome(o);
  assert.deepEqual(snapshot.questions.map((q) => q.ref), [{ q: '', nth: 0 }, { q: '', nth: 0 }]);
  assert.deepEqual(snapshot.needs.map((n) => n.question.ref), snapshot.questions.map((q) => q.ref));
  assert.ok(!snapshot.questions.some(answerable));
});

test('a question goes with its last 5 earlier answers, and long text is cut after it is redacted', () => {
  const o = office();
  const answered = Array.from({ length: 8 }, (_, i) => ({ q: `${i} ${'q'.repeat(2000)}`, a: `${i} ${'a'.repeat(2000)}` }));
  // The key starts before the cut and ends after it.
  const humanQA = [...answered, { q: `${'w'.repeat(3990)} ${KEY}`, options: [{ label: 'yes', detail: `${'d'.repeat(1990)} ${KEY}` }] },
    { q: 'z'.repeat(5000) }, { q: 'short' }, { q: 'é'.repeat(3998) + '\u{1F600}\u{1F600}' }];
  o.cards = [{ id: 'C-1', title: 'T'.repeat(5000), status: 'blocked', humanQA }];
  const { snapshot } = welcome(o);
  const [keyed, long, short, emoji] = snapshot.questions;

  assert.deepEqual(short.earlier.map((e) => e.q[0]), ['3', '4', '5', '6', '7']);
  assert.ok(short.earlier.every((e) => e.q.length === 1000 && e.a.length === 1000 && e.a.endsWith('…')));
  assert.equal(long.q.length, 4000);
  assert.ok(long.q.endsWith('…'));
  assert.deepEqual(long.ref, { q: '', nth: 9 });
  assert.deepEqual(keyed.ref, { q: '', nth: 8 });
  assert.equal(short.ref.q, 'short', 'a short one can still be answered');
  assert.equal(short.card.length, 200);
  assert.ok(emoji.q.isWellFormed(), 'no half of a character');
  assert.ok(!JSON.stringify(snapshot).includes('a1b2'), 'no part of a key');
});

test('a job that waits behind a cut off one says which', () => {
  const behind = { job: 'job-1', agent: 'god' };
  const o = office({ extra: { behind: () => ({ 'job-2': behind }) } });
  o.book.request('Fix it', 'm1');
  o.book.request('Buy milk', 'm2');
  assert.deepEqual(welcome(o).snapshot.jobs.map((j) => j.behind), [undefined, behind]);
});

test('a job that waits for a reply carries what the bear said, and its need', () => {
  const o = office();
  const job = o.book.request('Make the release');
  o.book.ask(job, 'god', 'Cancel, or run it again?');
  o.attention.set({ agents: {}, people: 1, needs: [{ id: 'need-1', kind: 'question', reply: true, job: job.id, agent: 'god', since: 1 }] });
  const { snapshot } = welcome(o);
  assert.equal(snapshot.jobs[0].stage, 'reply');
  assert.deepEqual(snapshot.jobs[0].asks, { at: job.asks.at, text: 'Cancel, or run it again?' });
  assert.equal(snapshot.needs[0].reply, true);
});

// ── A view too large for one message ───────────────────────────────────────────

const JA = 'ホーム画面を作り直して、電卓の結果を確かめてから納品してください。急ぎではありませんが、金曜日までに仕上げてください。'.repeat(3);
const bytesOf = (v) => Buffer.byteLength(JSON.stringify(v));
const minute = (i) => new Date(START + i * 60_000).toISOString();

/** Jobs as saved, `job-<from>` on, each a minute after the one before. */
const saved = (from, count, state, extra = {}) => Array.from({ length: count }, (_, i) => {
  const id = `job-${from + i}`;
  return {
    id, title: `${id} ${JA.slice(0, 100)}`, state, openedAt: minute(from + i), replies: [],
    ...(state === 'open' ? {} : { closedAt: minute(from + i + 1), result: JA.slice(0, 110) }),
    pieces: [{ id: `${id}-p`, title: JA.slice(0, 110), owner: 'pig', state: state === 'open' ? 'assigned' : 'finished', attempt: 1 }],
    events: Array.from({ length: 5 }, (_, seq) => ({ seq, at: minute(from + i), job: id, kind: 'assigned', piece: `${id}-p`, agent: 'pig', from: 'god' })),
    ...extra
  };
});

/** An office with exactly these jobs. Its own tidying doesn't run, so that only the view leaves any out. */
function holding(jobs, extra = {}) {
  const lines = [];
  // The view reads the jobs only when a phone asks, and by then they're there.
  const o = office({ extra: { jobs: () => o.jobs, log: (line) => lines.push(line), ...extra } });
  return Object.assign(o, { jobs, lines });
}

const ids = (snapshot) => snapshot.jobs.map((j) => j.id);
const byId = (snapshot) => ({ ...snapshot, jobs: [...snapshot.jobs].sort((a, b) => a.id.localeCompare(b.id)) });

const welcomeRaw = (o) => o.view.snapshotFor('phone-raw-1', []).snapshot;

/** Makes the first job's result longer until the whole view has this many bytes. */
function fillTo(o, bytes) {
  o.jobs[0].result = '';
  const short = bytesOf(welcomeRaw(o));
  // `,"result":""` is there only once it says something.
  o.jobs[0].result = 'x'.repeat(bytes - short - ',"result":""'.length);
}

test('a view at the limit is whole, and one byte more shortens the history of the oldest finished job and nothing else', () => {
  const o = holding(saved(1, 60, 'delivered'));
  fillTo(o, VIEW_BYTES);
  const whole = welcomeRaw(o);
  assert.equal(bytesOf(whole), VIEW_BYTES);
  assert.deepEqual(whole.jobs.map((j) => j.events.length), Array(60).fill(5));

  // The next oldest has the extra byte: the oldest is shortened all the same.
  o.jobs[1].result += 'x';
  const { snapshot } = welcome(o);
  assert.deepEqual(snapshot.jobs[0], { ...whole.jobs[0], events: [0, 2, 3, 4].map((i) => whole.jobs[0].events[i]) }, 'its first event and its last few');
  assert.deepEqual(snapshot.jobs.slice(2), whole.jobs.slice(2));
  assert.equal(snapshot.jobs[1].events.length, 5);
});

test('every finished job\'s history is shortened before one is left out, and no open job\'s is', () => {
  const o = holding([...saved(1, 400, 'delivered'), ...saved(401, 400, 'open')]);
  const { snapshot } = welcome(o);
  const [finished, open] = [snapshot.jobs.filter((j) => j.state !== 'open'), snapshot.jobs.filter((j) => j.state === 'open')];
  assert.ok(finished.length > 0 && finished.length < 400, `${finished.length} left`);
  assert.ok(finished.every((j) => j.events.length === 4));
  assert.equal(open.length, 400);
  assert.ok(open.every((j) => j.events.length === 5));
});

test('the office says how many jobs were left out, and nothing when none was', () => {
  const o = holding(saved(1, 60, 'delivered'));
  for (const job of o.jobs) job.events.splice(4);
  fillTo(o, VIEW_BYTES);
  assert.deepEqual(welcome(o).snapshot.office, { name: 'Dog Tech', lang: 'ja' });
  o.jobs[1].result += 'x';
  assert.deepEqual(welcome(o).snapshot.office, { name: 'Dog Tech', lang: 'ja', left: 1 });

  // Histories shortened, and every job there.
  const shortened = holding(saved(1, 60, 'delivered'));
  fillTo(shortened, VIEW_BYTES);
  shortened.jobs[1].result += 'x';
  assert.deepEqual(welcome(shortened).snapshot.office, { name: 'Dog Tech', lang: 'ja' });

  const many = holding([...saved(1, 400, 'delivered'), ...saved(401, 1600, 'open')]);
  const { snapshot } = welcome(many);
  assert.equal(snapshot.office.left, 2000 - snapshot.jobs.length, 'finished and open ones together');
  assert.ok(bytesOf(snapshot) <= VIEW_BYTES);
});

test('the number left out counts towards the size: a view with it is never over the limit', () => {
  const o = holding(saved(1, 60, 'delivered'));
  for (const job of o.jobs) job.events.splice(4);
  // Whatever the sizes, the second job's text decides how close to the limit the rest comes.
  fillTo(o, VIEW_BYTES);
  const one = bytesOf(welcomeRaw(o).jobs[1]);
  const first = bytesOf(welcomeRaw(o).jobs[0]);
  // Without the first job (and its comma) there is room for exactly this much more in the second.
  o.jobs[1].result += 'x'.repeat(first + 1);
  let snapshot = welcomeRaw(o);
  assert.ok(bytesOf(snapshot) <= VIEW_BYTES);
  assert.equal(snapshot.office.left, 2, 'the count itself takes the room that was left');
  o.jobs[1].result = o.jobs[1].result.slice(0, -',"left":1'.length);
  snapshot = welcomeRaw(o);
  assert.equal(snapshot.office.left, 1);
  assert.equal(bytesOf(snapshot), VIEW_BYTES);
  assert.ok(bytesOf(snapshot.jobs[0]) > one);
});

test('a finished job the person is still asked about keeps its whole history', () => {
  const o = holding(saved(1, 800, 'delivered'));
  o.attention.set({ agents: {}, needs: [{ id: 'need-1', kind: 'terminal', job: 'job-1', why: 'not-taken', since: 1 }], people: 1 });
  const { snapshot } = welcome(o);
  assert.equal(snapshot.jobs[0].id, 'job-1');
  assert.equal(snapshot.jobs[0].events.length, 5);
  assert.equal(snapshot.jobs[1].events.length, 4);
});

test('with nothing to shorten, one byte more leaves out the oldest finished job and nothing else', () => {
  const o = holding(saved(1, 60, 'delivered'));
  for (const job of o.jobs) job.events.splice(4);
  fillTo(o, VIEW_BYTES);
  assert.equal(bytesOf(welcomeRaw(o)), VIEW_BYTES);
  assert.equal(welcomeRaw(o).jobs.length, 60);

  // The next oldest has the extra byte: the oldest goes all the same.
  o.jobs[1].result += 'x';
  const { snapshot } = welcome(o);
  assert.deepEqual(ids(snapshot), o.jobs.slice(1).map((j) => j.id));
  assert.ok(snapshot.jobs.every((j) => j.title.length > 100 && !j.title.endsWith('…')), 'no text was cut');
});

test('the largest welcome and update are whole messages a phone takes, and no more than that', () => {
  const o = holding(saved(1, 60, 'delivered'));
  fillTo(o, VIEW_BYTES);
  const n = Number.MAX_SAFE_INTEGER;
  const snapshot = welcomeRaw(o);
  const messages = [
    { t: 'welcome', v: n, time: n, can: ['command', 'approve'], n, snapshot, alerts: { key: 'k'.repeat(87), kinds: ['decision', 'failure', 'delivery'], stopped: false, n } },
    { t: 'update', n, change: { agents: 'x'.repeat(VIEW_BYTES - 2) } }
  ];
  for (const message of messages) {
    assert.ok(bytesOf(message) <= PHONE_LIMITS.officeMessageBytes, `${message.t}: ${bytesOf(message)}`);
  }
});

test('finished jobs go first, by when they closed, and open ones stay whole', (t) => {
  const finished = saved(1, 400, 'delivered');
  // The first in the list closed last.
  finished[0].closedAt = minute(5000);
  const o = holding([...finished, ...saved(401, 400, 'open')]);
  const { snapshot } = welcome(o);
  assert.ok(bytesOf(snapshot) <= VIEW_BYTES);
  const left = snapshot.jobs.filter((j) => j.state !== 'open');
  t.diagnostic(`${left.length} of 400 finished jobs beside 400 open ones`);
  assert.ok(left.length > 1 && left.length < 400, `${left.length} left`);
  assert.deepEqual(ids({ jobs: left }), ['job-1', ...finished.slice(401 - left.length).map((j) => j.id)]);
  assert.deepEqual(snapshot.jobs.filter((j) => j.state === 'open').map((j) => j.title), o.jobs.slice(400).map((j) => j.title));
});

test('with no finished job left, long texts are cut, the oldest first, before any open job goes', () => {
  const o = holding([...saved(1, 20, 'delivered'), ...saved(21, 840, 'open')]);
  // No history has anything to take out, or that would go first.
  for (const job of o.jobs) job.events.splice(4);
  assert.ok(bytesOf(o.jobs.slice(20)) > VIEW_BYTES);
  const { snapshot } = welcome(o);
  assert.ok(bytesOf(snapshot) <= VIEW_BYTES);
  assert.deepEqual(ids(snapshot), o.jobs.slice(20).map((j) => j.id), 'every open job, and no finished one');
  const [first, last] = [snapshot.jobs[0], snapshot.jobs.at(-1)];
  assert.ok(first.title.startsWith('job-21 ') && first.title.endsWith('…') && first.pieces[0].title.endsWith('…'));
  assert.equal(last.title, o.jobs.at(-1).title);
});

test('1600 open jobs: the oldest that nobody waits for go, and nothing that waits for the person', () => {
  const jobs = saved(1, 1600, 'open');
  const said = `…${JA}`;
  jobs[0].asks = { at: minute(1), by: 'god', text: said };
  jobs[1].stopped = ['pig'];
  jobs[2].pieces[0] = { ...jobs[2].pieces[0], state: 'blocked', question: true };
  jobs[4].pieces[0] = { ...jobs[4].pieces[0], owner: 'shark', state: 'working' };
  const input = { command: 'x'.repeat(5000) };
  const held = { id: 'approval-1', digest: 'd', agent: 'shark', engine: 'claude', cwd: '/x', tool: 'Bash', input, at: 1, until: 2 };
  const o = holding(jobs, { approvals: { list: () => [held], onChange: () => () => {} }, turn: () => 'job-6' });
  const ref = { q: JA.repeat(3) };
  o.cards = [{ id: 'C-1', title: 't', assignee: 'pig', humanQA: [{ q: 'a'.repeat(900), a: JA.repeat(3) }, { q: ref.q }] }];
  const needs = [
    { id: 'need-1', kind: 'terminal', job: 'job-4', why: 'not-taken', since: 1 },
    { id: 'need-2', kind: 'approval', agent: 'shark', approval: 'approval-1', since: 1 }
  ];
  o.attention.set({ agents: {}, needs, people: 2 });

  const { snapshot } = welcome(o, ['command', 'approve']);
  assert.ok(bytesOf(snapshot) <= VIEW_BYTES);
  assert.deepEqual(ids(snapshot).slice(0, 6), ['job-1', 'job-2', 'job-3', 'job-4', 'job-5', 'job-6']);
  const rest = ids(snapshot).slice(6);
  assert.ok(rest.length > 400 && rest.length < 1594, `${rest.length} more`);
  assert.deepEqual(rest, jobs.slice(1600 - rest.length).map((j) => j.id), 'the newest of the others');
  assert.equal(snapshot.jobs[0].asks.text, said);
  assert.deepEqual(snapshot.needs, needs);
  assert.equal(snapshot.people, 2);
  assert.deepEqual(snapshot.approvals[0].action.input, input);
  assert.equal(snapshot.questions[0].q, ref.q);
  assert.equal(snapshot.questions[0].ref.q, ref.q);
  assert.ok(snapshot.questions[0].earlier[0].a.endsWith('…'), 'an earlier answer is only for reading');
  assert.deepEqual(o.lines, []);
});

/** A job's history: `count` events, a stop at each of these places. */
const history = (id, count, ...stops) => Array.from({ length: count }, (_, seq) => (
  { seq, at: minute(seq), job: id, piece: `${id}-p`, agent: 'pig', ...(stops.includes(seq) ? { kind: 'stopped' } : { kind: 'assigned', from: 'god' }) }));
const seqs = (job) => job.events.map((e) => e.seq);

test('100 stopped jobs with 100 events each reach the phone, with all it takes to go on with them', () => {
  const o = holding(saved(1, 100, 'open', { stopped: ['pig'] }));
  for (const job of o.jobs) job.events = history(job.id, 100, 10, 50);
  const { snapshot } = welcome(o);
  assert.ok(bytesOf(snapshot) <= VIEW_BYTES, `${bytesOf(snapshot)} bytes`);
  assert.deepEqual(o.lines, []);
  assert.deepEqual(ids(snapshot), o.jobs.map((j) => j.id));
  assert.deepEqual(seqs(snapshot.jobs[0]), [0, 50, 97, 98, 99], 'the first, the last three and the last stop');
  assert.equal(snapshot.jobs.at(-1).events.length, 100, 'no more are shortened than it takes');
  for (const [i, job] of snapshot.jobs.entries()) {
    assert.deepEqual(job.stopped, { agents: ['pig'], seq: 50 });
    assert.equal(job.title, o.jobs[i].title, 'no text was cut');
  }
});

test('histories go in this order: finished jobs, open ones, then those that wait for the person', () => {
  const o = holding([...saved(1, 3, 'open', { stopped: ['pig'] }), ...saved(4, 3, 'open'), ...saved(7, 3, 'delivered')]);
  const lengths = (count) => {
    for (const job of o.jobs) job.events = history(job.id, count, count - 1);
    return welcome(o).snapshot.jobs.map((j) => (j.events.length === count ? 'whole' : j.events.length));
  };
  // Room for less than 8 of the 9 histories, then for less than 5 and for less than 2 of the open jobs' 6.
  const each = bytesOf(welcomeRaw(o).jobs[0].events) / 5;
  const per = (jobs) => Math.ceil(VIEW_BYTES / each / jobs);
  assert.deepEqual(lengths(per(8)), [...Array(6).fill('whole'), 4, 4, 'whole']);
  assert.deepEqual(lengths(per(5)), ['whole', 'whole', 'whole', 4, 4, 'whole']);
  assert.deepEqual(lengths(per(2)), [4, 4, 'whole', 4, 4, 4]);
});

test('an open job that is shortened and still too long has its texts cut too, and is written no more than twice', () => {
  const o = holding(saved(1, 1600, 'open'));
  for (const job of o.jobs) job.events = history(job.id, 30, 12);
  const written = new Map();
  const real = JSON.stringify;
  JSON.stringify = (v, ...rest) => { if (v?.job?.id) written.set(v.job.id, (written.get(v.job.id) ?? 0) + 1); return real(v, ...rest); };
  let snapshot;
  try { snapshot = welcomeRaw(o); } finally { JSON.stringify = real; }
  assert.ok(Math.max(...written.values()) <= 2);
  assert.ok(bytesOf(snapshot) <= VIEW_BYTES);
  assert.ok(snapshot.jobs.every((j) => j.title.endsWith('…')));
  assert.deepEqual(seqs(snapshot.jobs[0]), [0, 12, 27, 28, 29]);
  // The size was counted right: one more job would not have fitted.
  assert.ok(bytesOf(snapshot) + bytesOf(snapshot.jobs[0]) + 1 > VIEW_BYTES);
});

test('after a shortened snapshot, a job left out stays out of the updates, and comes back when there is room', () => {
  const o = holding(saved(1, 1600, 'open'));
  const p = phone(o);
  const start = ids(p.has);
  assert.ok(!start.includes('job-1') && !start.includes('job-2'));
  const same = (why) => {
    assert.ok(!p.missed, why);
    assert.ok(bytesOf(p.has) <= VIEW_BYTES, why);
    assert.deepEqual(byId(p.has), byId(fresh(o)), why);
  };

  o.jobs[0].title = 'job-1 renamed';
  settle(o);
  assert.deepEqual(p.sent, [], 'one left out changed, and the phone hears nothing');

  o.jobs.push(...saved(1601, 1, 'open'));
  settle(o);
  assert.ok(p.sent.some((c) => c.job?.id === 'job-1601'));
  assert.ok(p.sent.some((c) => c.dropJob === start[0]), 'the oldest makes room for it');
  assert.ok(p.sent.some((c) => c.office?.left === 1601 - p.has.jobs.length), 'and is counted');
  assert.ok(p.sent.every((c) => c.dropJob || c.job || c.office), 'and never as finished');
  assert.ok(p.sent.every((c) => !c.job || c.job.state === 'open'));
  same('one more');

  // It now waits for the person, so it comes back, whatever its age.
  o.jobs[0].asks = { at: minute(1), by: 'god', text: 'これでいいですか？' };
  settle(o);
  assert.ok(ids(p.has).includes('job-1'));
  same('one that asks');

  o.jobs.splice(100);
  settle(o);
  assert.equal(p.has.jobs.length, 100);
  assert.ok(p.has.jobs.every((j) => j.title === o.jobs.find((x) => x.id === j.id).title), 'and its texts are whole again');
  assert.deepEqual(p.has.office, { name: 'Dog Tech', lang: 'ja' }, 'and nothing is said to be left out');
  same('room again');
});

test('a view that is too large with only what waits for the person is sent whole, and said once', () => {
  const o = holding(saved(1, 400, 'open', { asks: { at: minute(1), by: 'god', text: JA.repeat(9) } }));
  const p = phone(o);
  assert.equal(p.has.jobs.length, 400);
  settle(o);
  o.jobs[0].asks.text += '。';
  settle(o);
  assert.equal(o.lines.length, 1);
  assert.match(o.lines[0], /too large/);
  assert.ok(!o.lines[0].includes('job-'));
});

/** A card with this many open questions of 4,000 characters, each different. */
const asking = (id, from, count, letter = 'x') => ({
  id, title: id, status: 'doing', assignee: from,
  humanQA: Array.from({ length: count }, (_, i) => ({ q: `${i} `.padEnd(4000, letter), from, askedAt: minute(i) }))
});

test('an agent that asks far too much can\'t keep the office from the phone, nor another agent\'s question', () => {
  const cards = [asking('flood', 'pig', 300, '問'), asking('real', 'cat', 1)];
  const needs = cards.flatMap((c) => c.humanQA.map((e) => ({
    id: `need-${c.id}-${e.askedAt}`, kind: 'question', agent: e.from, since: START, question: { taskId: c.id, ref: { q: e.q, askedAt: e.askedAt } }
  })));
  const o = holding(saved(1, 5, 'open'), { cards: () => cards, attention: { now: () => ({ agents: {}, needs, people: 1 }), onChange: () => () => {} } });
  const p = phone(o);
  assert.ok(bytesOf(p.has) <= VIEW_BYTES, `${bytesOf(p.has)} bytes`);
  assert.deepEqual(o.lines, [], 'it is not too large');
  const from = (who) => p.has.questions.filter((q) => q.agent === who);
  assert.equal(from('cat').length, 1);
  assert.ok(from('pig').length > 10);
  assert.ok(from('pig')[0].q.startsWith('0 '), 'the first ones stay');
  assert.equal(p.has.office.leftQuestions, 301 - p.has.questions.length);
  assert.equal(p.has.needs.length, p.has.questions.length, 'no need is left without its question');
  assert.equal(p.has.jobs.length, 5);

  cards[0].humanQA.splice(1);
  needs.splice(1, 299);
  settle(o);
  assert.deepEqual([p.has.questions.length, p.has.needs.length, p.has.office.leftQuestions], [2, 2, undefined]);
});

test('an agent that asks under many invented names can\'t push out another\'s question either, nor hold up the computer', () => {
  const flood = { id: 'flood', title: 'flood', status: 'doing', humanQA: Array.from({ length: 20_000 }, (_, i) => ({ q: `${i} `.padEnd(300, 'x'), from: `nobody-${i}`, askedAt: minute(i) })) };
  const o = holding(saved(1, 5, 'open'), { cards: () => [flood, asking('real', 'pig', 1)] });
  const from = performance.now();
  const { snapshot } = welcome(o);
  const took = performance.now() - from;
  assert.equal(snapshot.questions.filter((q) => q.agent === 'pig').length, 1);
  assert.ok(snapshot.questions.length > 100);
  assert.equal(snapshot.office.leftQuestions, 20_001 - snapshot.questions.length);
  assert.ok(took < 4_000, `${Math.round(took)} ms`);
});

test('each job is written once for the size, and at most once more when its texts are cut', () => {
  const o = holding(saved(1, 1600, 'open'));
  let written = 0;
  const real = JSON.stringify;
  JSON.stringify = (v, ...rest) => { if (v?.job?.id) written++; return real(v, ...rest); };
  try { o.view.snapshotFor(PHONE, []); } finally { JSON.stringify = real; }
  assert.ok(written >= 1600 && written <= 3200, `${written} written`);
});
