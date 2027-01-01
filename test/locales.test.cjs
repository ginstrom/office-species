'use strict';
// Languages are folders in src/locales. These tests cover finding them, checking
// them, and the text that reaches people from main.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { checkCode, checkLocales, hardcodedText, keyProblems } = require('../tools/check-locales.cjs');
const { promptFiles } = require('../build/permission-prompts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const app = (code) => JSON.parse(read(`src/locales/${code}/app.json`));
const locales = loadTs('src/shared/locales.ts');
const { cutBubble, mayBreakBetween } = loadTs('src/shared/bubble.ts');

const leaves = (node, prefix = '') => (node && typeof node === 'object'
  ? Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k)) : [[prefix, node]]);

test('supported languages are complete, and no language has broken text', () => {
  const all = checkLocales();
  for (const [code, { problems }] of Object.entries(all)) assert.deepEqual(problems, [], code);
  assert.equal(all[locales.DEFAULT_LANGUAGE].status, 'supported', 'a new install opens in a finished language');
});

test('no text is written in the code, and every key has English', () => {
  assert.deepEqual(checkCode(), []);
});

test('the check sees text written in the code', () => {
  const found = (code) => hardcodedText('src/renderer/src/components/X.tsx', code).length;
  assert.equal(found('const X = () => <button title="Close it">Save</button>;'), 2);
  assert.equal(found("const X = () => <p>{busy ? 'Saving now' : t('a.b')}</p>;"), 1);
  assert.equal(found("const X = () => <p className=\"big box\">{t('a.b')}</p>;"), 0);
  const keys = (code) => keyProblems('x.tsx', code, (key) => key === 'a.b', (start) => start === 'a.').length;
  assert.equal(keys("t('a.b')"), 0);
  assert.equal(keys("t('a.c')"), 1);
  assert.equal(keys("t('a.b', 'English here')"), 1);
  assert.equal(keys("const KEYS = { x: 'a.c' };"), 1);
});

test('the phone app is read as the window is', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'locales-phone-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  require('node:child_process').execFileSync('git', ['init', '-q', repo]);
  fs.mkdirSync(path.join(repo, 'src/locales/en'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src/phone'));
  fs.writeFileSync(path.join(repo, 'src/locales/en/app.json'), '{"a":{"b":"B"}}');
  fs.writeFileSync(path.join(repo, 'src/phone/X.tsx'), "const X = () => <p title={t('a.c')}>Written here</p>;");
  assert.deepEqual(checkCode(repo), ['src/phone/X.tsx:1 no English for a.c', 'src/phone/X.tsx:1 is hardcoded: Written here']);
});

test('the code both phone apps share is read as the phone app is', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'locales-shared-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  require('node:child_process').execFileSync('git', ['init', '-q', repo]);
  fs.mkdirSync(path.join(repo, 'src/locales/en'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src/shared/phoneClient'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src/locales/en/app.json'), '{"a":{"b":"B"}}');
  fs.writeFileSync(path.join(repo, 'src/shared/phoneClient/x.ts'), "const KEYS = { x: 'a.c' };\nconst said = 'Written in the code';");
  assert.deepEqual(checkCode(repo), ['src/shared/phoneClient/x.ts:1 no English for a.c', 'src/shared/phoneClient/x.ts:2 is hardcoded: Written in the code']);
});

