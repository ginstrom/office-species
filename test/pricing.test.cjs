'use strict';

// Rates are the providers' list prices in USD per million tokens, read on
// 26 Dec 2026: platform.claude.com/docs/en/about-claude/pricing and
// developers.openai.com/api/docs/pricing. Claude's cache write is the 5 minute one.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { priceFor, estimateCostUsd } = loadTs('src/main/pricing.ts');

const row = (inputPerM, outputPerM, cacheReadPerM, cacheWritePerM) => ({ inputPerM, outputPerM, cacheReadPerM, cacheWritePerM });

const PRICES = {
  'claude-fable-5-2': row(8, 40, 0.2, 10),
  'claude-mythos-5-2': row(8, 40, 0.2, 10),
  'claude-fable-5-1': row(10, 50, 0.25, 12.5),
  'claude-mythos-5-1': row(10, 50, 0.25, 12.5),
  'claude-fable-5': row(10, 50, 1, 12.5),
  'claude-mythos-5': row(10, 50, 1, 12.5),
  'claude-opus-5-6': row(4, 20, 0.2, 5),
  'claude-opus-5-5': row(4, 20, 0.2, 5),
  'claude-opus-5': row(5, 25, 0.5, 6.25),
  'claude-opus-4-8[1m]': row(5, 25, 0.5, 6.25),
  'claude-opus-4-7': row(5, 25, 0.5, 6.25),
  'claude-opus-4-6': row(5, 25, 0.5, 6.25),
  'claude-opus-4-5-20251101': row(5, 25, 0.5, 6.25),
  'claude-opus-4-1-20250805': row(15, 75, 1.5, 18.75),
  'claude-opus-4-20250514': row(15, 75, 1.5, 18.75),
  'claude-sonnet-5-6': row(2, 10, 0.1, 2.5),
  'claude-sonnet-5-5': row(2, 10, 0.1, 2.5),
  'claude-sonnet-5': row(2, 10, 0.2, 2.5),
  'claude-sonnet-4-6': row(3, 15, 0.3, 3.75),
  'claude-sonnet-4-5-20250929': row(3, 15, 0.3, 3.75),
  'claude-sonnet-4-20250514': row(3, 15, 0.3, 3.75),
  'anthropic/claude-sonnet-4.5': row(3, 15, 0.3, 3.75),
  'claude-haiku-4-5-20251001': row(1, 5, 0.1, 1.25),
  'gpt-6.3-astra': row(8, 40, 0.4, 10),
  'gpt-6.2-astra': row(8, 40, 0.4, 10),
  'gpt-6.2-sol': row(2, 10, 0.1, 2.5),
  'gpt-6.1-sol': row(2, 10, 0.1, 2.5),
  'gpt-6.1-terra': row(1, 5, 0.05, 1.25),
  'gpt-6-astra': row(10, 50, 1, 12.5),
  'gpt-6-sol': row(2, 10, 0.2, 2.5),
  'gpt-6-luna': row(0.1, 0.5, 0.01, 0.125),
  'gpt-5.6-sol': row(5, 30, 0.5, 6.25),
  'gpt-5.6-terra': row(2, 12, 0.2, 2.5),
  'openai/gpt-5.6-luna': row(0.2, 1.2, 0.02, 0.25),
  // No cache write rate is listed before 5.6: a write is plain input.
  'gpt-5.5': row(5, 30, 0.5, 5),
  'gpt-5.4': row(2.5, 15, 0.25, 2.5),
  'gpt-5.4-mini': row(0.75, 4.5, 0.075, 0.75),
  'gpt-5.4-nano': row(0.2, 1.25, 0.02, 0.2),
  'gpt-5.2': row(1.75, 14, 0.175, 1.75),
  'gpt-5.1': row(1.25, 10, 0.125, 1.25),
  'gpt-4.1': row(2, 8, 0.5, 2),
  'gpt-4.1-mini': row(0.4, 1.6, 0.1, 0.4),
  'gpt-4o': row(2.5, 10, 1.25, 2.5),
  'gpt-4o-mini': row(0.15, 0.6, 0.075, 0.15)
};

