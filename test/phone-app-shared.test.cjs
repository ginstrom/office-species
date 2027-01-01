'use strict';

// What both phone apps use (src/shared/phoneClient) runs in the web app and in the native one, so nothing
// there may lean on a browser, on Node, or on either app's own code.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const SHARED = path.join(ROOT, 'src/shared/phoneClient');
const PAGE_ONLY = new Set(['window', 'document', 'indexedDB', 'Blob']);
const APPS = ['src/phone', 'src/main'].map((folder) => path.join(ROOT, folder));

/** What `text`, as the file `filename`, may not have. Comments and strings say what they like. */
function refused(filename, text) {
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.ES2022, true);
  const found = [];
  const imported = (node) => {
    if (!node || !ts.isStringLiteralLike(node)) return;
    const name = node.text;
    // `src/...` resolves too: tsconfig.web.json has the project as its base.
    const target = name.startsWith('.') ? path.resolve(path.dirname(filename), name) : name.startsWith('src/') ? path.resolve(ROOT, name) : null;
    if (name.startsWith('node:') || builtinModules.includes(name)
      || (target && APPS.some((app) => target === app || target.startsWith(app + path.sep)))) found.push(`import ${name}`);
  };
  const visit = (node) => {
    if (ts.isIdentifier(node) && PAGE_ONLY.has(node.text)) found.push(node.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && PAGE_ONLY.has(node.argumentExpression.text)) found.push(node.argumentExpression.text);
    if (ts.isExternalModuleReference(node)) imported(node.expression);
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) found.push('import.meta');
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) imported(node.moduleSpecifier);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) imported(node.argument.literal);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require')) imported(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('the refusals are seen, however they are written', () => {
  const file = path.join(SHARED, 'made-up.ts');
  for (const [text, what] of [
    ['window.setTimeout(() => {}, 1);', 'window'],
    ['export const title = () => document.title;', 'document'],
    ['indexedDB.open("x");', 'indexedDB'],
    ['export const is = (v: unknown) => v instanceof Blob;', 'Blob'],
    ['export const env = import.meta;', 'import.meta'],
    ["import { x } from '../../phone/platform';", 'import ../../phone/platform'],
    ["export type { x } from '../../main/phone/text';", 'import ../../main/phone/text'],
    ["export type X = import('../../phone/model').X;", 'import ../../phone/model'],
    ["export const later = () => import('node:fs');", 'import node:fs'],
    ["const fs = require('fs');", 'import fs'],
    ["globalThis['window'];", 'window'],
    ["import x = require('../../phone/platform');", 'import ../../phone/platform'],
    ["import type { A } from 'src/phone/platform';", 'import src/phone/platform']
  ]) assert.deepEqual(refused(file, text), [what], text);
  assert.deepEqual(refused(file, "// window, document\nimport { a } from '../phone/limits';\nexport const said = 'Blob';"), []);
});

test('nothing shared between the phone apps leans on a browser, on Node or on one of the apps', () => {
  const files = fs.readdirSync(SHARED, { recursive: true }).filter((name) => /\.[cm]?[jt]sx?$/.test(name));
  assert.ok(files.includes('connection.ts'), 'the phone client is here');
  assert.deepEqual(files.flatMap((name) => {
    const file = path.join(SHARED, name);
    return refused(file, fs.readFileSync(file, 'utf8')).map((what) => `${name}: ${what}`);
  }), []);
});
