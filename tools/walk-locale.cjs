'use strict';
// Walk through the app's screens in one language, and list the text that isn't
// in it. Fails if there is any.
//
//   npm run build && node tools/walk-locale.cjs          the pseudo-locale
//   node tools/walk-locale.cjs ja                        Japanese, with no English
//   node tools/walk-locale.cjs en                        and the other way round
//
// Every string from a language file is accented and in brackets in the pseudo-
// locale, so a plain English word on screen was written in the code. In a real
// language it looks for the other one. Product names and the language buttons are
// allowed. The pictures go in out/walk.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ROOT, launch, sleep, words } = require('./app-driver.cjs');
const { standIns } = require('./phone-stand-ins.cjs');
const loadTs = require('../test/load-ts.cjs');

const { pseudoTree, PSEUDO_LANGUAGE } = loadTs('src/shared/locales.ts');
const code = process.argv[2] ?? PSEUDO_LANGUAGE;
const pseudo = code === PSEUDO_LANGUAGE;
const text = pseudo ? pseudoTree(words('en')) : words(code);
const say = (key) => key.split('.').reduce((node, part) => node[part], text);
const OUT = path.join(ROOT, 'out', 'walk', code);

/** Names, paths, keyboard keys and examples: the same in every language. */
const SAME = new Set(`opus sonnet fable haiku model Office Species Claude Code Codex Grok Kimi Antigravity Qwen OpenCode Crush Copilot Cursor Gemini Anthropic OpenAI Google
  OpenRouter Groq GitHub Slack Telegram Linear Webhook Docker Node Python MemPalace MCP Opus Sonnet Haiku Fable GPT Codex Pro Flash Lite Mini Max
  iPhone Android xAI IDE JSON REST API HTTP HTTPS URL CLI GPU CPU RAM npm npx git gh uv uvx brew claude codex pty god api stand-in agent smoke office tmp var folders
  low medium high xhigh max ultra
  Esc Ctrl Shift Cmd HEAD Issue tok main px Aa ab sk xoxb xapp MY_API_TOKEN com example https http localhost Ollama Composer Auto`.split(/\s+/));

// Text nodes and the attributes people read, in what can be seen. Terminals and
// editors show the agents' own output, and a log or release notes what was written. A prompt to
// paste into another AI is in English.
const COLLECT = `(() => {
  const found = [];
  const skip = (e) => e.closest('.xterm, .monaco-editor, .cm-editor, script, style, svg, code, pre, time, [data-log], [data-for-ai], button[lang]');
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) { const e = nodes.currentNode.parentElement; if (e && !skip(e) && seen(e)) found.push(nodes.currentNode.data); }
  for (const e of document.querySelectorAll('[title], [aria-label], [placeholder], [alt], [data-tip]')) {
    if (!skip(e) && seen(e)) for (const a of ['title', 'aria-label', 'placeholder', 'alt', 'data-tip']) if (e.getAttribute(a)) found.push(e.getAttribute(a));
  }
  for (const e of document.querySelectorAll('textarea, input:not([type=checkbox], [type=radio], [type=range], [type=color])')) if (!skip(e) && seen(e)) found.push(e.value);
  return found.map((s) => s.replace(/\\s+/g, ' ').trim()).filter(Boolean);
})()`;

/** The plain English words in a string: not accented, and not a name or a path. */
function plainWords(line) {
  // What a translated sentence has inside it, such as a folder, isn't ours.
  if (line.startsWith('［') && line.endsWith('］')) return [];
  if (NAMES.has(line)) return [];
  return line.replace(/［.*］/, ' ').replace(/^hive:/, '').replace(/ · hive$/, '').split(/\s+/).filter((word) => !/[/\\@.:_~{}<>=]\w|^[-~./]|\d/.test(word))
    .flatMap((word) => word.split(/[^\p{L}]+/u)).filter((word) => /^[A-Za-z]{3,}$/.test(word) && !SAME.has(word));
}

const JAPANESE = /[ぁ-んァ-ヶ一-龠]/;

