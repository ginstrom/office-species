'use strict';
// The stamps count delivered jobs, once each, and nothing else.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { JobBook, emptyJobs } = loadTs('src/shared/jobs.ts');
const { JobHistory } = loadTs('src/main/jobHistory.ts');
const { SOUVENIRS, arrivals, nextSouvenir, onShelf } = loadTs('src/shared/souvenirs.ts');

const ctx = { godId: 'god', delivered: ['pig'], current: null, people: new Set() };
const end = (book, job, act = 'done') => book.mail({ id: 'x', from: 'god', to: 'human', act, job, subject: 'ok', final: true }, ctx);

test('one stamp a job, whatever it took', () => {
  const book = new JobBook();
  const job = book.request('Big one').id;
  for (const [i, work] of ['a', 'b', 'a', 'a'].entries()) {
    book.mail({ id: `m${i}`, from: 'god', to: 'pig', act: 'request', job, work, subject: work }, ctx);
    book.mail({ id: `r${i}`, from: 'pig', to: 'god', act: 'done', work, in_reply_to: `m${i}`, subject: 'ok' }, ctx);
  }
  assert.equal(book.stamps, 0, 'finished work is not a delivered job');
  end(book, job); end(book, job);
  assert.equal(book.stamps, 1);
  end(book, book.request('No').id, 'refuse');
  book.dismiss(book.request('Never mind').id);
  assert.equal(book.stamps, 1);
});

test('the count outlives the jobs, and an older office starts from what it remembers', () => {
  const book = new JobBook();
  for (let i = 0; i < 130; i++) end(book, book.request(`job ${i}`).id);
  assert.ok(book.data.jobs.length < 130);
  assert.equal(new JobBook(JSON.parse(JSON.stringify(book.data))).stamps, 130);
  const { stamps, ...old } = JSON.parse(JSON.stringify(book.data));
  assert.equal(new JobBook(old).stamps, old.jobs.length);
  assert.equal(new JobBook({ ...emptyJobs(), stamps: -3 }).stamps, 0);
});

test('each office has its own, and a restart or a damaged file keeps it', (t) => {
  const make = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stamps-')); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; };
  const open = (root) => new JobHistory({ root: () => root, godId: () => 'god', cards: () => [], personTyped: () => true, people: () => new Set(), seesPickup: () => false, notify() {}, announce() {} });
  const [one, two] = [make(), make()];
  const history = open(one);
  history.onHook('god', 'UserPromptSubmit', 'Do it');
  history.onMail({ id: 'x', from: 'god', to: 'human', act: 'done', job: 'job-1', subject: 'ok' }, []);
  assert.equal(history.since().stamps, 1);
  assert.equal(open(one).since().stamps, 1);
  assert.equal(open(two).since().stamps, 0);
  const file = path.join(one, 'jobs.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, -1).replace('{', '{,'));
  assert.equal(open(one).since().stamps, 1);
});

test('the shelf fills in order, and says how far the next one is', () => {
  assert.deepEqual(onShelf(0), []);
  assert.equal(nextSouvenir(0), SOUVENIRS[0]);
  for (const [i, s] of SOUVENIRS.entries()) {
    assert.equal(onShelf(s.at).length, i + 1);
    assert.deepEqual(arrivals(s.at - 1, s.at), [s]);
    assert.deepEqual(arrivals(s.at, s.at), []);
  }
  const last = SOUVENIRS.at(-1).at;
  assert.deepEqual(arrivals(0, last), [...SOUVENIRS]);
  assert.equal(nextSouvenir(last), undefined);
});
