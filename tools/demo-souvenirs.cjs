'use strict';
// The stamps and the shelf, from an empty office to a full shelf, in the real app
// with no live agent.
//
//   npm run build && node tools/demo-souvenirs.cjs       in Japanese
//   node tools/demo-souvenirs.cjs en                     in English
//   node tools/demo-souvenirs.cjs ja --still             with motion reduced
//
// Fails if a job is counted twice, a restart changes the count, clicking the shelf
// explains nothing, or hiding it all gets in the way of a job. The pictures go in
// out/souvenirs.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sleep, words } = require('./app-driver.cjs');
const { office } = require('./demo-office.cjs');
const loadTs = require('../test/load-ts.cjs');

const { SOUVENIRS } = loadTs('src/shared/souvenirs.ts');
const { OFFICE_FLOOR } = loadTs('src/renderer/src/scene/office/framing.ts');
const options = process.argv.slice(2);
const code = options.find((o) => !o.startsWith('--')) ?? 'ja';
const still = options.includes('--still');
const text = words(code);
const flavor = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8'));
const lineOf = (who, place) => { const [l] = flavor.chatter[who][place]; return l.text ?? l; };
const OUT = path.join(ROOT, 'out', 'souvenirs', still ? `${code}-still` : code);
const JOBS = code === 'ja' ? ['週報をまとめて', '名刺を発注して', '会議室を予約して', '請求書を送って'] : ['Write up the week', 'Order the business cards', 'Book the meeting room', 'Send the invoice'];
const setup = { code, out: OUT, still, workers: ['pig', 'frog', 'kangaroo'], config: { sound: { on: false } } };

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let o = await office(setup);
  const read = (selector) => o.run(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const stamps = () => o.run(`Number(document.querySelector('.cth-ledger')?.dataset.stamps ?? 0)`);
  const next = (n) => text.souvenirs[n === 1 ? 'next_one' : 'next_other'].replace('{{count}}', n);
  /** The bear does it himself, says so twice, and you skip the show. */
  const deliver = async (id, title) => {
    await o.hook('god', 'UserPromptSubmit', { prompt: title });
    for (let i = 0; i < 2; i++) o.mail('god', { to: 'human', act: 'done', job: id, subject: 'OK' });
    await o.hook('god', 'Stop');
    await o.reaches(id, 'delivered');
    await o.until(`${id}'s card`, async () => { await o.press(text.jobs.skip); return o.run(`document.querySelector('.cth-results')?.dataset.results === '${id}'`); });
    await sleep(1100);
  };
  /** A real click, on one of the four places on the shelf. */
  const click = async (place) => {
    const spot = { x: (25 + (place % 2)) * 16 + 8, y: (11 + Math.floor(place / 2)) * 16 + 8 };
    const at = await o.run(`(() => {
      const art = ${JSON.stringify(OFFICE_FLOOR)}, spot = ${JSON.stringify(spot)};
      const r = [...document.querySelectorAll('canvas')].find((c) => c.width > 200 && c.height > 100 && !c.closest('.xterm')).getBoundingClientRect();
      const s = Math.min(r.width / art.w, r.height / art.h);
      return { x: r.x + (r.width - art.w * s) / 2 + (spot.x - art.x) * s, y: r.y + (r.height - art.h * s) / 2 + (spot.y - art.y) * s };
    })()`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await o.send('Input.dispatchMouseEvent', { type, ...at, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
    await sleep(400);
  };
  /** An animal walking past takes a click meant for the shelf behind it, so click again, as a person would. */
  const opens = (place, what) => o.until(`${what}'s note`, async () => {
    await click(place);
    return o.run(`document.querySelector('.cth-souvenir')?.dataset.souvenir === '${what}'`);
  });
  const explains = async (place, what, who, line) => {
    await opens(place, what);
    const note = await read('.cth-souvenir');
    for (const wanted of [flavor.cast[who].name, line]) assert.ok(note.includes(wanted), `${what} doesn't say ${wanted}: ${note}`);
  };
  try {
    await sleep(2500);
    await explains(0, 'shelf', 'bear', lineOf('bear', 'shelf'));
    assert.ok((await read('.cth-souvenir')).includes(next(2)));
    await o.shot('an-empty-shelf');
    await o.run(`document.querySelector('.cth-souvenir-close').click()`);

    await deliver('job-1', JOBS[0]);
    assert.equal(await stamps(), 1);
    assert.ok((await read('.cth-ledger')).includes(next(1)));
    await o.shot('first-stamp');
    await o.run(`document.querySelector('.cth-results header button').click()`);
    await sleep(15_500); // or the next one gets no finale
    // The count may only move once the finale is over, and never back.
    await opens(0, 'shelf');
    await o.run(`(() => { const p = () => document.querySelector('.cth-souvenir-next')?.textContent; window.counts = [p()]; new MutationObserver(() => { const now = p(); if (now && now !== window.counts.at(-1)) window.counts.push(now, !!document.querySelector('.cth-finale')); }).observe(document.body, { childList: true, subtree: true, characterData: true }); })()`);
    await deliver('job-2', JOBS[1]);
    assert.equal(await stamps(), 2);
    assert.deepEqual(await o.run('window.counts'), [next(1), next(2), false], 'the shelf gave away the finale');
    await o.run(`document.querySelector('.cth-souvenir-close').click()`);
    assert.ok((await read('.cth-ledger')).includes(text.souvenirs.arrived.replace('{{what}}', flavor.souvenirs.carving)));
    await o.shot('something-turns-up');
    await o.press(text.souvenirs.look);
    await sleep(400);
    assert.ok((await read('.cth-souvenir')).includes(lineOf('bear', 'souvenir')));
    await o.shot('somebody-explains');
    assert.deepEqual(o.errors, []);

    // A week or so later. The count is the office's own, and a restart keeps it.
    const home = o.at();
    await o.close(true);
    const file = path.join(home, 'office', 'hive', 'jobs.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.stamps, 2, 'a job was counted twice');
    fs.writeFileSync(file, JSON.stringify({ ...saved, stamps: 9 }));
    o = await office({ ...setup, home });
    await sleep(2500);
    assert.equal(await o.run(`window.cth.jobsSince().then((j) => j.stamps)`), 9);
    await deliver('job-3', JOBS[2]);
    assert.ok((await read('.cth-ledger')).includes(text.souvenirs.full_other.replace('{{count}}', 10)));
    await o.shot('a-full-shelf');
    for (const [place, { id, who }] of SOUVENIRS.entries()) await explains(place, id, who, lineOf(who, 'souvenir'));
    await o.shot('the-last-one');

    // Hidden, a job goes as it always did.
    await o.press(text.souvenirs.hide);
    await o.until('it all to go', async () => !(await read('.cth-souvenir')) && !(await read('.cth-ledger')));
    await click(0);
    assert.equal(await read('.cth-souvenir'), null, 'the hidden shelf still talks');
    await o.run(`document.querySelector('.cth-results header button').click()`);
    await o.hook('god', 'UserPromptSubmit', { prompt: JOBS[3] });
    o.mail('god', { to: 'pig', act: 'request', subject: JOBS[3], job: 'job-4' });
    await o.reaches('job-4', 'assigned');
    await o.wake('pig');
    await o.reaches('job-4', 'taken');
    o.mail('pig', { to: 'god', act: 'done', subject: 'OK' });
    await o.reaches('job-4', 'finished');
    o.mail('god', { to: 'human', act: 'done', job: 'job-4', subject: 'OK' });
    await o.until('the card', () => o.run(`document.querySelector('.cth-results')?.dataset.results === 'job-4'`));
    assert.equal(await read('.cth-ledger'), null);
    await o.shot('hidden');
    assert.deepEqual(o.errors, []);
    console.log(`From an empty shelf to a full one (${path.basename(OUT)}). Pictures: ${OUT}`);
  } catch (error) {
    await o.shot('failed').catch(() => {});
    console.error(`${error.stack}\n--- app log ---\n${o.log().slice(-1200)}`);
    process.exitCode = 1;
  }
  await o.close();
  process.exit();
})();