/** What a line has in another language, if anything. */
function foreign(line) {
  if (pseudo) return plainWords(line).length > 0;
  if (code !== 'ja') return JAPANESE.test(line);
  // Between Japanese words, a name or a term is normal and a phrase isn't.
  return line.split(/[ぁ-んァ-ヶー一-龠々、。「」（）：！？・]+/).some((part) => plainWords(part).length > (JAPANESE.test(line) ? 2 : 0));
}

/** Lines that aren't ours to translate: product names, and this run's folder. */
const NAMES = new Set([...loadTs('src/shared/integrations.ts').INTEGRATION_TEMPLATES, ...loadTs('src/shared/mcpCatalog.ts').MCP_CATALOG,
  ...loadTs('src/shared/toolCatalog.ts').toolCatalog()].flatMap(({ label }) => [label, label.toUpperCase()]).concat('office-species' /* the app menu's name before it's packaged */, fs.readdirSync(path.join(ROOT, 'resources/skills')).map((name) => name.toUpperCase()), 'hive', 'roster-backups', 'OFF' /* the ticket prefix for a project called office */,
  'Munder Difflin', 'the-office', 'Ryan Ginstrom', 'MIT', 'ISC' /* in the credits */, os.cpus()[0]?.model));

const plain = new Map();
const outside = [];
let shots = 0;

async function look(ui, name) {
  await sleep(500);
  for (const line of await ui.run(COLLECT)) if (foreign(line) && !plain.has(line)) plain.set(line, name);
  await ui.picture(path.join(OUT, `${String(++shots).padStart(2, '0')}-${name}.png`));
}

/** Click the first thing that says this, whatever is around its words. */
const click = (ui, key) => ui.run(`(() => {
  const says = (e) => [e.textContent, e.getAttribute('title'), e.getAttribute('aria-label'), e.getAttribute('data-tip')].some((s) => s && s.trim() === ${JSON.stringify(say(key).trim())});
  const target = [...document.querySelectorAll('button, [role=button], [role=tab], a, label, span')].find(says);
  (target?.closest('button, [role=button], [role=tab], a') ?? target)?.click();
  return !!target;
})()`);
async function press(ui, key) {
  await ui.until(`"${key}" (${say(key)})`, () => click(ui, key));
}
const escape = async (ui) => {
  for (const type of ['keyDown', 'keyUp']) await ui.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(300);
};
const languageOnly = pseudo || code !== 'ja' ? { language: code } : null; // Japanese has to come without being asked for

/** Loaded before the app: writes down its menus, its windows' titles and its dialogs. */
const watch = (at) => `${standIns({ netbird: at('netbird') })}
const { app, BrowserWindow, dialog, Menu } = require('electron');
process.on('SIGUSR2', () => BrowserWindow.getAllWindows()[0]?.close());
const say = (what, text) => text && require('node:fs').appendFileSync(${JSON.stringify(at('native'))}, JSON.stringify([what, String(text)]) + '\\n');
const items = (menu) => { for (const i of menu?.items ?? []) { say('menu', i.label); items(i.submenu); } };
const setMenu = Menu.setApplicationMenu;
Menu.setApplicationMenu = (menu) => { say('new menu', '-'); items(menu); return setMenu.call(Menu, menu); };
app.on('browser-window-created', (_, win) => win.on('focus', () => say('title', win.getTitle())).on('ready-to-show', () => say('title', win.getTitle())));
for (const name of ['showMessageBox', 'showMessageBoxSync', 'showErrorBox']) {
  dialog[name] = (...args) => {
    for (const o of args) for (const text of typeof o === 'string' ? [o] : [o?.title, o?.message, o?.detail, ...(o?.buttons ?? [])]) say('dialog', text);
    return name === 'showMessageBox' ? Promise.resolve({ response: 0 }) : 0;
  };
}`;