test('each model is priced by its own version', () => {
  for (const [model, price] of Object.entries(PRICES)) assert.deepEqual(priceFor(model), price, model);
});

test('a model with no verified price has none, and no cost', () => {
  const unknown = [
    'claude-opus-5-7', 'claude-sonnet-6', 'claude-haiku-6', 'opus', 'sonnet',
    'claude-3-opus-20240229', 'claude-3-5-haiku-20241022', 'claude-3-7-sonnet-20250219',
    'gpt-5', 'gpt-5.2-codex', 'gpt-7', 'grok-4.6', 'qwen3-coder', '<synthetic>', '', undefined, null
  ];
  const tokens = { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const model of unknown) {
    assert.equal(priceFor(model), null, String(model));
    assert.equal(estimateCostUsd(model, tokens), null, String(model));
  }
});

test('cost adds the four kinds of token', () => {
  const tokens = { inputTokens: 10_000, outputTokens: 20_000, cacheReadTokens: 30_000, cacheWriteTokens: 40_000 };
  assert.equal(estimateCostUsd('claude-opus-5-6', tokens).toFixed(6), '0.646000');
});

test('a long prompt pays the long context rate for the whole request', () => {
  const cost = (model, inputTokens, cacheReadTokens = 0) =>
    estimateCostUsd(model, { inputTokens, outputTokens: 1_000_000, cacheReadTokens, cacheWriteTokens: 0 }).toFixed(6);
  // Haiku 5.5: over 100K of prompt, cache reads counted, is $0.50 in and $2.50 out.
  assert.equal(cost('claude-haiku-5-5', 100_000), '0.510000');
  assert.equal(cost('claude-haiku-5-5', 100_002), '2.550001');
  assert.equal(cost('claude-haiku-5-5', 1000, 100_000), '2.505500');
  // OpenAI: over 272K, input and cache double and output is half again.
  assert.equal(cost('gpt-6.1-sol', 272_000), '10.544000');
  assert.equal(cost('gpt-6.1-sol', 300_000), '16.200000');
  assert.equal(cost('gpt-5.2', 300_000), '14.525000');
});

const { knownPrice } = loadTs('src/main/pricing.ts');

test('knownPrice: an exact ID, with or without its variant suffix', () => {
  assert.deepEqual(knownPrice('claude-opus-4-8'), row(5, 25, 0.5, 6.25));
  assert.deepEqual(knownPrice('claude-sonnet-4-6[1m]'), row(3, 15, 0.3, 3.75));
  assert.deepEqual(knownPrice('claude-haiku-4-5-20251001'), row(1, 5, 0.1, 1.25));
  assert.deepEqual(knownPrice('gpt-5.4-mini'), row(0.75, 4.5, 0.075, 0.75));
});

test('knownPrice: an ID that is not listed has no price, however much it looks like one', () => {
  for (const id of [
    'claude-nova-1', 'claude-sonnet-4-7', 'claude-sonnet-4-6-20990101', 'anthropic/claude-sonnet-4.5',
    'us.anthropic.claude-sonnet-4-6', 'CLAUDE-OPUS-4-8', 'gpt-5.4-mini-preview', 'sonnet', '', null, undefined
  ]) assert.equal(knownPrice(id), null, String(id));
});

test('knownPrice: a model priced by prompt length cannot be priced from totals', () => {
  for (const id of ['claude-haiku-5-5', 'gpt-6-luna', 'gpt-6.1-sol', 'gpt-5.5']) {
    assert.equal(knownPrice(id), null, id);
  }
});

const { knownCallCost } = loadTs('src/main/pricing.ts');

test('knownCallCost: one call to an exact ID, at the rate its prompt length takes', () => {
  const call = (inputTokens) => ({ inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  assert.equal(knownCallCost('claude-haiku-5-5', call(100_000)).toFixed(4), '0.0100');
  assert.equal(knownCallCost('claude-haiku-5-5', call(200_000)).toFixed(4), '0.1000');
  assert.equal(knownCallCost('gpt-5.5-preview', call(1)), null);
});
