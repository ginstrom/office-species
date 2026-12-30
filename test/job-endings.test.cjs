'use strict';
// What a job's end leaves on the floor: one finale at most, and a card for each.
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { addEndings, closeCard, liveCards, lower, noEndings, raise, teamOf } = loadTs('src/shared/jobEndings.ts');
const { JobBook, isJobData, jobContext, jobLink } = loadTs('src/shared/jobs.ts');

const job = (id, state, pieces = [], events = []) => ({ id, title: id, state, openedAt: '', replies: [], pieces, events });
const world = (...jobs) => (id) => jobs.find((j) => j.id === id);
const event = (id, kind) => ({ seq: 1, at: '', job: id, kind });
const piece = (state, more = {}) => ({ id: 'p', title: 'p', owner: 'pig', state, attempt: 1, mail: [], oldMail: [], ...more });
const cards = (e) => e.cards.map((c) => `${c.job} ${c.kind}`);

test('one job: a finale, and then its card', () => {
  const find = world(job('job-1', 'delivered'));
  let now = addEndings(noEndings, [event('job-1', 'delivered')], find, false, 0);
  assert.deepEqual([now.waiting, now.cards], [['job-1'], []]);
  now = raise(now);
  assert.deepEqual([now.waiting, now.playing], [[], ['job-1']]);
  now = lower(now, 5000);
  assert.deepEqual([now.playing, cards(now)], [[], ['job-1 delivered']]);
  assert.equal(lower(now, 6000), now, 'it ends once');
  assert.deepEqual(closeCard(now, 'job-1').cards, []);
});

test('two that end together share a finale, and a late one gets none', () => {
  const find = world(job('job-1', 'delivered'), job('job-2', 'delivered'), job('job-3', 'delivered'), job('job-4', 'delivered'), job('job-5', 'delivered'));
  let now = addEndings(noEndings, [event('job-1', 'delivered')], find, false, 0);
  now = raise(addEndings(now, [event('job-2', 'delivered'), event('job-1', 'delivered')], find, false, 1000));
  assert.deepEqual(now.playing, ['job-1', 'job-2']);
  now = addEndings(now, [event('job-3', 'delivered')], find, false, 2000);
  assert.deepEqual(now.waiting, []);
  now = lower(now, 5000);
  now = addEndings(now, [event('job-4', 'delivered')], find, false, 9000);
  assert.deepEqual(cards(now), ['job-4 delivered', 'job-2 delivered', 'job-1 delivered', 'job-3 delivered']);
  assert.equal(raise(now), now);
  assert.deepEqual(addEndings(now, [event('job-5', 'delivered')], find, false, 60_000).waiting, ['job-5']);
});

test('only what was delivered is celebrated, and nothing is when it\'s quiet', () => {
  const find = world(job('job-1', 'failed'), job('job-2', 'dismissed'), job('job-3', 'open', [piece('blocked')]), job('job-4', 'open', [piece('blocked', { question: true })]), job('job-5', 'delivered'), job('job-6', 'open', [piece('finished')]), job('job-7', 'lapsed'));
  const events = [event('job-1', 'failed'), event('job-2', 'dismissed'), event('job-3', 'blocked'), event('job-4', 'question'), event('job-6', 'finished'), event('job-7', 'lapsed')];
  const now = addEndings(noEndings, events, find, false, 0);
  assert.deepEqual([now.waiting, cards(now)], [[], ['job-4 question', 'job-3 blocked', 'job-2 dismissed', 'job-1 failed']]);
  const quiet = addEndings(noEndings, [event('job-5', 'delivered')], find, true, 0);
  assert.deepEqual([quiet.waiting, cards(quiet)], [[], ['job-5 delivered']]);
});

test('a card about a stop goes when the job moves again', () => {
  const stopped = [{ job: 'job-1', kind: 'blocked' }];
  assert.deepEqual(liveCards(stopped, world(job('job-1', 'open', [piece('blocked')]))), stopped);
  assert.deepEqual(liveCards(stopped, world(job('job-1', 'open', [piece('blocked', { question: true })]))), [{ job: 'job-1', kind: 'question' }]);
  assert.deepEqual(liveCards(stopped, world(job('job-1', 'open', [piece('working')]))), []);
  assert.deepEqual(liveCards(stopped, world()), []);
});

test('the team is who finished some of it', () => {
  const by = (agent, kind = 'finished') => ({ ...event('job-1', kind), agent });
  assert.deepEqual(teamOf([job('job-1', 'delivered', [], [by('pig', 'taken'), by('frog'), by('pig'), by('frog'), by('god', 'delivered')]), job('job-2', 'delivered', [], [by('pig')])]), ['frog', 'pig']);
  assert.deepEqual(teamOf([{ ...job('job-1', 'delivered', [], [by('pig', 'delivered')]), by: 'pig' }]), ['pig']);
});

const ctx = { godId: 'god', delivered: [], current: null, people: new Set() };
const say = (book, more) => book.mail({ id: 'm', from: 'god', to: 'human', job: 'job-1', subject: 'x', ...more }, ctx);

test('the bear can say it can\'t be done, once, and only by name', () => {
  const book = new JobBook();
  const asked = book.request('Fly');
  for (const job of [undefined, 'job-9']) {
    const notice = say(book, { act: 'refuse', job });
    assert.match(notice.subject, /can't be done/);
    assert.match(notice.body, /Your "refuse".*job-1 \(Fly\)/);
  }
  assert.equal(asked.state, 'open');
  say(book, { act: 'refuse', subject: 'We have no wings' });
  say(book, { act: 'done' });
  assert.deepEqual([asked.state, asked.result, asked.events.map((e) => e.kind)], ['failed', 'We have no wings', ['requested', 'failed']]);
  assert.ok(isJobData(JSON.parse(JSON.stringify(book.data))));
  assert.match(jobContext(new JobBook(book.data), book.request('Again').id), /"act":"refuse"/);
});

test('a result can say where it is, but not anywhere', () => {
  const book = new JobBook();
  const asked = book.request('Write it');
  say(book, { act: 'done', link: '/tmp/report.md' });
  assert.equal(asked.link, '/tmp/report.md');
  for (const good of ['https://example.com/a?b=1', '~/report.md', 'C:\\work\\report.md']) assert.equal(jobLink(good), good);
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'http://example.com', '//server/share', '\\\\server\\share', '/\\server\\share', '\\/server/share', 'report.md', 'https://a b', '/a\nb', '', 4, null, `/${'a'.repeat(3000)}`]) assert.equal(jobLink(bad), undefined, String(bad).slice(0, 40));
});
