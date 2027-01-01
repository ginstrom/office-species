'use strict';
// The phone app's demo: the made-up office of tools/phone-fixture, as the real desktop's view sends it, and a few
// things that happen in it. Writes mobile/src/demo/{en,ja}.json.
//
//   node tools/phone-demo-office.cjs            write the files
//   node tools/phone-demo-office.cjs --check    fail when they aren't what this would write
//
// What differs on each run (IDs and times) gets fixed values here, so that only a real change changes the files.
// The app moves the times so that `NOW` is when the demo was opened.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOffice } = require('./phone-fixture/office.cjs');

const OUT = path.join(__dirname, '../mobile/src/demo');
const NOW = Date.parse('2026-01-01T12:00:00.000Z');
const MINUTE = 60_000;
/** What ends, and how many seconds after the demo was opened. By the order the fixture asked for it. */
const STORY = [
  { after: 15, job: 'job-8', end: 'finish', says: { en: 'The new icons are ready', ja: '新しいアイコンができました' }, link: '/Users/example/dog-tech/icons' },
  { after: 50, job: 'job-5', end: 'finish', says: { en: 'You can see the office on your phone now', ja: 'スマホからオフィスを見られるようになりました' } },
  { after: 90, job: 'job-6', end: 'refuse', says: { en: 'Another team still uses it, so it has to stay on', ja: 'ほかのチームがまだ使っているため、止められません' } }
];
/** The fixture's own result is for testing a long path. */
const REPORT = { id: 'job-9', result: { en: 'The report is ready', ja: '報告書ができました' }, link: '/Users/example/dog-tech/reports/monthly.md' };
/** Only there to test a long text. */
const LEFT_OUT = new Set(['job-3']);

const iso = (at) => new Date(at).toISOString();

/** `seqs`: when each event happened, filled in as they are first seen. */
function steady(snapshot, seqs, now, lang) {
  const jobs = snapshot.jobs.filter((j) => !LEFT_OUT.has(j.id)).map((job) => {
    const events = job.events.map((e) => ({ ...e, at: iso(seqs.get(e.seq) ?? now) }));
    return { ...job, ...(job.id === REPORT.id ? { result: REPORT.result[lang], link: REPORT.link } : {}), events, openedAt: events[0].at, ...(job.closedAt ? { closedAt: events.at(-1).at } : {}) };
  });
  const asked = new Map();
  const approvals = new Map(snapshot.approvals.map((a, i) => [a.id, `approval-${i + 1}`]));
  const questionTime = (taskId) => {
    if (!asked.has(taskId)) asked.set(taskId, asked.size + 1);
    return { id: `card-${asked.get(taskId)}`, at: iso(NOW - 12 * MINUTE) };
  };
  const refOf = ({ taskId, ref }) => { const { id, at } = questionTime(taskId); return { taskId: id, ref: { ...ref, askedAt: at } }; };
  const questions = snapshot.questions.map((q) => ({ ...q, ...refOf(q) }));
  const kinds = ['question', 'approval', 'terminal'];
  const needs = [...snapshot.needs].sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)).map((n) => ({
    ...n, id: `need-${n.kind}`, since: NOW - { question: 12, approval: 4, terminal: 2 }[n.kind] * MINUTE,
    ...(n.approval ? { approval: approvals.get(n.approval) } : {}), ...(n.question ? { question: refOf(n.question) } : {})
  }));
  return {
    ...snapshot, jobs, needs, questions,
    // Nobody can answer it, so its time doesn't run out while somebody looks.
    approvals: snapshot.approvals.map((a) => ({ ...a, id: approvals.get(a.id), at: NOW - 4 * MINUTE, until: NOW + 24 * 60 * MINUTE })),
    agents: snapshot.agents.map((a) => ({ ...a, start: a.start && `start-${a.id}` }))
  };
}

async function one(lang) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-demo-'));
  // The office makes folders for its engines there, and not in this computer's own.
  process.env.HOME = process.env.USERPROFILE = home;
  const office = await createOffice({ home, lang });
  try {
    office.approvals.ask({});
    office.publish();
    // Through JSON, as on its way to a phone.
    const seen = () => JSON.parse(JSON.stringify(office.mirror.snapshotFor('made-up', []).snapshot));
    const start = seen();
    // In the order things happened, with more between them the longer ago it was.
    const all = start.jobs.flatMap((j) => j.events.map((e) => e.seq)).sort((a, b) => b - a);
    const seqs = new Map(all.map((seq, i) => [seq, NOW - (i + 3) * 4 * MINUTE]));
    const then = [];
    const first = steady(start, seqs, NOW, lang);
    for (const { after, job, end, says, link } of STORY) {
      if (!office[end](job, says[lang], link)) throw new Error(`${job} isn't open in the fixture any more`);
      const now = NOW + after * 1000;
      const snapshot = seen();
      for (const e of snapshot.jobs.flatMap((j) => j.events)) if (!seqs.has(e.seq)) seqs.set(e.seq, now);
      then.push({ after, snapshot: steady(snapshot, seqs, now, lang) });
    }
    return { now: NOW, start: first, then };
  } finally {
    await office.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  let old = false;
  for (const lang of ['en', 'ja']) {
    const file = path.join(OUT, `${lang}.json`);
    const text = `${JSON.stringify(await one(lang), null, 1)}\n`;
    if (!process.argv.includes('--check')) fs.writeFileSync(file, text);
    else if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) { old = true; console.error(`${path.relative(process.cwd(), file)} is out of date: node tools/phone-demo-office.cjs`); }
  }
  process.exitCode = old ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exit(1); });