/** What main showed, which isn't on the page. */
function lookOutside(ui) {
  let lines = fs.readFileSync(ui.at('native'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  // Electron puts in its own menu first. Ours replaces it.
  const last = lines.findLastIndex(([what]) => what === 'new menu');
  lines = lines.filter(([what], i) => what !== 'new menu' && (what !== 'menu' || i > last));
  if (!lines.some(([what]) => what === 'menu') || !lines.some(([what]) => what === 'title')) throw new Error(`the app's menus and titles weren't seen, only ${JSON.stringify(lines)}`);
  outside.push(...lines.map(([what, line]) => `${what}: ${line}`));
  for (const [what, line] of lines) if (foreign(line) && !plain.has(line)) plain.set(line, what);
}

/** To another language and back, on the first screen. Both have to be saved. */
async function switchLanguage(ui) {
  const other = code === 'en' ? 'ja' : 'en';
  for (const next of [other, code]) {
    const title = next === code ? say('onboarding.persona.technicalTitle') : words(next).onboarding.persona.technicalTitle;
    await ui.until(`the ${next} button`, () => ui.run(`(() => { const b = document.querySelector('button[lang="${next}"]'); b?.click(); return !!b; })()`));
    await ui.until(`the first screen in ${next}`, () => ui.run(`document.body.textContent.includes(${JSON.stringify(title)})`));
    await ui.until(`${next} to be saved`, async () => JSON.parse(fs.readFileSync(ui.at('user', 'data', 'config.json'), 'utf8')).language === next);
  }
}

/** A fresh install, from its first window. */
async function firstRun() {
  const ui = await launch({ config: languageOnly, seconds: 60, watch });
  try {
    await switchLanguage(ui);
    await press(ui, 'onboarding.persona.technicalTitle');
    await press(ui, 'sound.no');
    await look(ui, 'first-window');
    // Each step has the same button. The home step needs a folder.
    for (const step of ['welcome', 'home', 'engine', 'projects', 'permissions']) {
      await press(ui, step === 'home' ? 'onboarding.permissions.setItUp' : 'common.next');
      await look(ui, step);
      if (step === 'home') {
        await ui.run(`(() => { const box = document.querySelector('input:not([type=checkbox])'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, ${JSON.stringify(ui.at('home'))}); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      }
    }
  } finally { await ui.close(); }
}

/** Temps that have finished, so that the Finished list has something to say: two
 *  attempts at one job, with one price unknown, and a row from before levels.
 *  The words in them are names, which are the same in every language. */
function pastTemps(at) {
  const row = (id, more) => ({ id, workerId: `worker-${id}`, reqId: id, name: 'smoke', job: 'smoke', baseBranch: 'main', hasSlack: false, spawnedAt: Date.now() - 90_000, endedAt: Date.now(), tokensUsed: 1234, tokenCap: null, result: 'done', ok: true, worktree: null, ...more });
  const rows = [
    row('a-a2', { chain: 'a', attempt: 2, level: 'normal', why: 'smoke', model: 'opus', effort: 'high', modelUsed: 'claude-sonnet-5-6', effortUsed: 'medium' }),
    row('a', { chain: 'a', attempt: 1, level: 'routine', model: 'haiku', stuck: true, ok: false, usd: 0.12, usdFrom: 'list-price' }),
    row('old', { result: 'token-cap', ok: false })
  ];
  fs.mkdirSync(path.dirname(at('user', 'data', 'x')), { recursive: true });
  fs.writeFileSync(at('user', 'data', 'worker-history.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/** An office that's already set up. */
async function office() {
  const ui = await launch({ config: (at) => { pastTemps(at); return { ...languageOnly, onboardingComplete: true, harnessHome: at('office') }; }, seconds: 100, watch });
  try {
    await ui.until('the office picker', () => ui.run(`document.body.textContent.includes(${JSON.stringify(say('hivePicker.title'))})`));
    await look(ui, 'office-picker');
    await press(ui, 'hivePicker.open');
    await ui.until('the office floor', () => ui.run("[...document.querySelectorAll('canvas')].some((c) => c.width > 200 && c.height > 100)"));
    await sleep(4000);
    await look(ui, 'floor');
    for (const tab of ['floor', 'jobs', 'tasks', 'human', 'triggers', 'memory', 'graph', 'activity', 'skills', 'workers', 'terminal']) {
      await press(ui, `commandCenter.tabs.${tab}`);
      await look(ui, `tab-${tab}`);
      // Closed, these don't show the prompts the app comes with.
      if (tab === 'triggers') for (const [part, key] of [['schedule', 'schedulesSection.heartbeatLabel'], ['context', 'triggersTab.context'], ['webhooks', 'triggersTab.webhooks']]) {
        await press(ui, key);
        await look(ui, `triggers-${part}`);
      }
    }
    await press(ui, 'shell.settings');
    for (const [section, key] of [['general', 'settings.nav.general'], ['prerequisites', 'settings.nav.prerequisites'], ['agents', 'settings.nav.agentsModels'], ['autonomy', 'settings.nav.autonomyBudgets'], ['integrations', 'integrations.screen.title'], ['mcp', 'settings.nav.mcpServers'], ['voice', 'settings.nav.voice'], ['memory', 'settings.nav.memoryKnowledge'], ['phone', 'settings.nav.phone'], ['credits', 'settings.nav.credits']]) {
      await press(ui, key);
      await look(ui, `settings-${section}`);
    }
    await press(ui, 'settings.close');
    // The start of phone setup. Nothing is turned on: there's no NetBird here. Without a keyring there's only the reason.
    await ui.until('the phone button', () => ui.run(`(() => { const b = document.querySelector('[data-phone-button]'); b?.click(); return !!b; })()`));
    await ui.until('phone setup', () => ui.run(`!!document.querySelector('[data-phone-kind], [data-phone-error="no-sealing"]')`));
    await look(ui, 'phone-setup');
    if (await ui.run(`(() => { const b = document.querySelector('[data-phone-kind="ios"] button'); b?.click(); return !!b; })()`)) {
      await ui.until('the network step', () => ui.run(`!!document.querySelector('[data-phone-netbird="missing"]')`));
      await look(ui, 'phone-setup-network');
    }
    await press(ui, 'phoneSetup.later');
    await press(ui, 'agentStrip.addAgent');
    await look(ui, 'add-agent');
    for (const section of ['workspace', 'engine', 'briefing']) {
      await press(ui, `addAgent.sections.${section}.hint`);
      if (section === 'briefing') { await press(ui, 'addAgent.templatesHint.docsWriter.label'); await press(ui, 'addAgent.generateWithAI'); }
      await look(ui, `add-agent-${section}`);
    }
    await press(ui, 'common.cancel');
    await press(ui, 'shell.focus');
    await look(ui, 'focus-mode');
    await escape(ui);
    await press(ui, 'commandCenter.tabs.terminal');
    await ui.run("document.querySelector('[data-ide-open], [aria-label*=\"IDE\"], [title*=\"IDE\"]')?.click()");
    await look(ui, 'ide');
    // Closing the window and quitting each ask first, because an agent is running.
    process.kill(ui.app.pid, 'SIGUSR2');
    await ui.until('the close dialog', () => ui.run(`document.body.textContent.includes(${JSON.stringify(say('quitWarning.closeTitle'))})`));
    await look(ui, 'close-dialog');
    await press(ui, 'quitWarning.cancel');
    ui.send('Browser.close').catch(() => {});
    await ui.until('the quit dialog', () => ui.run(`document.body.textContent.includes(${JSON.stringify(say('quitWarning.title'))})`));
    await look(ui, 'quit-dialog');
    lookOutside(ui);
    if (ui.errors.length) throw new Error(`the page reported:\n${ui.errors.join('\n')}`);
  } finally { await ui.close(); }
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const runs = await Promise.allSettled([firstRun(), office()]);
  for (const { reason } of runs.filter((r) => r.status === 'rejected')) console.error(reason.message);
  for (const [line, screen] of plain) console.log(`${screen.padEnd(20)} ${line.slice(0, 160)}`);
  console.log(`${shots} screens, ${plain.size} lines in another language. Pictures: ${OUT}`);
  fs.writeFileSync(path.join(OUT, 'menus.txt'), `${[...new Set(outside)].join('\n')}\n`);
  process.exit(runs.some((r) => r.status === 'rejected') || plain.size ? 1 : 0);
})();
