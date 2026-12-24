'use strict';
// Everyone who can be hired takes a piece of work and finishes it, and the Bobs
// come round, in the real app with no live agent.
//
//   npm run build && node tools/demo-cast.cjs            in Japanese
//   node tools/demo-cast.cjs en                          in English
//   node tools/demo-cast.cjs ja --still                  with motion reduced
//
// Fails if somebody has no picture or no line, if a cut-in names the wrong animal, or if the Bobs come for no reason or
// won't leave. The pictures go in out/cast: look at them, since a test can't tell if it's funny.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep } = require('./app-driver.cjs');
const { office, notices } = require('./demo-office.cjs');
const loadTs = require('../test/load-ts.cjs');

const { SPECIES, ORCHESTRATOR } = loadTs('src/shared/species.ts');
const options = process.argv.slice(2);
const code = options.find((o) => !o.startsWith('--')) ?? 'ja';
const still = options.includes('--still');
const OUT = path.join(ROOT, 'out', 'cast', still ? `${code}-still` : code);
const flavor = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8'));
const textOf = (l) => l.text ?? l;
const WORK = {
  ja: { gibbon: '月曜の予定を立てる', pig: '備品を数える', shark: '印刷の設定を直す', colt: '名簿を直す', kangaroo: '来客の案内を書く', frog: '問い合わせに答える', donkey: '壁の修理を見積もる' },
  en: { gibbon: 'Plan Monday', pig: 'Count the staplers', shark: 'Fix the print settings', colt: 'Correct the staff list', kangaroo: 'Write the visitor guide', frog: 'Answer the ticket', donkey: 'Quote for the wall' }
}[code];
const workers = SPECIES.filter((s) => s !== ORCHESTRATOR);
const spoken = [];

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const o = await office({ code, out: OUT, still, workers, watch: notices, config: { sound: { on: false } } });
  try {
    await o.run(`(() => { window.cards = []; const seen = new WeakSet(); setInterval(() => { for (const e of document.querySelectorAll('.cth-cutin')) if (!seen.has(e) && e.querySelector('canvas[height="34"]')) { seen.add(e); window.cards.push({ kind: e.dataset.kind, who: e.querySelector('.cth-cutin-who').textContent, line: e.querySelector('.cth-cutin-line')?.textContent }); } }, 50); })()`);
    /** Three at once is as many as fit, so they go in threes. */
    const act = async (kind, ids, start) => {
      const before = await o.run('window.cards.length');
      for (const id of ids) await start(id);
      const cards = await o.until(`${ids} to ${kind}`, async () => { const all = await o.run('window.cards'); return all.length >= before + ids.length && all.slice(before); });
      await sleep(900);
      await o.shot(`${kind}-${ids.join('-')}`);
      for (const id of ids) {
        const card = cards.find((c) => c.kind === kind && c.who === flavor.cast[id].name);
        assert.ok(card, `${id} didn't ${kind}`);
        assert.ok(flavor.work[id][kind].map(textOf).includes(card.line), `${id} said "${card.line}"`);
        spoken.push(`${card.who}: ${card.line}`);
      }
      await o.until('the cut-ins to go', async () => !(await o.run("!!document.querySelector('.cth-cutin')")));
    };
    await sleep(2500);
    await o.hook('god', 'UserPromptSubmit', { prompt: code === 'ja' ? '月曜までに全部' : 'All of it, by Monday' });
    for (const id of workers) o.mail('god', { to: id, act: 'request', subject: WORK[id], job: 'job-1' });
    await o.reaches('job-1', 'assigned', workers.length);
    await sleep(3500);
    const groups = [workers.slice(0, 3), workers.slice(3, 6), workers.slice(6)];
    for (const g of groups) await act('pickup', g, (id) => o.wake(id));
    await sleep(6000);
    await o.shot('at-their-desks');
    for (const g of groups) await act('finish', g, (id) => o.mail(id, { to: 'god', act: 'done', subject: WORK[id] }));

    const breaker = (agentId, level) => fs.writeFileSync(o.at('notice.json'), JSON.stringify(['control:breakerState', { agentId, level, reason: 'demo', ts: Date.now() }]));
    breaker('colt', 'steering');
    await sleep(still ? 1500 : 9000);
    await o.shot('bobs-ask');
    await sleep(3000);
    await o.shot('bobs-agree');
    breaker('colt', 'stopped');
    await sleep(1200);
    await o.shot('bobs-stop');
    breaker('colt', 'healthy');
    await sleep(still ? 1500 : 9000);
    await o.shot('bobs-gone');
    console.log(`${code}${still ? ' still' : ''}: ${workers.length} animals took and finished work\n  ${spoken.join('\n  ')}\n${OUT}`);
  } finally { await o.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
