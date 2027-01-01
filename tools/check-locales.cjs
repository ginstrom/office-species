'use strict';
// Every language is whole, and every sentence is in a language file.
//
//   node tools/check-locales.cjs            fails on the problems below
//   node tools/check-locales.cjs --drafts   also lists what each draft lacks
//
// 1. Each folder in src/locales passes the rules in src/shared/locales.ts. A
//    supported language has to be complete. A draft only gets a report.
// 2. Every key the code asks for is in English, with no text beside the key.
// 3. No language names a model. Setup asks the CLI, and names go out of date.
// 4. No text on screen, in a dialog, a menu or a notification is in the code.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('../test/load-ts.cjs');

const REPO = path.join(__dirname, '..');
const { checkLocale, SOURCE_LANGUAGE, DEFAULT_LANGUAGE } = loadTs('src/shared/locales.ts');
const { SPECIES } = loadTs('src/shared/species.ts');

// ─── The language folders ────────────────────────────────────────────────────

const read = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined);

/** A model by name: "Opus", "GPT-5.6", "Gemini 3.1 Pro". An engine's own name is fine. */
const MODEL_NAME = /\b(Opus|Sonnet|Haiku|Fable)\b|\b(GPT|Gemini|Claude|Grok|Kimi|Qwen|Composer|Llama)[- ]?K?\d|\bclaude-[a-z]+-\d/i;
function modelNames(node, key = '') {
  if (typeof node === 'string') return MODEL_NAME.test(node) ? [`${key} names a model: ${node.match(MODEL_NAME)[0]}`] : [];
  return Object.entries(node ?? {}).flatMap(([k, v]) => modelNames(v, !key ? k : key.endsWith(':') ? `${key} ${k}` : `${key}.${k}`));
}

function checkLocales(folder = path.join(REPO, 'src/locales')) {
  const source = read(path.join(folder, SOURCE_LANGUAGE, 'app.json'));
  const report = {};
  for (const code of fs.readdirSync(folder).filter((name) => fs.statSync(path.join(folder, name)).isDirectory()).sort()) {
    const file = (name) => path.join(folder, code, name);
    const files = { info: read(file('locale.json')), app: read(file('app.json')), flavor: read(file('flavor.json')) };
    const { errors, missing } = checkLocale(code, files, source, SPECIES);
    errors.push(...modelNames(files.app, 'app:'), ...modelNames(files.flavor, 'flavor:'));
    for (const font of files.info?.bundledFonts ?? []) {
      if (!fs.existsSync(file(path.join('fonts', font.file)))) errors.push(`fonts/${font.file} is missing`);
    }
    const status = files.info?.status ?? 'unknown';
    report[code] = { status, errors, missing, problems: status === 'draft' ? errors : [...errors, ...missing] };
  }
  if (report[DEFAULT_LANGUAGE]?.status !== 'supported') {
    (report[DEFAULT_LANGUAGE] ??= { status: 'unknown', errors: [], missing: [], problems: [] }).problems.push('the default language has to be supported');
  }
  return report;
}

// ─── The code ────────────────────────────────────────────────────────────────

/** Files whose sentences nobody reads on screen, and why. */
const NOT_SHOWN = {
  'src/renderer/src/realtime/actions.ts': 'answers for the voice model',
  'src/renderer/src/realtime/tools.ts': 'tool descriptions for the voice model',
  'src/renderer/src/realtime/session.ts': 'the voice model\'s instructions',
  'src/renderer/src/realtime/voiceMemory.ts': 'words a search ignores',
  'src/renderer/src/components/askMeActions.ts': 'messages to agents',
  'src/shared/answerNotice.ts': 'messages to agents',
  'src/renderer/src/hooks/useHive.ts': 'messages to agents',
  'src/renderer/src/hooks/queueDelivery.ts': 'messages to agents',
  'src/renderer/src/store/mockEvents.ts': 'sample agents, for work on the window alone'
};

/** Text that is the same in every language. */
const SAME_EVERYWHERE = new Set([
  'Office Species', 'OFFICE SPECIES', 'OFFICE', 'SPECIES', 'Claude Code', 'Esc', 'esc', 'px', 'slack', 'platform.openai.com/api-keys',
  'HEAD', 'HEAD ·', '(GPU)', 'Ctrl+S', 'Ctrl+P', 'Ctrl+N', 'Ctrl+Shift+F', 'Anthropic', 'OpenAI', 'Google Gemini', 'OpenRouter', 'Groq',
  // An issue as it's handed to an agent, and an icon's name.
  'GitHub Issue # : URL:', 'check', 'URL', 'JSON', 'Aa', 'ab', 'OpenCode', 'Crush', 'Pi', 'Qwen',
  // Shapes to copy when filling a field.
  'sk-…', 'xoxb-...', 'xapp-...', 'C0123ABCD, C0456EFGH', '123456789:AA...', 'MY_API_TOKEN', 'https://api.example.com', 'you@example.com',
  'X-Api-Key', 'Token', 'api_key', 'me', 'agy', 'codex', 'claude', 'your-agent-cli'
]);
/** Said to the console only, or by the stand-in for a missing preload. */
const DEVELOPMENT = new Set(['No root element', 'failed to load', 'integration is disabled', 'no secret set', 'no token typed']);

