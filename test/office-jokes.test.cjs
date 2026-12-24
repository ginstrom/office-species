'use strict';
// When each of the office's jokes turns up, and when it doesn't (design, section 4).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { Audit } = loadTs('src/shared/sound.ts');
const { CONSULTANTS } = loadTs('src/shared/species.ts');
const { SIGNS, checkLocale } = loadTs('src/shared/locales.ts');
const { applyLocale, consultantLines, sign } = loadTs('src/shared/language.ts');
const { Idleness, moveDesk, IDLE_BEFORE_MOVING_MS, whoToAudit, besideDesk, mondayMatters } = loadTs('src/renderer/src/scene/office/jokePlans.ts');
const read = (code, file) => JSON.parse(fs.readFileSync(path.join(__dirname, '../src/locales', code, file), 'utf8'));

test('a desk goes downstairs after hours of nothing, and comes back up with work', () => {
  const idle = new Idleness();
  assert.equal(idle.see('w', 'idle', 0), 0);
  assert.equal(idle.see('w', 'success', IDLE_BEFORE_MOVING_MS), IDLE_BEFORE_MOVING_MS);
  assert.equal(idle.see('w', 'working', IDLE_BEFORE_MOVING_MS + 1), 0);
  assert.equal(idle.see('w', 'idle', IDLE_BEFORE_MOVING_MS + 2), 0, 'the clock starts again');
  assert.equal(moveDesk('gibbon', false, 'idle', IDLE_BEFORE_MOVING_MS - 1), null);
  assert.equal(moveDesk('gibbon', false, 'idle', IDLE_BEFORE_MOVING_MS), 'down');
  assert.equal(moveDesk('gibbon', true, 'idle', 9 * IDLE_BEFORE_MOVING_MS), null);
  assert.equal(moveDesk('gibbon', true, 'working', 0), 'up');
  // The pig is where he is.
  assert.equal(moveDesk('pig', true, 'working', 0), null);
  assert.equal(moveDesk('pig', false, 'idle', 9 * IDLE_BEFORE_MOVING_MS), null);
});

test('the Bobs answer each other, in both languages', () => {
  for (const code of ['ja', 'en']) {
    const flavor = read(code, 'flavor.json');
    applyLocale(read(code, 'locale.json'), flavor);
    const texts = (id, place) => flavor.chatter[id][place].map((l) => l.text ?? l);
    for (const place of ['audit', 'stop']) for (let i = 0; i < 6; i++) {
      const [a, b] = consultantLines(place, i / 6);
      assert.equal(texts(CONSULTANTS[0], place).indexOf(a), texts(CONSULTANTS[1], place).indexOf(b), `${code} ${a} / ${b}`);
    }
  }
  const lopsided = read('ja', 'flavor.json');
  lopsided.chatter['bobcat-b'].audit.pop();
  const app = read('en', 'app.json');
  assert.match(checkLocale('ja', { info: read('ja', 'locale.json'), app: read('ja', 'app.json'), flavor: lopsided }, app, []).errors.join(), /Bobs speak in pairs/);
});

test('a language with no joke for a sign shows none, and never another language\'s', () => {
  applyLocale(read('ja', 'locale.json'), read('ja', 'flavor.json'));
  for (const id of SIGNS) assert.ok(sign(id), id);
  assert.match(sign('badges', { count: 12 }), /12/);
  applyLocale(read('en', 'locale.json'), {});
  for (const id of SIGNS) assert.equal(sign(id), undefined);
});

test('the audit music stops when the one being audited has gone', () => {
  const audit = new Audit();
  audit.see('w', 'stopped');
  assert.equal(audit.on, true);
  audit.keep(new Set(['w', 'x']));
  assert.equal(audit.on, true);
  audit.keep(new Set(['x']));
  assert.equal(audit.on, false);
});

test('the Bobs go to whoever is worst, and stay put otherwise', () => {
  const levels = new Map([['a', 'steering'], ['b', 'steering']]);
  assert.equal(whoToAudit(new Map(), 'a'), null);
  assert.equal(whoToAudit(levels, null), 'a');
  assert.equal(whoToAudit(levels, 'b'), 'b');
  assert.equal(whoToAudit(levels.set('a', 'stopped'), 'b'), 'a');
  const [left, right] = besideDesk({ x: 5, y: 5 }, (x, y) => y >= 5);
  assert.deepEqual([left, right], [{ x: 4, y: 6 }, { x: 6, y: 6 }]);
  assert.equal(besideDesk({ x: 5, y: 5 }, () => false), null);
});

test('Monday matters on a Monday, and when something is due on one', () => {
  assert.equal(mondayMatters([], 1), true);
  assert.equal(mondayMatters([], 4), false);
  assert.equal(mondayMatters([{ enabled: true, weekly: { days: [1, 3] } }], 4), true);
  assert.equal(mondayMatters([{ enabled: false, weekly: { days: [1] } }, { enabled: true }], 4), false);
});

test('he goes round every desk, and says it at the last', () => {
  const { Rounds } = loadTs('src/renderer/src/scene/office/Rounds.ts');
  const did = [];
  let arrive;
  const bear = { walkToAndThen: (at, then) => { did.push(`to ${at.x}`); arrive = then; }, act: () => did.push('memo'), mutter: (l) => did.push(l), sitAtDesk: () => did.push('home') };
  const rounds = new Rounds({ bear: () => bear, deskOf: (id) => ({ pig: { x: 5, y: 5 }, frog: { x: 15, y: 5 } })[id] ?? null, free: () => true, still: () => false });
  rounds.visit('pig', 'please');
  rounds.visit('frog');
  assert.equal(rounds.out, true);
  for (let t = 0; t < 10; t++) { arrive?.(); arrive = null; rounds.update(1); }
  assert.deepEqual(did, ['to 4', 'memo', 'to 14', 'memo', 'please', 'home']);
  assert.equal(rounds.out, false);
});
