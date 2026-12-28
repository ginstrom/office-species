'use strict';
// What the app types for itself, against an engine's prompt (phone-13): no Enter
// goes into a prompt that came up at the last moment, a key is never taken for
// proof that a prompt is gone, and a hold whose prompts are gone doesn't keep the
// agent's messages back for ever.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { PtySubmitter } = loadTs('src/main/ptySubmit.ts');
const { HookProofRecord } = loadTs('src/main/hookProof.ts');
const { createApprovalDesk } = loadTs('src/core/approvals.ts');

const RULE = '─'.repeat(60);
const claudeBox = (text = '') => ['earlier work', RULE, `❯ ${text}`, RULE, '  ? for shortcuts'];
const claudePrompt = () => ['earlier work', RULE, ' Bash command', '   rm -r build', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
const codexBox = (text = 'Ask Codex to do anything') => ['earlier work', '', `› ${text}`, '', '  gpt-6-luna · ~/w'];
const codexPrompt = () => ['  Would you like to run the following command?', '', '  $ pwd', '', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'];
const codexTranscript = () => ['/ T R A N S C R I P T / / / /', '', '› an earlier request', '', '• an earlier reply', '', '  ↑/↓ to scroll   pgup/pgdn to page'];
const isEnter = (data) => data === '\r' || data === '\x1b[13u';

function rig(provider) {
  let clock = 1_800_000_000_000;
  const r = { writes: [], logs: [], held: false, box: '', prompt: false, screen: null, onProbe: () => {}, takes: true };
  const proof = new HookProofRecord(() => clock);
  r.desk = createApprovalDesk({
    now: () => clock, on: () => true, away: () => false, paired: () => true, reach: () => true, available: () => true,
    attention: { setHeld() {}, setDesk() {}, answered() {} }, log() {}
  });
  r.ask = (command, helper) => r.desk.request({ agent: 'pig', helper, engine: provider, session: 's', cwd: '/w', tool: 'Bash', input: { command }, reply: async () => true, onClosed() {} });
  r.lines = () => r.screen === 'unread' ? null : r.screen === 'transcript' ? codexTranscript() : (provider === 'codex' ? (r.prompt ? codexPrompt() : codexBox(r.box || undefined)) : r.prompt ? claudePrompt() : claudeBox(r.box));
  const submitter = new PtySubmitter({
    write: (_id, data) => {
      r.writes.push(data);
      if (!isEnter(data)) r.box = data.replace(/\x1b\[20[01]~/g, '');
      else if (r.prompt) { /* It answers the prompt. */ } else if (!r.takes) proof.note('pig', 'PostToolUse');
      else { proof.note('pig', 'UserPromptSubmit', r.box); r.box = ''; }
      return { ok: true };
    },
    info: () => ({ pid: 42, cols: 100, rows: 30, hasOutput: true, startedAt: clock - 60_000 }),
    probe: async () => {
      const lines = r.lines();
      r.onProbe(r);
      return { lines, safe: true, pooled: true };
    },
    proof, inputHeld: (agent) => r.held || r.desk.holdsInput(agent),
    claudeVersion: async () => [2, 1, 358], log: (e) => r.logs.push(e),
    now: () => clock, sleep: async (ms) => { clock += ms; r.onSleep?.(r); }
  });
  proof.note('pig', 'SessionStart');
  r.later = (ms) => { clock += ms; };
  r.send = (text) => { clock += 1000; return submitter.submit({ ptyId: 'p1', agentId: 'pig', provider, text, source: 'queue', idle: true }); };
  r.enters = () => r.writes.filter(isEnter).length;
  return r;
}

for (const provider of ['claude', 'codex']) {
  test(`${provider}: a message is typed and sent while nothing asks`, async () => {
    const r = rig(provider);
    assert.equal((await r.send('Look at the release notes, please.')).outcome, 'submitted');
    assert.equal(r.enters(), 1);
  });

  test(`${provider}: a request that comes while the screen is being read gets no Enter`, async () => {
    const r = rig(provider);
    // Every look at the screen after the text is in the box ends with a new request.
    r.onProbe = () => { if (r.box) r.held = true; };
    await r.send('Look at the release notes, please.');
    assert.equal(r.writes.length, 1, 'the text, typed before');
    assert.equal(r.enters(), 0);
  });

  test(`${provider}: a request that comes during the look before typing: nothing is typed`, async () => {
    const r = rig(provider);
    r.onProbe = () => { r.held = true; };
    assert.equal((await r.send('Look at the release notes, please.')).outcome, 'held');
    assert.deepEqual(r.writes, []);
  });

  test(`${provider}: two prompts gone with one key: the next message sees that no prompt is there, and goes`, async () => {
    const r = rig(provider);
    await r.send('The first message, so that the terminal is known to be ready.');
    r.writes.length = 0;
    r.ask('pwd');
    r.ask('id');
    r.prompt = true;
    r.desk.noteKeys('pig', 'n');
    r.later(60_000);
    assert.equal((await r.send('Look at the release notes, please.')).outcome, 'held');
    assert.deepEqual(r.writes, [], 'a prompt is on the screen');
    r.prompt = false;
    assert.equal((await r.send('Look at the release notes, please.')).outcome, 'submitted');
    assert.equal(r.writes.length, 2);
  });

  test(`${provider}: after a key, each look decides for itself`, async () => {
    const r = rig(provider);
    await r.send('The first message, so that the terminal is known to be ready.');
    r.writes.length = 0;
    r.ask('pwd', 'h');
    r.desk.noteKeys('pig', '1');
    r.later(60_000);
    // The text goes in, and then the screen can't be read any more.
    r.onProbe = () => { if (r.box) r.screen = 'unread'; };
    r.lines = ((lines) => () => (r.box ? null : lines()))(r.lines);
    await r.send('Look at the release notes, please.');
    assert.equal(r.writes.length, 1);
    assert.equal(r.enters(), 0);
  });

  test(`${provider}: prompts that nobody has answered keep the message back, whatever the screen shows`, async () => {
    const r = rig(provider);
    r.ask('pwd');
    r.later(60_000);
    assert.equal((await r.send('Look at the release notes, please.')).outcome, 'held');
    assert.deepEqual(r.writes, []);
  });
}

// A key can be part of a draft, a choice that this prompt doesn't have, or typed over the prompt.
for (const [name, provider, helper, keys, screens] of [
  ['a draft with a "2" in it, while a sub agent asks', 'claude', 'h', ['f', 'i', 'x', ' ', '2'], ['prompt', 'unread']],
  ['the person’s own message, while a sub agent asks', 'claude', 'h', ['h', 'i', '\r'], ['prompt', 'unread']],
  ['a letter that Codex’s prompt doesn’t offer', 'codex', undefined, ['d'], ['prompt', 'unread']],
  ['Codex’s transcript opened over the prompt', 'codex', undefined, ['\x14'], ['prompt', 'transcript', 'prompt', 'unread']]
]) {
  test(`${name}: nothing goes into the open prompt`, async () => {
    const r = rig(provider);
    await r.send('The first message, so that the terminal is known to be ready.');
    r.writes.length = 0;
    r.ask('pwd', helper);
    r.prompt = true;
    r.later(100);
    for (const key of keys) r.desk.noteKeys('pig', key);
    r.later(5000);
    for (const screen of screens) {
      r.screen = screen;
      assert.equal((await r.send('An automatic message.')).outcome, 'held', screen);
      assert.deepEqual(r.writes, [], screen);
      assert.ok(r.desk.holdsInput('pig'), screen);
    }
  });
}

/** A first message that stayed in the box, with no proof that it was sent. */
async function leftInBox() {
  const r = rig('claude');
  r.takes = false;
  await r.send('First message, which stays in the box.');
  assert.equal(r.logs.at(-1).outcome, 'unconfirmed');
  assert.equal(r.box, 'First message, which stays in the box.');
  r.writes.length = 0;
  return r;
}

test('the Enter for an earlier message goes when nothing asks', async () => {
  const r = await leftInBox();
  r.takes = true;
  await r.send('Second message.');
  assert.equal(r.writes[0], '\x1b[13u');
});

test('the Enter for an earlier message: not when a request comes during the last look, and not into a prompt', async () => {
  for (const comes of [(r) => { r.held = true; }, (r) => { r.prompt = true; }, (r) => { r.held = 'look'; r.screen = 'unread'; }]) {
    const r = await leftInBox();
    let looks = 0;
    r.onProbe = () => { looks++; };
    r.takes = true;
    // Found out first which look is the last before the Enter.
    const dry = await leftInBox();
    let last = 0;
    let n = 0;
    dry.onProbe = () => { n++; if (!dry.enters()) last = n; };
    dry.takes = true;
    await dry.send('Second message.');
    assert.ok(last > 1);
    // A prompt is seen by the look itself, a request may come right after it.
    const lines = r.lines;
    r.lines = () => { if (looks + 1 >= last) comes(r); return lines(); };
    assert.equal((await r.send('Second message.')).outcome, 'held');
    assert.deepEqual(r.writes, []);
  }
});
