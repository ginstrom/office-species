'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'office-god-model-'));
require('./office-paths.cjs')(userData);
const { readConfig, writeConfig, withoutClaudeGodModel } = loadTs('src/main/config.ts');
const file = path.join(userData, 'data', 'config.json');
const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));

test.after(() => fs.rmSync(userData, { recursive: true, force: true }));

test('the old default model is dropped from a saved Codex setup, once', () => {
  fs.writeFileSync(file, JSON.stringify({ onboardingComplete: true, godProvider: 'codex', godModel: 'claude-opus-5-5' }));
  assert.equal(readConfig().godModel, undefined);
  assert.equal(readConfig().godProvider, 'codex');
  assert.equal('godModel' in onDisk(), false);
  assert.equal(onDisk().godModelMigrated, true);

  writeConfig({ notifications: true });
  assert.equal('godModel' in onDisk(), false, 'saving another setting does not bring it back');
});

test('a model that suits the engine is kept', () => {
  for (const [godProvider, godModel] of [['claude', 'claude-opus-5-5'], [undefined, 'claude-opus-5-5'], ['codex', 'gpt-5.6-sol']]) {
    assert.equal(withoutClaudeGodModel({ godProvider, godModel }).godModel, godModel);
  }
});
