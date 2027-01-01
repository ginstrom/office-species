'use strict';
// THE MADE-UP OFFICE. Only its contents are invented: the jobs go through a real JobBook, the cards through a
// real HiveManager, and the needs, controls and view are the app's own, so it can't drift from the app.
// No agent runs, no model is called.

const { EventEmitter } = require('node:events');
const loadTs = require('../../test/load-ts.cjs');

const { JobBook } = loadTs('src/shared/jobs.ts');
const { stageOf } = loadTs('src/shared/jobShow.ts');
const { ENGINE_FEATURES } = loadTs('src/shared/engineFeatures.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { settleHiveCommitQueues } = loadTs('src/main/hiveCommitQueue.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');
const { bindHumanAnswers, answerAsPerson } = loadTs('src/main/humanAnswers.ts');
const { createAttention } = loadTs('src/core/attention.ts');
const { createOfficeView } = loadTs('src/main/phone/view.ts');
const { HookServer } = loadTs('src/core/hookServer.ts');
const { createApprovalDesk } = loadTs('src/core/approvals.ts');

const BEAR = 'god';

/** `id`, Japanese name and role, English name and role, character, engine. */
const AGENTS = [
  [BEAR, 'くま', 'まとめ役', 'Bear', 'Runs the office', 'bear', 'claude'],
  ['pig', 'ぶた', '画面を作る', 'Pig', 'Builds the screens', 'pig', 'claude'],
  ['frog', 'かえる', 'サーバーを見る', 'Frog', 'Looks after the server', 'frog', 'codex'],
  ['shark', 'さめ', '調べもの', 'Shark', 'Looks things up', 'shark', 'kimi'],
  ['cat', 'ねこ', '文章を直す', 'Cat', 'Edits the text', 'cat', 'claude']
];

const WORDS = {
  ja: {
    office: 'いぬテック',
    cutOff: '夜のうちに請求書の一覧を作る',
    asked: '来週の予定をまとめる',
    lapsed: 'ちょっとした質問',
    waiting: 'ヘルプのページを英語にする',
    working: 'スマホから状況を見られるようにする',
    blocked: '古いサーバーを止める',
    question: '顧客データの保存先を決める',
    finishing: 'アイコンを描き直す',
    delivered: '月次の報告書を作る',
    failed: '閉じたサービスからデータを取り出す',
    dismissed: 'ロゴの色を変える',
    joined: '報告書に表を足す',
    long: 'とても長い依頼です。',
    ask: 'どのデータベースを使いますか？',
    options: [['SQLite', 'このパソコンのファイルに保存します'], ['PostgreSQL', 'サーバーが必要です'], ['あとで決める', '']],
    answer: 'SQLite でお願いします',
    steer: '先にテストを書いてください',
    done: '終わりました',
    cannot: 'サービスが閉じていて、できません'
  },
  en: {
    office: 'Dog Tech',
    cutOff: 'List the invoices overnight',
    asked: 'Sum up next week',
    lapsed: 'A quick question',
    waiting: 'Put the help pages into Japanese',
    working: 'Show the office on a phone',
    blocked: 'Shut down the old server',
    question: 'Choose where customer data is kept',
    finishing: 'Redraw the icons',
    delivered: 'Write the monthly report',
    failed: 'Get the data out of a closed service',
    dismissed: 'Change the color of the logo',
    joined: 'Add a table to the report',
    long: 'This is a very long request. ',
    ask: 'Which database should we use?',
    options: [['SQLite', 'Kept in a file on this computer'], ['PostgreSQL', 'Needs a server'], ['Decide later', '']],
    answer: 'SQLite, please',
    steer: 'Write the test first',
    done: 'All done',
    cannot: 'The service has closed, so it cannot be done'
  }
};

const LONG_PATH = '/Users/example/Projects/office-species-made-up/reports/2026/quarter-four/monthly/' +
  'a-folder-with-a-rather-long-name/final-report-for-the-person-v2.md';

/** Exactly as long as a title can be. */
/** What `approval` asks for when it isn't told: long enough to scroll on a phone, made up, and harmless. */
const COMMAND = [
  'cd /Users/example/Projects/office-species-made-up && npm run build',
  ...Array.from({ length: 12 }, (_, i) => `cp reports/2026/quarter-four/monthly/summary-${i + 1}.pdf /Users/example/Desktop/to-send/`),
  'git add -A && git commit -m "Monthly reports" && git push origin reports'
].join('\n');

const longTitle = (words) => [...words.repeat(120)].slice(0, 120).join('');

const features = async () => ['claude', 'codex'].map((engine) => ({
  engine, installed: true, version: '0.0.0', signedIn: 'signed-in',
  features: Object.fromEntries(ENGINE_FEATURES.map((f) => [f, { state: 'available' }]))
}));

/** `home` is an empty temporary folder the office may write in. */
async function createOffice({ home, lang }) {
  const words = WORDS[lang];
  const hive = new HiveManager(() => home);
  const characters = {};
  for (const [id, jaName, jaRole, enName, enRole, character, provider] of AGENTS) {
    const [name, role] = lang === 'ja' ? [jaName, jaRole] : [enName, enRole];
    await hive.ensureAgent({ id, name, role, provider, character, cwd: home, isGod: id === BEAR });
    characters[id] = character;
  }
  hive.setSleeping('cat', true);
  bindHumanAnswers({ hive });

  let book = new JobBook();
  /** What runs: it starts again, empty, with each run of the app. */
  let live = null;
  let startedAt = Date.now();
  let made = 0;

  const cards = () => {
    const { tasks } = hive.tasks();
    return Array.isArray(tasks) ? tasks : [];
  };
  const context = { godId: BEAR, delivered: AGENTS.map(([id]) => id), current: null, people: new Set(['human']) };
  const mail = (from, to, act, more = {}) => ({ id: `mail-${++made}`, from, to, act, ...more });
  const send = (...args) => {
    const m = mail(...args);
    book.mail(m, context);
    return m;
  };

  const ask = (title) => book.request(title, `request-${++made}`);
  /** Who was given each job, and with which mail. */
  const given = new Map();
  const give = (job, to) => {
    const m = send(BEAR, to, 'request', { subject: job.title, job: job.id });
    given.set(job.id, { to, id: m.id });
    return m;
  };
  const startOn = (job, to) => book.read(to, [give(job, to).id], BEAR);
  const card = (job, more) => {
    hive.writeTasks([...cards(), {
      id: `made-up-${++made}`, title: job.title, job: job.id, dependsOn: [], priority: 3, createdAt: new Date().toISOString(), ...more
    }]);
    return cards().find((c) => c.job === job.id).id;
  };
  const openQuestion = (title) => {
    const job = ask(title);
    const taskId = card(job, {
      status: 'blocked', assignee: 'pig',
      humanQA: [{
        q: words.ask, askedAt: new Date().toISOString(), from: 'pig', recommended: 0,
        options: words.options.map(([label, detail]) => ({ label, ...(detail ? { detail } : {}) }))
      }]
    });
    return { job: job.id, taskId };
  };

  /** Everything that changed is noticed the way the app notices it. */
  function publish() {
    book.board(cards(), null);
    live?.attention.refresh();
    live?.view.refresh();
  }

  // What was under way when the app last closed, so it goes first.
  startOn(ask(words.cutOff), 'pig');
  book.interrupt(BEAR);

  // One job in each stage.
  book.request(words.lapsed);
  book.request(longTitle(words.long));
  give(ask(words.waiting), 'frog');
  startOn(ask(words.working), 'pig');
  const blocked = ask(words.blocked);
  send('frog', BEAR, 'refuse', { in_reply_to: give(blocked, 'frog').id });
  openQuestion(words.question);
  const finishing = ask(words.finishing);
  send('shark', BEAR, 'done', { in_reply_to: give(finishing, 'shark').id });
  const delivered = ask(words.delivered);
  send(BEAR, 'human', 'done', { job: delivered.id, subject: words.done, link: LONG_PATH, final: true });
  send(BEAR, 'human', 'refuse', { job: ask(words.failed).id, subject: words.cannot });
  book.dismiss(ask(words.dismissed).id);
  const asked = ask(words.asked);
  send(BEAR, 'human', 'note', { job: ask(words.joined).id, joins: asked.id });
  book.board(cards(), null);

  /** The app's gate says which job a phone sent. */
  let sentBy = () => undefined;
  /** The next "go on" comes back with a problem. */
  let goOnProblem = false;

  /**
   * The app's own approval desk, with a stand-in for the engine's hook. A request is made while nobody is at the
   * desk. `replies` is what was written to the hooks: null is "no decision".
   */
  function approvalsOf(attention) {
    let away = true;
    const desk = createApprovalDesk({
      now: Date.now, away: () => away, always: () => false, on: () => true, paired: () => true, reach: () => true, available: () => true,
      attention
    });
    const replies = [];
    const hangUp = new Map();
    /** The requests that changed since they came, by ID. */
    const changed = new Map();
    const listeners = new Set();
    const settled = new Set();
    let answered;
    desk.onSettled((id, how) => { for (const cb of settled) cb(id, how); });
    const list = () => desk.list().map((held) => ({ ...held, ...changed.get(held.id) }));
    const tell = () => { for (const cb of listeners) cb(); };
    desk.onChange(tell);
    const newest = (id) => (id === undefined ? desk.list().at(-1) : desk.list().find((h) => h.id === id));
    return {
      list,
      replies: () => replies,
      onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
      onSettled(cb) { settled.add(cb); return () => settled.delete(cb); },
      async answer(id, digest, decision, device) {
        const now = list().find((h) => h.id === id);
        if (now && now.digest !== digest) return 'changed';
        const handed = await desk.answer(id, changed.has(id) ? desk.list().find((h) => h.id === id)?.digest : digest, decision, device);
        if (handed === 'handed') answered = id;
        return handed;
      },
      /** Null: the desk left it to the engine. */
      ask({ agent = 'pig', tool = 'Bash', input = { command: COMMAND, description: 'Send the monthly reports' }, helper }) {
        const provider = hive.registry().agents[agent]?.provider;
        if (provider !== 'claude' && provider !== 'codex') return null;
        away = true;
        let closed = () => {};
        const held = desk.request({
          agent, engine: provider, helper, cwd: LONG_PATH.replace(/\/[^/]*$/, ''), tool, input,
          reply: async (body) => { replies.push(body); return true; },
          onClosed: (cb) => { closed = cb; }
        });
        if (held) hangUp.set(held.id, () => closed());
        return held ?? null;
      },
      change(id, input) {
        const held = newest(id);
        if (!held) return null;
        changed.set(held.id, { input, digest: `changed-${++made}` });
        tell();
        return held.id;
      },
      withdraw(id) {
        const held = newest(id);
        if (held) hangUp.get(held.id)();
        return held?.id ?? null;
      },
      timeOut(id) {
        const held = newest(id);
        if (held) desk.release(held.id, 'timeout');
        return held?.id ?? null;
      },
      /** Somebody takes what is held to the terminal. */
      back() {
        away = false;
        for (const held of desk.list()) desk.release(held.id, 'back');
      },
      settle(how) {
        if (!answered) return null;
        for (const cb of settled) cb(answered, how);
        const id = answered;
        answered = undefined;
        return id;
      }
    };
  }

  function views(attention, controls, approvals) {
    const deps = {
      approvals,
      office: () => ({ name: words.office, lang }),
      jobs: () => book.data.jobs,
      cards,
      registry: () => hive.registry(),
      card: (id) => ({ character: characters[id] }),
      terminal,
      sentBy: (id) => sentBy(id),
      attention,
      controls,
      probeFeatures: features,
      log: (line) => process.stderr.write(`${line}\n`)
    };
    // The second is never subscribed to, so asking it what the office holds doesn't disturb a phone's numbering.
    return { view: createOfficeView(deps), mirror: createOfficeView(deps) };
  }

  const terminal = (id) => (hive.registry().agents[id]?.sleeping ? undefined : { id: `made-up-${id}`, startedAt });

  /** The app's own hook server, for a stand-in engine's steps: what a stop and a steer land through. */
  const hooks = (controls) => new HookServer(hive, () => ({ send() {} }), () => ({ notifications: false }), controls);

  /** A run of the app: nothing is at work yet, and no controls are set. */
  function open() {
    startedAt = Date.now();
    const controls = new ControlRegistry();
    const attention = createAttention({
      now: Date.now,
      roster: () => Object.values(hive.registry().agents),
      jobs: () => book.data.jobs,
      cards,
      lastOutputAt: () => undefined
    });
    for (const [id] of AGENTS) attention.noteTerminal(id, id !== 'cat');
    attention.refresh();
    const approvals = approvalsOf(attention);
    live = { controls, attention, approvals, server: hooks(controls), ...views(attention, controls, approvals) };
  }

  function shut() {
    live?.view.close();
    live?.mirror.close();
    live = null;
  }

  open();
  for (const id of [BEAR, 'pig']) live.attention.noteHook(id, 'PreToolUse', { tool: 'Bash' });
  live.attention.noteHook('frog', 'Notification', { message: 'Claude needs your permission to use Bash' });
  live.controls.pause('frog', true);
  live.controls.steer('pig', words.steer);

  /** An open job to end: the one asked for, or else whichever suits, or else a new one. */
  function toEnd(id, stage) {
    const able = book.open().filter((j) => !j.by);
    if (id !== undefined) return able.find((j) => j.id === id);
    const going = able.filter((j) => !j.stopped);
    return going.find((j) => stageOf(j) === stage) ?? going.find((j) => j.pieces.length) ?? able[0] ?? ask(words.working);
  }

  function end(id, stage, act, more) {
    const job = toEnd(id, stage);
    if (!job) return null;
    send(BEAR, 'human', act, { job: job.id, ...more });
    publish();
    return { job: job.id };
  }

  return {
    get view() { return live.view; },
    /** What the gate reads and runs. Ask for it again after a restart. */
    act() {
      const { controls, server, approvals } = live;
      return {
        approvals,
        awaitingApproval: (agent) => approvals.list().some((held) => held.agent === agent),
        registry: () => hive.registry(),
        terminal,
        cards,
        jobs: () => book.data.jobs,
        enabled: () => true,
        tellBear: (text) => {
          const m = hive.send({ to: BEAR, act: 'request', subject: text.slice(0, 80), body: text }, 'human');
          book.mail(m, context);
          return m;
        },
        reply: (job, text) => {
          book.mail(hive.send({ to: BEAR, act: 'inform', subject: 'Answer', body: text, job: job.id }, 'human'), context);
        },
        answer: (o) => {
          const got = answerAsPerson(o);
          if (got.ok) hive.patchTask(o.taskId, { status: 'doing' });
          return got;
        },
        control: controls,
        onLanded: (cb) => server.onLanded(cb),
        goOn: async (job) => {
          if (goOnProblem) {
            goOnProblem = false;
            return { ok: false, problems: [{ agent: 'pig', kind: 'session' }] };
          }
          return { ok: !!book.carryOn(job), problems: [] };
        }
      };
    },
    followSent(fn) { sentBy = fn; },
    /** This run's approval desk. */
    get approvals() { return live.approvals; },
    publish,
    goOnProblem() { goOnProblem = true; },
    /** An agent's next step: what waits for it lands. Null: there's no such agent. */
    step(agent) {
      if (!hive.registry().agents[agent]) return null;
      const { server } = live;
      const conn = new EventEmitter();
      conn.destroyed = false;
      conn.end = (_, cb) => cb?.();
      server.serve(conn);
      conn.emit('data', Buffer.from(`${JSON.stringify({ agent_id: agent, hook_event_name: 'PostToolUse' })}\n`));
      return { agent };
    },
    /** Who needs you, and the jobs, as the alerts see them. */
    now: () => live.attention.now(),
    jobs: () => book.data.jobs,
    get mirror() { return live.mirror; },
    question() {
      const asked = openQuestion(words.question);
      publish();
      return asked;
    },
    /** Null: there's no such open question. */
    answerAtDesk(taskId) {
      const need = live.attention.now().needs.find((n) => n.question && (taskId === undefined || n.question.taskId === taskId));
      if (!need) return null;
      const told = answerAsPerson({ ...need.question, change: { a: words.answer, answeredAt: new Date().toISOString() } });
      if (!told.ok) return null;
      hive.patchTask(need.question.taskId, { status: 'doing' });
      publish();
      return { taskId: need.question.taskId };
    },
    deliver: (job) => end(job, 'finishing', 'done', { subject: words.done, link: LONG_PATH, final: true }),
    /** As it goes when all is well: whoever has the work says it's done, and then the bear hands it over. */
    finish(job, subject, link) {
      const { to, id } = given.get(job) ?? {};
      const working = book.data.jobs.find((j) => j.id === job)?.pieces.some((p) => p.state === 'working' || p.state === 'assigned');
      if (working) send(to, BEAR, 'done', { in_reply_to: id });
      return end(job, 'finishing', 'done', { subject, ...(link ? { link } : {}), final: true });
    },
    refuse: (job, subject) => end(job, 'working', 'refuse', { subject }),
    fail: (job) => end(job, 'working', 'refuse', { subject: words.cannot }),
    /** Whatever is under way is cut off, as when the app closes on it. */
    cutOff() {
      book.interrupt(BEAR);
      publish();
      return { jobs: book.open().filter((j) => j.stopped).map((j) => j.id) };
    },
    /** The app quits and comes back: the jobs and cards are read again, and what was under way is cut off. */
    restart() {
      shut();
      book = new JobBook(JSON.parse(JSON.stringify(book.data)));
      book.interrupt(BEAR);
      open();
    },
    async close() {
      shut();
      hive.stopAllProxyBridges();
      await settleHiveCommitQueues();
    }
  };
}

module.exports = { createOffice };
