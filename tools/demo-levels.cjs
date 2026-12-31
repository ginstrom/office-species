'use strict';
// The bear asks for a temp at `hard`. It waits in Ask Me while an ordinary one
// starts, the app is killed and started again, and the first choice starts it
// with that level's model and effort. The second one is turned down.
//
// Then a temp at `routine` says it's stuck, and the app is killed before it starts the job
// again. After the restart it does, one level up. That one is stuck too, and the third
// attempt waits in Ask Me with what the first two cost.
//
// Last, the screens: a level is changed in Settings and saved, a temp started on it is in the
// Temps tab, and the Finished list has the attempts, an unknown price and an old row. They're
// pictured in English and Japanese, light and dark, and in German and Arabic.
//
// Before that, the pig is moved to a costly model in its Edit form. A clone of it
// starts on that with no question. With roster.json rewritten, the next one is asked about.
//
//   npm run build && node tools/demo-levels.cjs
//
// The stand-in engine writes down its arguments (app-driver.cjs).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');

const OUT = path.join(ROOT, 'out', 'levels');
const text = words('en');

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const setup = {
    code: 'en', out: OUT, seconds: 240, workers: ['pig'], config: { autoUpdate: false, autoMode: false },
    // Asked about itself, it answers as Claude Code does: --effort in its help, and its models.
    watch: (at) => {
      const models = ['haiku', 'opus'].map((value) => ({ value, displayName: value, supportedEffortLevels: ['low', 'xhigh'] }));
      const answer = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'models', response: { models } } });
      const script = fs.readFileSync(at('bin', 'claude'), 'utf8');
      fs.writeFileSync(at('bin', 'claude'), script.replace('esac', `--help) echo "  --effort <level>  Effort level"; exit 0;; -p) read -r _; echo '${answer}'; exit 0;; esac`), { mode: 0o755 });
      return '';
    }
  };
  let o;
  try {
    o = await office(setup);
    const home = o.at();
    const queue = path.join(o.root, 'spawn-requests');
    const request = (id, more) => {
      fs.mkdirSync(queue, { recursive: true });
      fs.writeFileSync(path.join(queue, `${id}.tmp`), JSON.stringify({ objective: `Job ${id}`, cwd: path.join(home, 'office'), isolate: false, ...more }));
      fs.renameSync(path.join(queue, `${id}.tmp`), path.join(queue, `${id}.json`));
    };
    const filed = (id, sub) => fs.existsSync(path.join(queue, sub, `${id}.json`));
    const argsOf = (id) => { try { return fs.readFileSync(path.join(home, `args-worker-${id}`), 'utf8').split('\n'); } catch { return null; } };
    const inbox = () => ['', '.done'].flatMap((sub) => {
      const dir = path.join(o.root, 'agents', 'god', 'inbox', sub);
      return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    });
    const option = (label) => `[...document.querySelectorAll('[role=radio]')].find((b) => b.textContent.startsWith(${JSON.stringify(label)}))`;
    /** Press a tab of the bear's, and press the bear for as long as it isn't there: a window just opened may miss a click. */
    const bearsTab = (what, matches) => o.until(what, () => o.run(`(() => {
      const b = [...document.querySelectorAll('button, [role=tab]')].find((e) => (${matches})(e.textContent.trim().toLowerCase()));
      (b ?? document.querySelector('[data-strip-entry="god"] [role=button], [data-strip-entry="god"] > *'))?.click();
      return !!b;
    })()`));
    /** Open Ask Me, pick an option of the question about this job, and send it. */
    const answer = async (id, label) => {
      await bearsTab('the Ask Me tab', `(t) => t.startsWith(${JSON.stringify(text.commandCenter.tabs.human.toLowerCase())})`);
      await o.until('the question', () => o.run(`document.body.textContent.includes('Job ${id}') && !!${option(label)}`));
      await o.shot(`asked-${id}`);
      await o.run(`${option(label)}.click()`);
      await o.until('the answer button', () => o.press(text.askMe.answerWith.replace('{{choice}}', label)));
    };

    // Nothing is kept for the pig yet: it came from roster.json.
    const kept = () => { try { return JSON.parse(fs.readFileSync(o.at('user', 'data', 'agent-launches.json'), 'utf8')).agents; } catch { return []; } };
    assert.deepEqual(kept(), []);
    const click = (what, find) => o.until(what, () => o.run(`(() => { const b = ${find}; b?.click(); return !!b; })()`));
    const button = (name) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim().toLowerCase() === ${JSON.stringify(name)})`;
    await click('the pig', `document.querySelector('[data-strip-entry="pig"] [role=button], [data-strip-entry="pig"] > *')`);
    await click('its Edit button', `document.querySelector('[data-tip^=${JSON.stringify(text.editAgent.tip.split('{{')[0].trim())}]')?.closest('button')`);
    await click('a costly model', `[...document.querySelectorAll('button[title]')].find((b) => /fable/.test(b.title))`);
    await o.shot('edit');
    await click('Save', button(text.editAgent.save));
    const [pig] = await o.until("the pig's model to be kept", async () => kept().length && kept());
    assert.equal(pig.id, 'pig');
    assert.match(pig.command, /fable/);
    const rosterFile = path.join(home, 'office', 'roster.json');
    await o.until('the roster', async () => fs.readFileSync(rosterFile, 'utf8').includes('fable'));
    request('clone', { cloneOf: 'pig' });
    const cloned = await o.until('the clone', async () => argsOf('clone'));
    assert.equal(cloned[cloned.indexOf('--model') + 1], pig.model);
    // As an agent could do it. The window's next save would undo it, and one that came just before the app looked did
    // in CI: the temp then started on the pig's own model. A folder where a save writes first makes every save fail.
    const block = `${rosterFile}.tmp`;
    await o.until('the saves to be held back', async () => { fs.mkdirSync(block); return true; });
    const own = fs.readFileSync(rosterFile, 'utf8');
    const roster = JSON.parse(own);
    roster.agents.find((a) => a.id === 'pig').command = 'claude --model fable --effort xhigh';
    fs.writeFileSync(rosterFile, JSON.stringify(roster));
    assert.equal(await o.run(`window.cth.rosterWrite(${own}).then((r) => r.ok)`), false, 'a save got through');
    request('forged', { cloneOf: 'pig' });
    await o.until('the forged one to be asked about', async () => filed('forged', '.asking'));
    await answer('forged', "Don't start it");
    await o.until('the forged one to be refused', async () => filed('forged', '.failed'));
    assert.equal(argsOf('forged'), null);
    fs.writeFileSync(rosterFile, own);
    fs.rmdirSync(block);

    request('costly', { level: 'hard', why: 'two tries at normal failed' });
    request('plain', { level: 'routine' });
    await o.until('the ordinary temp', async () => argsOf('plain'));
    await o.until('the question to be filed', async () => filed('costly', '.asking'));
    assert.equal(argsOf('costly'), null, 'started without an answer');

    await o.close(true); // killed, as in a crash
    o = await office({ ...setup, workers: [], home });
    await sleep(3000);
    assert.equal(argsOf('costly'), null, 'started by a restart');

    await answer('costly', 'Use it for this job');
    const args = await o.until('the approved temp', async () => argsOf('costly'));
    assert.equal(args[args.indexOf('--model') + 1], 'opus');
    assert.equal(args[args.indexOf('--effort') + 1], 'xhigh');
    await o.until('its request to be filed', async () => filed('costly', '.done'));

    request('refused', { command: 'claude --model fable' });
    await answer('refused', "Don't start it");
    await o.until('the refusal', async () => filed('refused', '.failed'));
    await sleep(3000);
    assert.equal(argsOf('refused'), null);
    // What a stuck temp does, once `begun` says so. Its own start has to be over, or its message is taken for an older one's.
    const getsStuck = (id, runs) => {
      const done = JSON.stringify({ to: 'god', act: 'done', stuck: true, subject: `Stuck on ${id}`, body: `Tried twice as ${id}.`, runs });
      const outbox = path.join(o.root, 'agents', `worker-${id}`, 'outbox');
      fs.writeFileSync(path.join(home, `command-worker-${id}`), `#!/bin/sh\nwhile [ ! -f "$HOME/begun-${id}" ]; do sleep 0.2; done\nprintf '%s' '${done}' > "${outbox}/m.tmp" && mv "${outbox}/m.tmp" "${outbox}/m.json"\n`, { mode: 0o755 });
    };
    const begun = async (id) => {
      await o.until(`${id} to have started`, async () => o.log().includes(`[worker] spawned worker-${id} `));
      fs.writeFileSync(path.join(home, `begun-${id}`), '');
    };
    const job = () => { try { return JSON.parse(fs.readFileSync(o.at('user', 'data', 'levels.json'), 'utf8')).chains.find((c) => c.id === 'climb'); } catch { return undefined; } };
    getsStuck('climb', [12]);
    getsStuck('climb-a2', [14]);
    request('climb', { level: 'routine' });
    await begun('climb');
    await o.until('the first attempt to be stuck', async () => job()?.state === 'climbing');
    await o.close(true);
    assert.equal(argsOf('climb-a2'), null, 'the second attempt started before the first had ended');
    o = await office({ ...setup, workers: [], home });
    const second = await o.until('the second attempt', async () => argsOf('climb-a2'));
    assert.ok(!second.includes('haiku'), second.join(' '));
    await begun('climb-a2');
    await o.until('the third to be asked about', async () => filed('climb-a3', '.asking'));
    const brief = ['', '.done'].flatMap((sub) => {
      const dir = path.join(o.root, 'agents', 'worker-climb-a2', 'inbox', sub);
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).body) : [];
    }).join('\n');
    assert.match(brief, /\[EARLIER ATTEMPT\] routine, .*\nWhat it tried: Tried twice as climb\.\nRuns: 12\./);
    await sleep(3000);
    assert.equal(argsOf('climb-a3'), null, 'started without an answer');
    const notes = inbox().filter((m) => /Stuck on climb/.test(m.subject));
    assert.deepEqual(notes.map((m) => m.act), ['note', 'note']);
    await answer('climb', "Don't start it");
    const report = await o.until('the report', async () => inbox().find((m) => m.subject.startsWith('[temp not finished] climb')));
    assert.match(report.body, /1\. worker-climb: routine[\s\S]*2\. worker-climb-a2: normal[\s\S]*Cost: .*estimated at list price/);
    assert.equal(argsOf('climb-a3'), null);

    const told = inbox().filter((m) => /costly|refused/.test(m.subject + m.body)).map((m) => m.subject);
    assert.equal(told.length, 2, `the bear was told: ${told.join(' | ')}`);
    assert.deepEqual(o.errors, []);

    // ─── The screens ───
    const row = (id, more) => ({ id, workerId: `worker-${id}`, reqId: id, name: `Temp ${id}`, job: 'Run the suite and report what fails', baseBranch: 'main', hasSlack: false, spawnedAt: Date.now() - 90_000, endedAt: Date.now(), tokensUsed: 45_200, tokenCap: null, result: 'done', ok: true, worktree: null, ...more });
    const past = [
      row('seed-a2', { chain: 'seed', attempt: 2, level: 'normal', why: 'the first one could not find the race', model: 'opus', modelUsed: 'claude-opus-5-6', effort: 'xhigh', effortUsed: 'xhigh' }),
      row('seed', { chain: 'seed', attempt: 1, level: 'routine', model: 'haiku', stuck: true, ok: false, usd: 0.12, usdFrom: 'list-price' }),
      row('old', { model: 'opus', result: 'token-cap', ok: false })
    ];
    fs.appendFileSync(o.at('user', 'data', 'worker-history.jsonl'), past.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const config = () => JSON.parse(fs.readFileSync(o.at('user', 'data', 'config.json'), 'utf8'));
    /** Asked for until it's open: a window that is still being drawn doesn't hear it. */
    const settingsSection = (what, name) => o.until(what, () => o.run(`(() => { const b = ${button(name.toLowerCase())}; if (b) b.click(); else window.dispatchEvent(new CustomEvent('cth:open-settings')); return !!b; })()`));
    const openSettings = async (words_) => {
      await settingsSection('the budgets section', words_.settings.nav.autonomyBudgets);
      await o.until('the level table', () => o.run(`!!document.querySelector('[data-levels] [data-engine=claude] [data-model]')`));
      await o.run(`document.querySelector('[data-levels]').scrollIntoView()`);
    };
    const openTemps = async (words_) => {
      await bearsTab('the Temps tab', `(t) => t === ${JSON.stringify(words_.commandCenter.tabs.workers.toLowerCase())}`);
      await o.until('the finished temps', () => o.run(`!!document.querySelector('[data-finished-row="worker-old"]')`));
    };
    const picture = async (name) => {
      // After a restart or a reload the window is covered while the agents are restored.
      await o.until('the boot overlay to go', () => o.run(`!document.querySelector('[data-boot-overlay]')`));
      for (const theme of ['light', 'dark']) {
        await o.run(`document.documentElement.dataset.cthTheme = '${theme}'`);
        await sleep(500);
        await o.shot(`${name}-${theme}`);
      }
      await o.run(`document.documentElement.dataset.cthTheme = 'light'`);
    };
    const set = (selector, value) => o.run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('change', { bubbles: true })); return e.value; })()`);

    // A model saved under a name the list doesn't use, for one that's changed in its effort alone.
    await o.run(`window.cth.updateConfig({ levels: { allowed: 'normal', claude: { hard: { model: 'opus[1m]', effort: 'xhigh' } } } }).then(() => true)`);
    // Not at once, or the reload takes the answer to this with it.
    await o.run('(setTimeout(() => location.reload(), 100), true)');
    await o.until('the office picker', () => o.press(text.hivePicker.open));
    await openSettings(text);
    // Every picker is a plain select, reached by the keyboard, with a name for a screen reader.
    assert.ok(await o.run(`[...document.querySelectorAll('[data-levels] select')].every((e) => e.tabIndex >= 0 && (e.getAttribute('aria-label') || e.closest('label')))`));
    assert.equal(await set('[data-engine=claude] [data-level=routine] [data-model]', 'opus'), 'opus');
    await set('[data-engine=claude] [data-level=routine] [data-effort]', 'low');
    assert.equal(await set('[data-engine=claude] [data-level=hard] [data-effort]', 'low'), 'low');
    await click('Save', button(text.settings.save.toLowerCase()));
    await o.until('the level to be saved', async () => config().levels?.claude?.routine?.model === 'opus');
    assert.deepEqual(config().levels.claude.routine, { model: 'opus', effort: 'low' });
    assert.deepEqual(config().levels.claude.hard, { model: 'opus[1m]', effort: 'low' });
    await picture('settings');
    await click('Close', button(text.settings.close.toLowerCase()));
    request('running', { level: 'routine', why: 'only runs the suite' });
    await o.until('the running temp', async () => argsOf('running'));
    await openTemps(text);
    await o.until('its level line', () => o.run(`[...document.querySelectorAll('[data-level-lines]')].some((e) => e.textContent.includes(${JSON.stringify(text.levels.name.routine)}) && e.textContent.includes('only runs the suite'))`));
    const finished = await o.run(`document.querySelector('[data-finished]').textContent`);
    assert.ok(finished.includes(text.levels.finished.priceUnknown) && finished.includes('$0.12'), finished);
    assert.match(finished, /at least \$0\.12, one attempt’s price unknown/);
    const show = (what) => o.run(`document.querySelector(${JSON.stringify(what)})?.scrollIntoView()`);
    await picture('temps');
    await show('[data-finished]');
    await picture('finished');

    await o.close(true);
    const saved = o.at('user', 'data', 'config.json');
    fs.writeFileSync(saved, JSON.stringify({ ...config(), language: 'ja' }));
    o = await office({ ...setup, code: 'ja', workers: [], home });
    // The drafts lack much of the app, and show a key for what they lack. They're picked in Settings.
    let shown = words('ja');
    for (const code of ['ja', 'de', 'ar']) {
      if (code !== 'ja') {
        await settingsSection('the general section', shown.settings.nav.general);
        await o.until('the language picker', () => o.run(`!!document.querySelector('select option[value=${code}]')`));
        await set(`select[aria-label=${JSON.stringify(shown.settings.general.language)}]`, code);
        const theirs = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'app.json'), 'utf8'));
        shown = {
          levels: theirs.levels,
          settings: { nav: theirs.settings.nav, close: theirs.settings.close, general: { language: theirs.settings.general?.language ?? 'settings.general.language' } },
          commandCenter: { tabs: { workers: theirs.commandCenter?.tabs?.workers ?? 'commandCenter.tabs.workers' } }
        };
        await click('Close', `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(shown.settings.close)})`);
      }
      await openSettings(shown);
      await picture(`${code}-settings`);
      await click('Close', `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(shown.settings.close)})`);
      await openTemps(shown);
      await show('[data-finished]');
      await picture(`${code}-finished`);
    }
    assert.deepEqual(o.errors, []);
    console.log(`Asked, answered, and started with: ${args.slice(0, 4).join(' ')}. Stuck twice, over a restart, and the third asked first.`);
  } catch (error) {
    await o?.shot('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${o?.log().slice(-1500)}`);
    process.exitCode = 1;
  }
  await o?.close();
  process.exit();
})();
