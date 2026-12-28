'use strict';
// What a held request looks like on a screen (src/shared/showAction.ts). A person allows what they read, so every
// character of the input has to be there, as itself or as a code, and nothing may look like something else.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { DEEPEST, showAction, showText } = loadTs('src/shared/showAction.ts');

/** The text back from what is shown: a code is the character it stands for, and a line's end is a line break. */
const read = (lines) => lines.map((line) => line.map((part) => ('code' in part ? String.fromCodePoint(parseInt(part.code.slice(2), 16)) : part.text)).join('')).join('\n');
const codes = (lines) => lines.flat().filter((p) => 'code' in p).map((p) => p.code);
/** Each field by its path. */
const fields = (shown) => Object.fromEntries(shown.fields.map((f) => [read(f.name), read(f.value)]));
const claude = (tool, input, reason) => showAction({ engine: 'claude', tool, input, reason });

test('characters that change direction, take no room or pass for a space are codes', () => {
  const hidden = ['\u202E', '\u2066', '\u2069', '\u200B', '\u200D', '\u200F', '\uFEFF', '\u00AD', '\u00A0', '\u3000', '\u2009',
    '\u2800', '\u3164', '\uFE0F', '\u{E0041}', '\u{E0100}', '\t', '\r', '\x00', '\x1b', '\x7f', '\u0085', '\u2028', '\u2029', '\uE000', '\uD800', '\uFFFC'];
  for (const char of hidden) {
    const lines = showText(`a${char}b`);
    const code = `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    assert.deepEqual(lines, [[{ text: 'a' }, { code }, { text: 'b' }]], code);
  }
});

test('what can be read is left as it is, and a line break is a line', () => {
  const text = 'echo "税込 €5 é 🎉" && ls -la\n\n  cat x\n';
  assert.deepEqual(codes(showText(text)), []);
  assert.equal(showText(text).length, 4);
  assert.equal(read(showText(text)), text);
});

test('a command is shown whole, and its description is the agent\'s words, once', () => {
  const command = 'git push\u202E origin # \u200Bmain\nrm -rf ./build';
  const shown = claude('Bash', { command, description: 'Publish it', timeout: 5000 }, 'Publish it');
  assert.equal(shown.kind, 'command');
  assert.deepEqual(fields(shown), { command, timeout: '5000' });
  assert.deepEqual(codes(shown.fields[0].value), ['U+202E', 'U+200B']);
  assert.equal(read(shown.reason), 'Publish it');
  assert.equal(shown.rtl, false);
});

test('a description that isn\'t the reason stays with the action, as does one on a tool where it may do something', () => {
  assert.deepEqual(fields(claude('Bash', { command: 'ls', description: 'other' }, 'Publish it')), { command: 'ls', description: 'other' });
  const mcp = claude('mcp__tracker__create_issue', { title: 'T', description: 'Body' }, 'Body');
  assert.deepEqual(fields(mcp), { title: 'T', description: 'Body' });
});

test('a file change shows the file, the old text and the new, in that order, and what else came with it', () => {
  const input = { new_string: 'b\u00A0= 2', replace_all: true, file_path: '/made-up/a.ts', old_string: 'b = 1' };
  const shown = claude('Edit', input);
  assert.equal(shown.kind, 'file');
  assert.deepEqual(shown.fields.map((f) => [read(f.name), f.known, f.literal]), [
    ['file_path', 'file', false], ['old_string', 'oldText', false], ['new_string', 'newText', false], ['replace_all', null, true]
  ]);
  assert.deepEqual(codes(shown.fields[2].value), ['U+00A0']);
  assert.equal(claude('Write', { file_path: '/a', content: '' }).fields[1].empty, true);
});

test('a patch is a file change, with every line of it', () => {
  const patch = '*** Begin Patch\n*** Update File: a.py\n@@\n-x = 1\n+x = 1\u200B\n*** Delete File: b\u2067.py\n*** End Patch\n';
  const shown = showAction({ engine: 'codex', tool: 'apply_patch', input: { command: patch } });
  assert.equal(shown.kind, 'file');
  assert.deepEqual(fields(shown), { command: patch });
  assert.equal(shown.fields[0].known, 'patch');
  assert.deepEqual(codes(shown.fields[0].value), ['U+200B', 'U+2067']);
});

test('an MCP tool names its server and tool, and an unknown one says nothing about what happens', () => {
  const mcp = claude('mcp__my\u200Bserver__send__all', {});
  assert.equal(mcp.kind, 'mcp');
  assert.equal(mcp.server, 'myU+200Bserver');
  assert.equal(mcp.mcpTool, 'send__all');
  assert.deepEqual(codes(mcp.tool), ['U+200B']);
  assert.equal(claude('Teleport', { to: 'x' }).kind, 'other');
  assert.equal(showAction({ engine: 'codex', tool: 'Write', input: {} }).kind, 'other');
  assert.equal(claude('constructor', {}).kind, 'other');
});

test('nested input keeps every name and value, and tells text from what isn\'t text', () => {
  const input = JSON.parse('{"a":{"b.c":["x",1,"1",true,null,{}],"b":{"c":"y"}},"__proto__":"z","k\\u202e":[]}');
  const shown = claude('mcp__s__t', input);
  assert.deepEqual(shown.fields.map((f) => [read(f.name), read(f.value), f.literal]), [
    ['a["b.c"][0]', 'x', false], ['a["b.c"][1]', '1', true], ['a["b.c"][2]', '1', false], ['a["b.c"][3]', 'true', true],
    ['a["b.c"][4]', 'null', true], ['a["b.c"][5]', '{}', true], ['a.b.c', 'y', false], ['__proto__', 'z', false], ['k\u202E', '[]', true]
  ]);
  assert.deepEqual(codes(shown.fields.at(-1).name), ['U+202E']);
});

/** `levels` lists, one in another, in the one field. */
const nested = (levels, inside = 'bottom') => {
  let deep = inside;
  for (let i = 0; i < levels; i++) deep = [deep];
  return { deep };
};

test('input nested deeply is written out as JSON, with its characters still coded', () => {
  const [field] = claude('mcp__s__t', nested(DEEPEST - 1, 'bottom\u200B')).fields;
  assert.equal(field.literal, true);
  assert.ok(read(field.value).includes('"bottom\u200B"'));
  assert.deepEqual(codes(field.value), ['U+200B']);
  assert.ok(read(field.name).length < 100);
});

test('input nested past any that a tool is given can\'t be shown as an action, however deep it goes', () => {
  for (const levels of [DEEPEST, 4000, 100_000]) assert.equal(claude('mcp__s__t', nested(levels)), null, `${levels}`);
  const wide = { list: Array.from({ length: 20_000 }, (_, i) => ({ i })) };
  assert.equal(claude('mcp__s__t', wide).fields.length, 20_000, 'much of it is not deep');
});

test('text written right to left is noticed, so that the screen can say what order it is in', () => {
  assert.equal(claude('Bash', { command: 'echo \u05D0' }).rtl, true);
  assert.equal(claude('Write', { file_path: '/a', content: '\u0645\u0631\u062D\u0628\u0627' }).rtl, true);
  assert.equal(claude('Bash', { command: 'ls' }, undefined).rtl, false);
});

test('input that isn\'t a set of named values can\'t be shown as an action', () => {
  for (const input of [undefined, null, 'ls', 3, ['ls']]) assert.equal(claude('Bash', input), null);
  assert.equal(showAction({ engine: 'claude', tool: '', input: {} }), null);
});

test('marks that would stack over other lines are codes: past three on a letter, all that enclose, and any with no letter', () => {
  const coded = (text) => codes(showText(text));
  // As people write: accents, a Japanese voicing mark, Thai and Devanagari.
  for (const text of ['e\u0301 a\u0302\u0301', 'か\u3099', '\u0E01\u0E35\u0E48', '\u0915\u094D\u0937\u093F', 'x\u0300\u0301\u0302']) assert.deepEqual(coded(text), [], text);
  assert.deepEqual(coded('a\u0300\u0301\u0302\u0303\u0308b\u0300'), ['U+0303', 'U+0308']);
  assert.deepEqual(coded('a\u0323\u0324\u0325\u0331\u0332'), ['U+0331', 'U+0332']);
  assert.deepEqual(coded('a\u20DE b\u0489 c\u20DD'), ['U+20DE', 'U+0489', 'U+20DD']);
  // At a line's start, after a space, after a code: nothing for it to sit on.
  assert.deepEqual(coded('\u0301a \u0302\nb\n\u0303\u200B\u0304'), ['U+0301', 'U+0302', 'U+0303', 'U+200B', 'U+0304']);
  const text = `rm x${'\u0337\u0336\u0335\u20DE\u0489'.repeat(40)}\n echo ok`;
  assert.equal(read(showText(text)), text);
  assert.ok(showText(text)[0].every((part) => 'code' in part || (part.text.match(/\p{M}/gu) ?? []).length <= 3));
});

test('characters that are blank although they count as letters or symbols are codes', () => {
  for (const [char, code] of [['\u{1D159}', 'U+1D159'], ['\u{13441}', 'U+13441'], ['\u{13442}', 'U+13442'], ['\u{16FE4}', 'U+16FE4']]) {
    assert.deepEqual(showText(`a${char}b`), [[{ text: 'a' }, { code }, { text: 'b' }]], code);
  }
});

test('letters that join into one piece too long to wrap are codes past the first few', () => {
  const stacks = {
    jamo: `echo ${'\u1100'.repeat(150)}END; rm -rf ./made-up`,
    tone: `echo x${'\u{1F3FB}'.repeat(100)}END; rm -rf ./made-up`,
    kana: `echo a${'\uFF9E'.repeat(150)}END; rm -rf ./made-up`,
    indic: `echo ${'\u0915\u094D'.repeat(120)}\u0915END; rm -rf ./made-up`
  };
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const [name, text] of Object.entries(stacks)) {
    const lines = showText(text);
    assert.equal(read(lines), text, name);
    assert.ok(codes(lines).length > 90, name);
    for (const part of lines[0]) {
      if ('text' in part) for (const { segment } of graphemes.segment(part.text)) assert.ok([...segment].length <= 6, `${name}: ${[...segment].length}`);
    }
  }
  // As people write: syllables, a conjunct with its vowel, a flag.
  for (const text of ['\u1100\u1161\u11A8', '\u0938\u094D\u0924\u094D\u0930\u0940', '\u{1F1EF}\u{1F1F5}', 'ｶﾞﾊﾟ']) assert.deepEqual(codes(showText(text)), [], text);
});
