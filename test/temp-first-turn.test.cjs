'use strict';

/**
 * A temp on an engine with no system prompt (Codex) gets the hive protocol as
 * its launch prompt, and runs it as a turn before the app has sent the job.
 * That turn found no job and asked god for one (cost-15, live checks B, D, H).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { floor } = require('./temp-floor.cjs');

const WAIT = /dispatch is not in this conversation and your handoff file names no work, it has not arrived yet.*next message.*send no message.*ask nobody for work.*end this turn/;

/** The temp intake, with the launch arguments the hive adds for the engine. */
async function launched(t, command) {
  const codexHome = process.env.CODEX_HOME;
  delete process.env.CODEX_HOME;
  t.after(() => { if (codexHome !== undefined) process.env.CODEX_HOME = codexHome; });
  const starts = [];
  let h;
  h = await floor(t, {
    extraDeps: {
      spawnAgentCore: async (opts) => {
        const { args } = await h.hive.ensureAgent(opts.hive);
        starts.push({ args, mail: h.hive.inbox(opts.id).length });
        h.sessions.add(opts.id);
        return { ok: true };
      }
    }
  });
  await h.submit({ extra: { provider: command, command } });
  assert.equal(starts.length, 1);
  return { h, ...starts[0] };
}

test("a Codex temp's launch turn is told to wait for its job, which is sent after the start", async (t) => {
  const { h, args, mail } = await launched(t, 'codex');
  assert.equal(mail, 0, 'the job is not there yet when the engine starts');
  assert.match(args.at(-1), WAIT);
  assert.match(h.hive.inbox('worker-demo')[0].body, /Review this project/);
});

test('a Claude Code temp has no launch turn, and is told nothing about waiting', async (t) => {
  const { args } = await launched(t, 'claude');
  assert.ok(args.includes('--append-system-prompt'));
  assert.doesNotMatch(args.join('\n'), WAIT);
});

test('a lasting Codex agent is told nothing about waiting', async (t) => {
  const h = await floor(t);
  const { args } = await h.hive.ensureAgent({ id: 'pam', name: 'Pam', provider: 'codex', cwd: h.home });
  assert.doesNotMatch(args.at(-1), WAIT);
});
