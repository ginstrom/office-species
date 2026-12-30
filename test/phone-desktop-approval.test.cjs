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

/** The card as the window keeps it, driven by what main sends. */
function cardWindow(dropped) {
  const state = [];
  let at = 0;
  let effects;
  const told = {};
  const forgotten = [];
  const timers = [];
  const window = { cth: {
    onApprovalsChanged: (cb) => { told.held = cb; }, approvalList: async () => [],
    onApprovalReturned: (cb) => { told.returned = cb; },
    onApprovalsDropped: (cb) => { told.dropped = cb; }, approvalDropped: async () => dropped,
    approvalForget: async (id) => { forgotten.push(id); }
  } };
  const { ApprovalCard } = loadTs('src/renderer/src/components/ApprovalCard.tsx', {
    react: {
      useState: (first) => { const i = at++; if (!(i in state)) state[i] = first; return [state[i], (next) => { state[i] = typeof next === 'function' ? next(state[i]) : next; }]; },
      useEffect: (run) => { effects ??= run; }
    },
    'react-i18next': { useTranslation: () => words },
    '@/store/store': { useStore: (pick) => pick({ agents: [{ id: 'pig', name: 'Pig' }] }) },
    './PixelButton': { PixelButton: 'button' }
  });
  const all = (node) => (Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []);
  const draw = () => { at = 0; global.window = window; return all(ApprovalCard()); };
  draw();
  const real = global.setTimeout;
  return {
    told, forgotten, draw, timers,
    async start() { global.window = window; effects(); await new Promise((r) => real(r, 0)); },
    lines: (mark) => draw().filter((n) => n.props[mark])
  };
}

test('a dropped request is restored after a reload, stays, and is closed by hand or with its entry', async () => {
  const gone = { ...held, dropped: true };
  const later = [];
  const real = global.setTimeout;
  const before = global.window;
  const card = cardWindow([gone]);
  try {
    await card.start();
    global.setTimeout = (run) => later.push(run);
    const line = card.lines('data-approval-dropped');
    assert.equal(line.length, 1);
    const inside = (n) => [n.props.children].flat(3);
    assert.match(JSON.stringify(inside(line[0])[0].props.children), /phone\.approval\.card\.dropped Pig/);
    for (const run of later) run();
    assert.equal(card.lines('data-approval-dropped').length, 1, 'no timer takes it away');
    inside(line[0]).find((n) => n.props.onClick).props.onClick();
    assert.deepEqual(card.forgotten, [gone.id]);
    card.told.dropped([]);
    assert.equal(card.lines('data-approval-dropped').length, 0, 'its entry is gone');
  } finally {
    global.setTimeout = real;
    global.window = before;
  }
});

test('an agent with a new held request is no longer said to be asking in its terminal', () => {
  const back = [{ ...held, id: 'old-pig' }, { ...held, id: 'old-frog', agent: 'frog' }];
  assert.deepEqual(stillAsking(back, [{ ...held, id: 'new' }]).map((h) => h.id), ['old-frog']);
  assert.deepEqual(stillAsking(back, []), back);
});

test('no card or line lies over Claude Code\'s own question: only what shows none in its terminal gets one', async () => {
  const before = global.window;
  const real = global.setTimeout;
  const card = cardWindow([]);
  try {
    await card.start();
    global.setTimeout = () => {};
    const main = { ...held, id: 'main', engine: 'claude' };
    card.told.held([main]);
    assert.deepEqual(card.draw(), []);
    card.told.held([main, { ...held, id: 'codex' }, { ...main, id: 'helper', helper: 'scout' }]);
    assert.deepEqual(card.draw().filter((n) => n.props.held).map((n) => n.props.held.id), ['codex', 'helper']);
    card.told.held([]);
    card.told.returned(main);
    assert.deepEqual(card.draw(), []);
    card.told.returned({ ...main, id: 'helper', helper: 'scout', agent: 'frog' });
    assert.equal(card.lines('data-approval-returned').length, 1);
  } finally {
    global.setTimeout = real;
    global.window = before;
  }
});
