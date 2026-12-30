'use strict';
// The one file an agent may write without being asked: its own report on a job (core/ownReport.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { isOwnReport } = loadTs('src/core/ownReport.ts');

const REPORT = { to: 'human', act: 'refuse', job: 'job-1', subject: 'Not done', body: 'You said to stop.' };

function office(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-report-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const id of ['bear', 'pig']) fs.mkdirSync(path.join(root, 'agents', id, 'outbox', '.sent'), { recursive: true });
  const outbox = path.join(root, 'agents', 'bear', 'outbox');
  const may = (more = {}, report = REPORT) => isOwnReport({
    root, agent: 'bear', tool: 'Write', reports: (job) => job === 'job-1',
    input: { file_path: path.join(outbox, 'report-1.json'), content: typeof report === 'string' ? report : JSON.stringify(report) }, ...more
  });
  const at = (file_path) => may({ input: { file_path, content: JSON.stringify(REPORT) } });
  return { root, outbox, may, at };
}

test('a new done or refuse for one\'s own job, in one\'s own outbox, needs no asking', (t) => {
  const o = office(t);
  assert.equal(o.may(), true);
  assert.equal(o.may({}, { to: 'human', act: 'done', job: 'job-1', subject: 'Done' }), true);
});

test('any other content is asked about as before', (t) => {
  const o = office(t);
  for (const change of [
    { to: 'pig' }, { to: 'broadcast' }, { to: 'god' }, { act: 'request' }, { act: 'note' }, { act: 'inform' },
    { job: 'job-2' }, { job: undefined }, { subject: '' }, { subject: 7 }, { body: {} },
    // Each of these does more than report.
    { joins: 'job-2' }, { new_job: true }, { runs: 'npm test' }, { stuck: true }, { work: 'x' }
  ]) assert.equal(o.may({}, { ...REPORT, ...change }), false, JSON.stringify(change));
  for (const content of ['', 'null', '[]', '"done"', '{"to":"human",}', JSON.stringify(REPORT) + ' x']) assert.equal(o.may({}, content), false, content);
  assert.equal(o.may({}, { ...REPORT, body: 'x'.repeat(20_000) }), false);
});

test('a report may say which file the result is in, but a web address is asked about', (t) => {
  const o = office(t);
  const linked = (link) => o.may({}, { to: 'human', act: 'done', job: 'job-1', subject: 'Done', link });
  for (const link of ['/Users/me/Desktop/result.txt', '~/result.txt', 'C:\\Users\\me\\result.txt']) assert.equal(linked(link), true, link);
  for (const link of [
    'https://example.com/?q=secret', 'HTTPS://example.com', ' https://example.com', 'http://example.com', 'file:///etc/passwd', 'javascript:alert(1)',
    '//server/share', '\\\\server\\share', '/\\server\\share', 'result.txt', ' /result.txt', '/a\nb', '', null, 7, {}, ['/result.txt']
  ]) assert.equal(linked(link), false, JSON.stringify(link));
});

test('any other tool is asked about', (t) => {
  const o = office(t);
  for (const tool of ['Bash', 'Edit', 'MultiEdit', 'NotebookEdit', 'write', undefined]) assert.equal(o.may({ tool }), false, tool);
  assert.equal(o.may({ input: null }), false);
});

test('any other file is asked about', (t) => {
  const o = office(t);
  const out = o.outbox;
  for (const file of [
    path.join(o.root, 'agents', 'pig', 'outbox', 'r.json'), path.join(out, '.sent', 'r.json'), path.join(o.root, 'r.json'),
    `${out}/../outbox/r.json`, `${out}/sub/../r.json`, `${out}//r.json`, 'agents/bear/outbox/r.json', 'r.json',
    path.join(out, 'r.txt'), path.join(out, '.hidden.json'), path.join(out, 'a b.json'), out
  ]) assert.equal(o.at(file), false, file);
  for (const agent of ['pig/../bear', '..', '', 'nobody']) assert.equal(o.may({ agent }), false, agent);
  fs.writeFileSync(path.join(out, 'report-1.json'), '{}');
  assert.equal(o.may(), false, 'it would overwrite');
});

test('a link in the way is asked about', (t) => {
  const elsewhere = (o) => { const to = path.join(o.root, 'elsewhere'); fs.mkdirSync(to); return to; };
  const atFile = office(t);
  fs.symlinkSync(path.join(atFile.root, 'nothing-here'), path.join(atFile.outbox, 'report-1.json'));
  assert.equal(atFile.may(), false);
  const atOutbox = office(t);
  const to = elsewhere(atOutbox);
  fs.rmSync(atOutbox.outbox, { recursive: true });
  fs.symlinkSync(to, atOutbox.outbox);
  assert.equal(atOutbox.may(), false);
  const atAgent = office(t);
  const folder = path.join(atAgent.root, 'agents', 'bear');
  fs.renameSync(folder, path.join(atAgent.root, 'moved'));
  fs.symlinkSync(path.join(atAgent.root, 'moved'), folder);
  assert.equal(atAgent.may(), false);
});

test('the hook says yes to that one Write, and after a pause or a gate has said no', () => {
  const { HookServer } = loadTs('src/core/hookServer.ts');
  let paused = false;
  const control = { shouldHalt: () => false, toolDecision: () => (paused ? { deny: true, reason: 'paused' } : { deny: false }), takeNote: () => null };
  const server = new HookServer({ appendLog() {}, recordSession() {}, registry: () => ({ agents: {} }), isGod: () => false }, () => null, () => ({ notifications: false }), control);
  const asked = [];
  server.setOwnReport((agent, tool, input) => { asked.push([agent, tool, input]); return tool === 'Write'; });
  const use = (tool_name, event = 'PreToolUse') => server.handle({ hook_event_name: event, agent_id: 'bear', tool_name, tool_input: { a: 1 } });
  assert.equal(use('Write').hookSpecificOutput.permissionDecision, 'allow');
  assert.deepEqual(asked, [['bear', 'Write', { a: 1 }]]);
  assert.deepEqual(use('Bash'), {});
  assert.deepEqual(use('Write', 'PostToolUse'), {});
  paused = true;
  assert.equal(use('Write').hookSpecificOutput.permissionDecision, 'deny');
});