const SHOWN_ATTRIBUTE = /^(title|aria-label|placeholder|alt|label|hint|description|sub|subtitle|tooltip|text|message|heading|detail|body|note|caption|data-tip|confirmLabel|cancelLabel|info)$/;
const SHOWN_CALL = /^(set\w*(Error|Err|Msg|Message|Note|Notice|Toast)|toast|pushToast|showToast|addToast|notify|this\.notify|breakerToast|alert|confirm|window\.confirm|dialog\.\w+|Menu\.buildFromTemplate|Notification)$/;
const QUIET_CALL = /^(console\.\w+|require|log|t|tr|i18n\.t|mainText|nativeText|new RegExp|.*\.(querySelector(All)?|closest|matches|matchMedia|match|includes|startsWith|endsWith|test|replace|split|join|getItem|setItem|addEventListener|appendLog))$/;
const STYLE_NAME = /^(style|className|background|border|boxShadow|font|transition|padding|margin|animation|gridTemplate|filter|transform|goal|inset|outline|flex|cmd|args|i18nKey|d|viewBox|points)/i;
const WORD = /[A-Za-z][a-z']+/g;
const CODE = /^(var\(|url\(|M[\d.]+ |[a-z-]+:|calc|https?:|\/|\.[a-z])|cth-|px\b|rgba|linear-gradient|clamp\(|monospace|=>|[{};]|::|\(prefers-|ease-out/;

/** Stands where a value goes in a template. */
const FILLED = '\u0001';
const placeholderless = (node) => node.getText().slice(1, -1).replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, FILLED);

/** The window's code and the phone's, including what the two phone apps share. */
const ON_SCREEN = /^src\/(renderer|phone|shared\/phoneClient)\//;

/** The user-facing text written in one source file, as [line, text]. */
function hardcodedText(file, text) {
  if (NOT_SHOWN[file]) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = new Map();
  const main = !ON_SCREEN.test(file);
  const add = (node, value) => {
    if (isKnown(value)) return;
    const said = value.replaceAll(FILLED, ' ').replace(/\\n|\s+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!/[A-Za-z]{2}/.test(said) || SAME_EVERYWHERE.has(said) || DEVELOPMENT.has(said)) return;
    found.set(node.getStart(), [source.getLineAndCharacterOfPosition(node.getStart()).line + 1, said]);
  };
  const valueOf = (node) => (ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? placeholderless(node) : null);
  /** Text in a place that's shown, however short. */
  const shown = (node) => {
    if (!node) return;
    const value = valueOf(node);
    // `mcpDefaults.title` in a table of keys is a key.
    if (value !== null) { if (!/^[a-z]\w*(\.[\w-]+)+$|^var\(|^url\(|^M[\d.]+ ?[\d.]+/.test(value)) add(node, value); }
    else if (ts.isConditionalExpression(node)) { shown(node.whenTrue); shown(node.whenFalse); }
    else if (ts.isParenthesizedExpression(node)) shown(node.expression);
    else if (ts.isBinaryExpression(node) && ['||', '??', '+', '&&'].includes(node.operatorToken.getText())) {
      if (node.operatorToken.getText() !== '&&') shown(node.left);
      shown(node.right);
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) if (ts.isPropertyAssignment(p) && /^(title|message|detail|label|body|buttons|buttonLabel|name|submenu|filters)$/.test(p.name.getText())) shown(p.initializer);
    } else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(shown);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'style') return;
    if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent)) shown(node.expression);
    else if (ts.isJsxAttribute(node)) {
      const name = node.name.getText();
      if (STYLE_NAME.test(name) || (name.startsWith('data-') && name !== 'data-tip')) return;
      if (SHOWN_ATTRIBUTE.test(name) && node.initializer) shown(ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer);
    } else if (ts.isPropertyAssignment(node)) {
      const name = node.name.getText();
      if (STYLE_NAME.test(name)) return;
      if (!main && SHOWN_ATTRIBUTE.test(name)) shown(node.initializer);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = node.expression.getText();
      if (SHOWN_CALL.test(name)) node.arguments?.forEach(shown);
      else if (QUIET_CALL.test(name)) return;
    } else if (!main) {
      // A sentence anywhere else in the window's code is probably shown too.
      const value = valueOf(node);
      if (value !== null && / /.test(value.trim()) && (value.replaceAll(FILLED, ' ').match(WORD) ?? []).length >= 3 && !CODE.test(value.trim())) add(node, value);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found.values()];
}

// Main's own English, which the window translates as it shows it.
const { knownText } = loadTs('src/shared/knownText.ts');
const { floorActionWord } = loadTs('src/shared/floorActionWord.ts');
const isKnown = (text) => Boolean(floorActionWord(text)) || knownText(text, () => '') !== text;

/** Upstream's jokes, taken out until ours are written. The floor stays quiet. */
const UNWRITTEN = /^office\.(errand|suckUp|gossip|cheer)\./;
const KEY = /^[a-z]\w*(\.[\w-]+)+$/;

/** Keys asked for by name, and any English written beside one. `has` answers for
 *  a whole key, and `under` for the start of one that is put together. */
function keyProblems(file, text, has, under) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const problems = [];
  const names = (node) => (ts.isStringLiteralLike(node) ? [node.text] : ts.isConditionalExpression(node) ? [...names(node.whenTrue), ...names(node.whenFalse)] : []);
  const visit = (node) => {
    const at = () => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    if (ts.isCallExpression(node) && /^(t|tr|i18n\.t|nativeText)$/.test(node.expression.getText()) && node.arguments[0]) {
      for (const key of names(node.arguments[0])) if (!has(key)) problems.push(`${at()} no English for ${key}`);
      const beside = node.arguments[1];
      if (beside && ((ts.isStringLiteralLike(beside) && beside.text) || (ts.isObjectLiteralExpression(beside) && beside.properties.some((p) => p.name?.getText() === 'defaultValue')))) {
        problems.push(`${at()} has English beside the key. Put it in src/locales/en/app.json`);
      }
    }
    // A key in a table, or one made from a value: t(`triggerMode.${mode}`).
    else if (under && ts.isStringLiteralLike(node) && KEY.test(node.text) && !ts.isImportDeclaration(node.parent) && under(`${node.text.split('.')[0]}.`) && !has(node.text) && !UNWRITTEN.test(node.text)) {
      problems.push(`${at()} no English for ${node.text}`);
    } else if (under && ts.isTemplateExpression(node) && /^[a-z]\w*(\.\w+)*\.$/.test(node.head.text) && ts.isCallExpression(node.parent) && /^(t|tr|i18n\.t)$/.test(node.parent.expression.getText()) && !under(node.head.text)) {
      problems.push(`${at()} no English under ${node.head.text}`);
    }
    if (ts.isJsxAttribute(node) && node.name.getText() === 'i18nKey' && node.initializer && ts.isStringLiteral(node.initializer)) {
      if (!has(node.initializer.text)) problems.push(`${at()} no English for ${node.initializer.text}`);
      if (ts.isJsxOpeningElement(node.parent.parent)) problems.push(`${at()} has English inside <Trans>. Put it in src/locales/en/app.json`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...new Set(problems)];
}

function checkCode(repo = REPO) {
  const english = read(path.join(repo, 'src/locales', SOURCE_LANGUAGE, 'app.json'));
  const at = (key) => key.split('.').reduce((node, part) => node?.[part], english);
  const has = (key) => at(key) !== undefined || at(`${key}_other`) !== undefined;
  const under = (start) => typeof at(start.slice(0, -1)) === 'object';
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'src'], { cwd: repo }).toString().split('\0')
    .filter((file) => /\.tsx?$/.test(file) && fs.existsSync(path.join(repo, file)))
    .flatMap((file) => {
      const text = fs.readFileSync(path.join(repo, file), 'utf8');
      const literal = ON_SCREEN.test(file) || /^src\/(main|core)\//.test(file) ? hardcodedText(file, text) : [];
      return [...(ON_SCREEN.test(file) ? keyProblems(file, text, has, under) : keyProblems(file, text, has)), ...literal.map(([line, said]) => `${file}:${line} is hardcoded: ${said.slice(0, 120)}`)];
    });
}

module.exports = { checkCode, checkLocales, hardcodedText, keyProblems, modelNames };

if (require.main === module) {
  let failed = 0;
  for (const [code, { status, errors, missing, problems }] of Object.entries(checkLocales())) {
    failed += problems.length;
    console.log(`${code.padEnd(6)} ${status.padEnd(10)} ${errors.length} wrong, ${missing.length} missing`);
    for (const line of process.argv.includes('--drafts') ? [...errors, ...missing] : problems) console.log(`       ${line}`);
  }
  const code = checkCode();
  for (const line of code) console.log(line);
  failed += code.length;
  console.log(failed ? `${failed} problems` : 'Every supported language is complete, and no text is hardcoded.');
  process.exitCode = failed ? 1 : 0;
}
