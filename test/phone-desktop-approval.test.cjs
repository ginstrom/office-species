'use strict';
// The desktop's card for a held request (components/ApprovalCard.tsx): the exact action, one button, and no way to
// say yes or no there.

const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const words = { t: (key, values) => (values ? `${key} ${Object.values(values).join(' ')}` : key), i18n: { language: 'en' } };
const { HeldCard, stillAsking } = loadTs('src/renderer/src/components/ApprovalCard.tsx', {
  'react-i18next': { useTranslation: () => words },
  '@/store/store': { useStore: () => undefined },
  './PixelButton': { PixelButton: ({ children, ...props }) => React.createElement('button', { type: 'button', ...props }, children) }
});

const held = {
  id: 'approval-0001', digest: 'D', agent: 'pig', engine: 'codex', cwd: '/made-up/work\u200B', tool: 'Bash',
  input: { command: 'git push\u202E origin\nrm -rf <b>', description: 'Publish it' }, reason: 'Publish it', at: 0, until: 9
};

test('the card shows who, where and the exact action, with one button and no allow', () => {
  const html = renderToStaticMarkup(React.createElement(HeldCard, { held, name: 'Pig', answer() {} }));
  const text = html.replace(/<[^>]+>/g, '');
  for (const part of ['phone.approval.card.title Pig', 'Codex', '/made-up/workU+200B', 'git pushU+202E origin', 'rm -rf &lt;b&gt;', 'Publish it', 'phone.approval.agentSays']) {
    assert.ok(text.includes(part), `${part}: ${text}`);
  }
  assert.doesNotMatch(html, /\u202E|\u200B|<b>/);
  assert.deepEqual([...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]), ['phone.approval.card.terminal']);
});

test('an action that can\'t be shown says so, and still goes to the terminal', () => {
  const input = { a: JSON.parse('['.repeat(50_000) + ']'.repeat(50_000)) };
  const html = renderToStaticMarkup(React.createElement(HeldCard, { held: { ...held, tool: 'mcp__a__b', input }, name: 'Pig', answer() {} }));
  assert.match(html, /phone\.approval\.cannotShow/);
  assert.match(html, /<button[^>]*>phone\.approval\.card\.terminal<\/button>/);
});

test('a sub agent\'s request says that it is a helper of the agent', () => {
  const html = renderToStaticMarkup(React.createElement(HeldCard, { held: { ...held, helper: 'scout' }, name: 'Pig', answer() {} }));
  assert.match(html, /phone\.approval\.card\.title phone\.approval\.helperOf Pig/);
});

test('an agent with a new held request is no longer said to be asking in its terminal', () => {
  const back = [{ ...held, id: 'old-pig' }, { ...held, id: 'old-frog', agent: 'frog' }];
  assert.deepEqual(stillAsking(back, [{ ...held, id: 'new' }]).map((h) => h.id), ['old-frog']);
  assert.deepEqual(stillAsking(back, []), back);
});