test('a new folder is a new language, with no change to the code', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locales-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const code of ['en', 'ja']) fs.cpSync(path.join(ROOT, 'src/locales', code), path.join(dir, code), { recursive: true });
  const add = (info, text, flavor) => {
    fs.mkdirSync(path.join(dir, 'xx'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'xx/locale.json'), JSON.stringify({ code: 'xx', label: 'Test', english: 'Test', dir: 'ltr', ...info }));
    fs.writeFileSync(path.join(dir, 'xx/app.json'), JSON.stringify(text));
    fs.writeFileSync(path.join(dir, 'xx/flavor.json'), JSON.stringify(flavor));
    return checkLocales(dir).xx;
  };
  const whole = JSON.parse(read('src/locales/ja/flavor.json'));
  assert.deepEqual(add({ status: 'supported' }, app('en'), whole).problems, []);
  const { [Object.keys(app('en'))[0]]: _, ...short } = app('en');
  assert.ok(add({ status: 'supported' }, short, whole).problems.length > 0, 'a supported language has every key');
  assert.deepEqual(add({ status: 'draft' }, short, {}).problems, [], 'a draft may have gaps');
  const wrong = app('en');
  wrong.common.next += ' {{nobody}}';
  assert.ok(add({ status: 'draft' }, wrong, {}).problems.some((p) => p.includes('nobody')), 'a wrong placeholder fails even in a draft');
  // The window and main find it by its path, and the picker shows it.
  assert.equal(locales.codeOfPath('../../../locales/xx/app.json'), 'xx');
  for (const file of ['src/renderer/src/i18n/index.ts', 'src/main/localeFiles.ts']) {
    assert.match(read(file), /import\.meta\.glob/, file);
    for (const code of fs.readdirSync(path.join(ROOT, 'src/locales'))) assert.doesNotMatch(read(file), new RegExp(`['"]${code}['"]`), `${file} names ${code}`);
  }
});

test('a release offers Japanese and English', () => {
  const infos = fs.readdirSync(path.join(ROOT, 'src/locales')).map((code) => JSON.parse(read(`src/locales/${code}/locale.json`)));
  assert.deepEqual(locales.offeredLocales(infos, false).map((l) => l.code), ['ja', 'en']);
});

test('a default prompt is shown in the language in use and stored in English', () => {
  const { shown, stored } = loadTs('src/renderer/src/i18n/defaults.ts');
  const { DEFAULT_RESPONSE_STYLE, RESPONSE_STYLE_MAX } = loadTs('src/shared/responseStyle.ts');
  const { DEFAULT_COMPACTION_FOCUS, DEFAULT_WEBHOOK_SCHEMA } = loadTs('src/shared/triggers.ts');
  const { HEARTBEAT_BODY, HEARTBEAT_LABEL } = loadTs('src/shared/heartbeat.ts');
  for (const code of ['en', 'ja']) {
    const t = (key) => key.split('.').reduce((node, part) => node[part], app(code));
    for (const text of [DEFAULT_RESPONSE_STYLE, DEFAULT_COMPACTION_FOCUS, HEARTBEAT_BODY, HEARTBEAT_LABEL, DEFAULT_WEBHOOK_SCHEMA]) {
      assert.equal(stored(shown(text, t), t), text, code);
      if (code === 'ja') assert.match(shown(text, t), /[ぁ-んァ-ヶ]/);
      else if (text !== DEFAULT_WEBHOOK_SCHEMA) assert.equal(shown(text, t), text, 'the English shown is the English sent');
    }
    assert.ok(shown(DEFAULT_RESPONSE_STYLE, t).length <= RESPONSE_STYLE_MAX);
    assert.equal(shown('my own words', t), 'my own words');
    assert.equal(stored('わたしの言葉', t), 'わたしの言葉');
  }
});

test('drafts are offered in development only', () => {
  const infos = [{ code: 'fr', label: 'Français', status: 'draft' }, { code: 'ja', label: '日本語', status: 'supported' }];
  assert.deepEqual(locales.offeredLocales(infos, false).map((l) => l.code), ['ja']);
  assert.deepEqual(locales.offeredLocales(infos, true).map((l) => l.code), ['ja', 'fr', locales.PSEUDO_LANGUAGE]);
});

test('the pseudo-locale keeps placeholders and markup', () => {
  assert.equal(locales.pseudo('Save {{count}} <b>now</b>').replace(/～+/, ''), '［Śàvé {{count}} <b>ñöŵ</b>］');
  const vars = (s) => String(s).match(/\{\{[^}]*\}\}/g) ?? [];
  const plain = new Map(leaves(app('en')));
  for (const [key, text] of leaves(locales.pseudoTree(app('en')))) assert.deepEqual(vars(text), vars(plain.get(key)), key);
});

test("messages written in the code are still worded the way native.known expects", () => {
  const source = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).filter((f) => /^(main|core|shared|renderer)\/.*\.tsx?$/.test(f)).map((f) => read(`src/${f}`)).join('\n')
    // A message is often split over lines, and holds values.
    .replace(/['"`]\s*\+\s*\n?\s*['"`]/g, '').replace(/\\(['"`])/g, '$1');
  const plural = /\$\{\w+ === 1 \? '' : 's'\}/g;
  const catalog = read('src/shared/modelCatalog.json');
  const said = catalog + source.replace(plural, '') + source.replace(plural, 's');
  const composed = ['ghMissing', 'codexWaits', 'codexWaitsMany']; // Node's own words, and one made from parts
  const gone = Object.entries(app('en').native.known).filter(([key]) => !composed.includes(key))
    .flatMap(([key, text]) => text.split(/\{\{\w+\}\}/).filter((part) => part.trim().length > 3 && !said.includes(part.trim())).map((part) => `${key}: ${part.trim()}`));
  assert.deepEqual(gone, [], 'nothing in the code says these now');
  const { knownText } = loadTs('src/shared/knownText.ts');
  assert.equal(knownText('something from the system', () => 'x'), 'something from the system');
});

test('every item in a catalog has its description', () => {
  const en = app('en');
  assert.deepEqual(loadTs('src/shared/mcpCatalog.ts').MCP_CATALOG.map((m) => m.id).filter((id) => !en.mcpCatalog[id]), []);
  assert.deepEqual(loadTs('src/shared/toolCatalog.ts').toolCatalog().filter((x) => x.kind !== 'engine' && !en.setupTool[x.id]?.why).map((x) => x.id), []);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'resources/skills')).filter((id) => fs.existsSync(path.join(ROOT, 'resources/skills', id, 'SKILL.md')) && !en.skillsTab.bundled[id]), []);
});

test('the language in use decides the names, the small talk and what agents write in', (t) => {
  const language = loadTs('src/shared/language.ts');
  const info = (code) => JSON.parse(read(`src/locales/${code}/locale.json`));
  const use = (code) => language.applyLocale(info(code), JSON.parse(read(`src/locales/${code}/flavor.json`)), app(code).native);
  t.after(() => use('en'));
  const { renderResponseStyle } = loadTs('src/shared/responseStyle.ts');
  use('ja');
  assert.match(renderResponseStyle(undefined), /Write to the user in Japanese\./);
  assert.match(language.castName('bear'), /[ぁ-んァ-ヶ一-龠]/);
  assert.match(language.chatterLine('gibbon', 'any', 0), /[ぁ-んァ-ヶ一-龠]/);
  assert.match(language.nativeText('native.notify.attention'), /[ぁ-んァ-ヶ一-龠]/);
  // Back again. An agent that was writing Japanese has to be told.
  use('en');
  assert.match(renderResponseStyle(undefined), /Write to the user in English\./);
  // Nothing written: no other language's joke, name or sentence.
  language.applyLocale({ code: 'xx', english: 'Test' }, undefined, undefined);
  assert.equal(language.chatterLine('gibbon', 'any', 0), undefined);
  assert.equal(language.castName('bear'), 'bear');
  assert.equal(language.nativeText('native.quit'), 'native.quit');
});

test('bubbles are cut by width, and lines break where Japanese allows', () => {
  assert.equal(cutBubble('短い', 4), '短い');
  assert.equal(cutBubble('あいうえお', 6), 'あいう…');
  assert.equal(cutBubble('あい「うえ', 6), 'あい…', 'no opening bracket left hanging');
  const run = 'テストをnpm testで実行、完了。';
  assert.ok(mayBreakBetween('ト', 'を', run));
  assert.ok(!mayBreakBetween('行', '、', run), 'no line starts with 、');
  assert.ok(!mayBreakBetween('n', 'p', run), 'a Latin word stays whole');
  assert.ok(mayBreakBetween('a', 'b', '/a/long/path'), 'a run of only Latin may break');
});

test("macOS shows its permission prompts in the computer's language", () => {
  const files = Object.fromEntries(promptFiles());
  assert.match(files['ja.lproj'], /^NSMicrophoneUsageDescription = ".*[ぁ-んァ-ヶ].*";$/m);
  const builder = read('electron-builder.yml');
  for (const key of files['ja.lproj'].match(/^\w+/gm)) assert.ok(builder.includes(key), `${key} isn't in electron-builder.yml`);
});

test('Enter and Escape reach nothing while a kanji conversion is open', (t) => {
  let listener;
  const had = { window: global.window, Element: global.Element };
  global.Element = class { constructor(inside) { this.inside = inside; } closest() { return this.inside; } };
  global.window = { addEventListener: (type, handler, capture) => { assert.deepEqual([type, capture], ['keydown', true]); listener = handler; } };
  t.after(() => Object.assign(global, had));
  loadTs('src/renderer/src/imeGuard.ts');
  const stopped = (event, inside = null) => {
    let is = false;
    listener({ target: new global.Element(inside), stopImmediatePropagation: () => { is = true; }, ...event });
    return is;
  };
  assert.ok(stopped({ key: 'Enter', keyCode: 229, isComposing: true }));
  assert.ok(stopped({ key: 'Escape', keyCode: 27, isComposing: true }));
  assert.ok(!stopped({ key: 'Enter', keyCode: 13, isComposing: false }), 'the next Enter works');
  assert.ok(!stopped({ key: 'Enter', keyCode: 229, isComposing: true }, 'xterm'), 'the terminal does its own');
  const main = read('src/renderer/src/main.tsx');
  assert.ok(main.indexOf("import './imeGuard'") === main.indexOf('import '), 'first, or a box could hear the key before it');
});

test('a weekly schedule is in the language in use', () => {
  const { weekdayNames, weeklyWords } = loadTs('src/renderer/src/i18n/time.ts');
  const words = (code, schedule) => weeklyWords(schedule, (key, vars) => key.split('.').reduce((node, part) => node[part], app(code)).replace(/\{\{(\w+)\}\}/g, (_, name) => vars[name]), code);
  const mondayThursday = { days: [1, 4], minute: 870 };
  assert.equal(words('en', mondayThursday), 'Mon, Thu at 14:30');
  assert.equal(words('ja', mondayThursday), '月、木 14:30');
  assert.equal(words('en', { days: [1, 2, 3, 4, 5], minute: 540, zone: 'Asia/Tokyo' }), 'weekdays at 09:00 (Asia/Tokyo)');
  assert.equal(words('ja', { days: [0, 6], minute: 540 }), '土日 09:00');
  assert.equal(weekdayNames('ja', 'narrow').join(''), '日月火水木金土');
  assert.equal(weekdayNames('en', 'long')[0], 'Sunday');
});

test('a session is called after the agent, or its id when the name has no Latin letters', () => {
  const { sessionLabel } = loadTs('src/shared/sessionLabel.ts');
  assert.equal(sessionLabel('Peter Gibbon', 'gibbon-1a2b'), 'Peter-Gibbon');
  assert.equal(sessionLabel('ランバーグマ', 'god'), 'god');
  assert.equal(sessionLabel('クマ2', 'bear-1a2b'), 'bear-1a2b');
  assert.equal(sessionLabel(undefined, 'god'), 'god');
});

test('every status badge has its words in the locale files', () => {
  const table = read('src/renderer/src/components/PixelBadge.tsx').match(/labelKeyByStatus[^{]*\{([\s\S]*?)\n\};/)[1];
  const keys = [...table.matchAll(/^ {2}\w+: +'([^']+)'/gm)].map((m) => m[1]);
  assert.equal(keys.length, 11);
  for (const code of ['en', 'ja']) for (const key of keys) assert.equal(typeof key.split('.').reduce((node, part) => node?.[part], app(code)), 'string', `${code} ${key}`);
});
