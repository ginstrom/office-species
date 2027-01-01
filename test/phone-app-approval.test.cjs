'use strict';
// The phone's approval page: when "Allow once" may be pressed, what a tap sends, where an alert leads, how far an
// answer got, and what the page says when a phone can't answer (src/shared/phoneClient/approval.ts, screens/Approval.tsx).

const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: settled } = require('node:timers/promises');
const loadTs = require('./load-ts.cjs');

const { AllowGate, decide, stageWords } = loadTs('src/shared/phoneClient/approval.ts');
const { PhoneCommands } = loadTs('src/shared/phoneClient/commands.ts');
const { openTarget } = loadTs('src/shared/phoneClient/model.ts');
const { routeOf, hrefOf } = loadTs('src/shared/phoneClient/routes.ts');

/** A clock that only moves when told to, with what was asked of it. */
function clock() {
  const env = { now: 0, due: [] };
  env.gate = new AllowGate({ now: () => env.now, later: (cb, ms) => { const t = { at: env.now + ms, cb }; env.due.push(t); return () => { env.due = env.due.filter((d) => d !== t); }; } });
  env.pass = (ms) => {
    env.now += ms;
    for (const t of env.due.filter((d) => d.at <= env.now)) { env.due = env.due.filter((d) => d !== t); t.cb(); }
  };
  return env;
}

test('allow stays off until the end has been seen and a second has passed, in either order', () => {
  const { gate, pass } = clock();
  let told = 0;
  gate.subscribe(() => told++);
  gate.show('one', 'page');
  assert.equal(gate.ready('one', 'page'), false);
  pass(5000);
  assert.equal(gate.ready('one', 'page'), false, 'the end was never seen');
  gate.sawEnd('one');
  assert.equal(gate.ready('one', 'page'), true);
  assert.ok(told >= 2);

  const other = clock();
  other.gate.show('one', 'page');
  other.gate.sawEnd('one');
  other.pass(999);
  assert.equal(other.gate.ready('one', 'page'), false, 'a page that fits from the start still waits');
  other.pass(1);
  assert.equal(other.gate.ready('one', 'page'), true);
});

test('a change under the finger turns it off at once, and another action has to be read again', () => {
  const { gate, pass } = clock();
  gate.show('one', 'page');
  gate.sawEnd('one');
  pass(2000);
  // What is asked about is off before the gate has even been told.
  assert.equal(gate.ready('one', 'page, twice now'), false);
  assert.equal(gate.ready('two', 'page'), false);

  gate.show('one', 'page, twice now');
  assert.equal(gate.ready('one', 'page, twice now'), false);
  pass(1000);
  assert.equal(gate.ready('one', 'page, twice now'), true, 'the action is the same one, so it was seen');

  gate.show('two', 'page');
  pass(5000);
  assert.equal(gate.ready('two', 'page'), false, 'nothing carries over');
  gate.sawEnd('one');
  assert.equal(gate.ready('two', 'page'), false, 'a late look at the old one does not count');
  gate.sawEnd('two');
  assert.equal(gate.ready('two', 'page'), true);

  // And back again: the first is new again.
  gate.show('one', 'page');
  pass(5000);
  assert.equal(gate.ready('one', 'page'), false);
});

test('a page that comes back to the front or turns waits a second again', () => {
  const { gate, pass } = clock();
  gate.show('one', 'page');
  gate.sawEnd('one');
  pass(2000);
  gate.again();
  assert.equal(gate.ready('one', 'page'), false);
  pass(1000);
  assert.equal(gate.ready('one', 'page'), true);
});

const action = { digest: 'DIGEST', cwd: '/made-up', input: { command: 'ls' } };
const held = { id: 'approval-0001', agent: 'pig', engine: 'claude', tool: 'Bash', at: 0, until: 500_000, action };
const snapshot = {
  office: { name: 'Made-up Office', lang: 'en' }, people: 1, needs: [{ id: 'need-9', kind: 'approval', agent: 'pig', approval: 'approval-0001', since: 0 }],
  questions: [], approvals: [held], jobs: [], controls: [], features: {},
  agents: [{ id: 'pig', name: 'Pig', character: 'pig', title: '', engine: 'claude', state: 'waiting', bear: false, start: 's1' }]
};

function phone(view = {}) {
  const env = { state: { device: 'd1', link: 'connected', can: ['command', 'approve'], offset: 0, snapshot, ...view }, sent: [], outcomes: new Set() };
  env.commands = new PhoneCommands({
    connection: { view: () => env.state, pairing: () => (env.state.device === null ? null : { deviceId: env.state.device, devicePublicKey: 'key-1' }), subscribe: () => () => {}, onOutcome: (cb) => { env.outcomes.add(cb); return () => {}; },
      send: (m) => (env.sent.push(m), true), kept: () => [], keepOpen: async () => {} },
    now: () => 0, newId: () => `phone-command-${env.sent.length + 1}`
  });
  env.hear = (stage, more = {}) => { for (const cb of env.outcomes) cb({ t: 'outcome', id: 'phone-command-1', stage, ...more }); };
  env.tap = (decision, ready = true) => decide({ commands: env.commands, now: () => 0, id: held.id, digest: 'DIGEST', decision, ready });
  return env;
}

test('a tap sends one answer with the digest that was shown, and the buttons stay off', async () => {
  const env = phone();
  assert.equal(env.tap('allow'), true);
  assert.equal(env.tap('allow'), false);
  await settled();
  assert.deepEqual(env.sent.map((m) => m.do), [{ a: 'approve', approval: held.id, digest: 'DIGEST', decision: 'allow', until: held.until }]);
  env.hear('acknowledged', { detail: { handed: true } });
  assert.equal(env.commands.busy({ a: 'approve', approval: held.id }), true);
  assert.equal(env.commands.latest({ a: 'approve', approval: held.id }).decision, 'allow');
});

test('a tap in the same moment as the request is withdrawn, changed or over sends nothing', async () => {
  const gone = phone();
  gone.state.snapshot = { ...snapshot, approvals: [] };
  assert.equal(gone.tap('allow'), false);
  const changed = phone();
  changed.state.snapshot = { ...snapshot, approvals: [{ ...held, action: { ...action, digest: 'ANOTHER' } }] };
  assert.equal(changed.tap('allow'), false);
  const late = phone({ offset: 600_000 });
  assert.equal(late.tap('allow'), false);
  const early = phone();
  assert.equal(early.tap('allow', false), false, 'not before the page is ready');
  const offline = phone({ link: 'offline' });
  assert.equal(offline.tap('allow'), false);
  await settled();
  for (const env of [gone, changed, late, early, offline]) assert.equal(env.sent.length, 0);
  // Saying no needs no reading to the end.
  assert.equal(early.tap('deny', false), true);
});

test('while the agent is paused or stopped a tap can deny and not allow', async () => {
  for (const set of [{ paused: true, stopping: false }, { paused: false, stopping: true }]) {
    const env = phone({ snapshot: { ...snapshot, controls: [{ agent: 'pig', steers: 0, ...set }] } });
    assert.equal(env.tap('allow'), false);
    assert.equal(env.tap('deny'), true);
    await new Promise(setImmediate);
    assert.deepEqual(env.sent.map((m) => m.do.decision), ['deny']);
  }
  const free = phone({ snapshot: { ...snapshot, controls: [{ agent: 'pig', paused: false, stopping: false, steers: 1 }, { agent: 'frog', paused: true, stopping: false, steers: 0 }] } });
  assert.equal(free.tap('allow'), true);
});

test('how far an answer got, in the words of an answer: the stage first, as `handed` stays', () => {
  const words = (stage, more = {}, decision = 'allow') => stageWords({ stage, decision, ...more }).key;
  const handed = { detail: { handed: true } };
  assert.equal(words('sending'), 'phone.command.stage.sending');
  assert.equal(words('acknowledged'), 'phone.command.stage.acknowledged');
  assert.equal(words('acknowledged', handed), 'phone.approval.handed');
  assert.equal(words('applied', handed), 'phone.approval.applied.allow');
  assert.equal(words('applied', handed, 'deny'), 'phone.approval.applied.deny');
  assert.equal(words('unknown', handed), 'phone.approval.unknown');
  assert.equal(words('refused', { reason: 'answered', detail: { handed: true, by: 'desktop' } }), 'phone.command.answeredDesktop');
  assert.equal(words('refused', { reason: 'answered', detail: { by: 'phone' } }), 'phone.command.answeredPhone');
  for (const reason of ['gone', 'changed', 'not-permitted', 'not-available', 'paused', 'gated']) assert.equal(words('refused', { reason }), `phone.command.refused.${reason}`);
});

test('an alert or a need for an approval opens the approval\'s page', () => {
  assert.equal(openTarget({ need: 'need-9' }, snapshot), hrefOf('approval', held.id));
  assert.deepEqual(routeOf(hrefOf('approval', held.id)), { page: 'approval', id: held.id });
});

// ── The page ─────────────────────────────────────────────────────────────────

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const words = { t: (key, values) => (values ? `${key} ${Object.values(values).join(' ')}` : key), i18n: { language: 'en' } };

function render(hash, view = {}, sent = []) {
  globalThis.location = { hash };
  const { App } = loadTs('src/phone/App.tsx', {
    'react-i18next': { useTranslation: () => words },
    './faces': { Face: () => null }, '../faces': { Face: () => null },
    './i18n': { speak: async () => {}, setBear() {}, flavorNow: () => ({}) }, '../i18n': { flavorNow: () => ({ signs: {} }) },
    './platform': { platform: { kind: 'android', install: () => ({ state: 'ready', steps: [] }) } }
  });
  const state = { ready: true, device: 'd1', name: 'Phone', storage: 'ok', link: 'connected', closed: null, lastContact: 0, snapshot, can: ['command', 'approve'], lang: 'en', offset: 0, pairing: null, ...view };
  const commands = new PhoneCommands({
    connection: { view: () => state, pairing: () => (state.device === null ? null : { deviceId: state.device, devicePublicKey: 'key-1' }), subscribe: () => () => {}, onOutcome: () => () => {}, send: () => true, kept: () => sent, keepOpen: async () => {} },
    now: () => 0, newId: () => 'made-up-id'
  });
  return renderToStaticMarkup(React.createElement(App, { connection: { view: () => state, subscribe: () => () => {} }, commands }));
}
/** What can be read: tags go, and what stood between them stays apart only if it did. */
const textOf = (html) => html.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&gt;/g, '>').replace(/&lt;/g, '<');
const buttons = (html) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attrs, label]) => ({ label: textOf(label), off: / disabled=""/.test(attrs) }));
const PAGE = hrefOf('approval', held.id);
const later = { ...held, until: Date.now() + 500_000 };
const holding = (more = {}) => ({ snapshot: { ...snapshot, approvals: [{ ...later, ...more }] } });

test('the page says who asks, where, exactly what, what it means, the agent\'s words and how long, in that order', () => {
  const command = 'git push\u202E origin\nrm -rf ./build <script>';
  const html = render(PAGE, holding({ helper: 'scout', action: { ...action, cwd: '/made-up/work\u200Bspace', reason: 'Publish it', input: { command, description: 'Publish it' } } }));
  const text = textOf(html);
  const order = ['phone.approval.helperOf Pig', 'Claude Code', '/made-up/workU+200Bspace', 'git pushU+202E origin', 'rm -rf ./build <script>', 'phone.approval.end',
    'phone.approval.means.command', 'phone.approval.agentSays', 'Publish it', 'phone.approval.timeLeft', 'phone.approval.allow', 'phone.approval.deny'];
  assert.deepEqual(order.map((part) => text.indexOf(part)).toSorted((a, b) => a - b), order.map((part) => text.indexOf(part)), text);
  assert.ok(order.every((part) => text.includes(part)), text);
  assert.equal(text.split('Publish it').length, 2, 'the reason is said once');
  assert.match(html, /<span class="cp">U\+202E<\/span>/);
  assert.doesNotMatch(html, /\u202E|\u200B|<script/);
  // Off until the end has been seen and it has stood for a second; saying no is not held back.
  assert.deepEqual(buttons(html), [{ label: 'phone.approval.allow', off: true }, { label: 'phone.approval.deny', off: false }]);
  assert.match(text, /phone\.approval\.allowWaits/);
});

test('a screen reader hears the time left by the minute, not the seconds counting down', () => {
  const html = render(PAGE, holding({ until: Date.now() + 150_000 }));
  const [, line] = html.match(/<p class="left">(.*?)<\/p>/);
  assert.match(line, /^<span aria-hidden="true">phone\.approval\.timeLeft 2 (29|30)<\/span><span class="sr-only">phone\.approval\.timeLeftMinutes 3<\/span>$/);
});

test('identical requests are counted, and each tool has its own sentence', () => {
  assert.match(textOf(render(PAGE, holding({ same: 3 }))), /phone\.approval\.same 3/);
  assert.doesNotMatch(render(PAGE, holding()), /phone\.approval\.same/);
  const of = (tool, input, engine = 'claude') => textOf(render(PAGE, holding({ tool, engine, action: { ...action, input } })));
  assert.match(of('Edit', { file_path: '/a', old_string: 'x', new_string: 'y' }), /phone\.approval\.means\.file/);
  assert.match(of('mcp__mail__send', { to: 'a' }), /phone\.approval\.means\.mcp mail send/);
  assert.match(of('Teleport', {}), /phone\.approval\.means\.other/);
  assert.match(of('Bash', { command: 'echo \u05D0' }), /phone\.approval\.rtl/);
  assert.match(of('Write', { file_path: '/a', content: '' }), /phone\.approval\.empty/);
});

test('without the whole action there is nothing to allow', () => {
  const odd = render(PAGE, holding({ action: { ...action, input: 'not named values' } }));
  assert.deepEqual(buttons(odd).map((b) => b.label), ['phone.approval.deny']);
  assert.match(textOf(odd), /phone\.approval\.cannotShow/);
  const deep = render(PAGE, holding({ tool: 'mcp__a__b', action: { ...action, input: { a: JSON.parse('['.repeat(50_000) + ']'.repeat(50_000)) } } }));
  assert.deepEqual(buttons(deep).map((b) => b.label), ['phone.approval.deny']);
  assert.match(textOf(deep), /phone\.approval\.cannotShow/);
  // A phone without the permission sees that somebody waits, and not what for, not even the tool.
  const reading = { can: [], snapshot: { ...snapshot, approvals: [{ ...later, tool: 'SecretTool', action: undefined }] } };
  const page = render(PAGE, reading);
  assert.deepEqual(buttons(page), []);
  assert.match(textOf(page), /phone\.approval\.noPermission/);
  assert.doesNotMatch(page, /SecretTool/);
  assert.doesNotMatch(render('#/', reading), /SecretTool/);
});

test('offline, nothing can be answered, and a saved page has no contents', () => {
  assert.ok(buttons(render(PAGE, { ...holding(), link: 'offline' })).every((b) => b.off));
  const saved = render(PAGE, { link: 'offline', ...holding({ action: undefined }) });
  assert.match(textOf(saved), /phone\.approval\.reconnect/);
});

test('the page says that the agent is paused or stopped, and leads to where to resume', () => {
  const held = holding();
  for (const set of [{ paused: true, stopping: false }, { paused: false, stopping: true }]) {
    const html = render(PAGE, { snapshot: { ...held.snapshot, controls: [{ agent: 'pig', steers: 0, ...set }] } });
    assert.match(textOf(html), /phone\.approval\.paused/);
    assert.match(html, new RegExp(`<p id="allow-held" class="notice">.*href="${hrefOf('agent', 'pig')}"`));
    assert.match(html, /data-allow="true" disabled="" aria-describedby="allow-held"/);
    assert.match(html, /<p id="allow-waits" class="quiet" style="visibility:hidden">/);
    assert.deepEqual(buttons(html), [{ label: 'phone.approval.allow', off: true }, { label: 'phone.approval.deny', off: false }]);
  }
  assert.doesNotMatch(render(PAGE, held), /phone\.approval\.paused/);
});

test('a request whose time has run out can\'t be allowed', () => {
  const html = render(PAGE, holding({ until: Date.now() - 1 }));
  assert.match(textOf(html), /phone\.approval\.why\.timed-out/);
  assert.deepEqual(buttons(html), []);
});

const REASONS = ['needs-more', 'cannot-show', 'not-proven', 'no-hook', 'engine', 'at-desk', 'timed-out', 'not-held', 'dropped'];

test('every reason the computer has to be used is listed, with its words and no buttons', () => {
  for (const why of REASONS) {
    const only = { snapshot: { ...snapshot, approvals: [], needs: [{ id: 'need-1', kind: 'terminal', agent: 'pig', since: 0, why }] } };
    for (const page of ['#/', '#/agent/pig']) {
      const html = render(page, only);
      assert.ok(textOf(html).includes(`phone.approval.why.${why}`), `${why} on ${page}`);
      assert.ok(!buttons(html).some((b) => b.label.startsWith('phone.approval.')), why);
    }
  }
});

test('a need for an approval leads to its page, from home and from the agent', () => {
  assert.match(render('#/'), new RegExp(`href="${PAGE}"`));
  assert.match(render('#/agent/pig'), new RegExp(`href="${PAGE}"`));
});

test('once the request is gone the page says how the answer went, and stamps only what was applied', () => {
  const gone = { snapshot: { ...snapshot, approvals: [], needs: [] } };
  const sent = (stage, more = {}) => [{ id: 'made-up-command', a: 'approve', slot: `approve ${held.id}`, page: held.id, decision: 'allow', at: 0, stage, ...more }];
  const handed = render(PAGE, gone, sent('acknowledged', { detail: { handed: true } }));
  assert.match(textOf(handed), /phone\.approval\.handed/);
  assert.doesNotMatch(handed, /class="stamp"/);
  assert.match(render(PAGE, gone, sent('applied', { detail: { handed: true } })), /class="stamp"/);
  assert.match(textOf(render(PAGE, gone, sent('unknown'))), /phone\.approval\.unknown/);
  assert.match(textOf(render(PAGE, gone)), /phone\.gone/);
});

test('an answer that was taken isn\'t followed by the reason of some other prompt', () => {
  const other = { id: 'need-2', kind: 'terminal', agent: 'pig', since: 0, why: 'cannot-show' };
  const view = { snapshot: { ...snapshot, approvals: [], needs: [other] } };
  const sent = (stage, more = {}) => [{ id: 'made-up-command', a: 'approve', slot: `approve ${held.id}`, page: held.id, decision: 'allow', at: 0, stage, ...more }];
  const { reasonFor } = loadTs('src/shared/phoneClient/approval.ts');
  assert.equal(reasonFor(view.snapshot.needs, 'pig', undefined), 'cannot-show');
  assert.equal(reasonFor(view.snapshot.needs, 'pig', sent('refused', { reason: 'gone' })[0]), 'cannot-show');
  for (const stage of ['sending', 'acknowledged', 'applied', 'unknown']) assert.equal(reasonFor(view.snapshot.needs, 'pig', sent(stage)[0]), undefined, stage);
  assert.equal(reasonFor(view.snapshot.needs, 'frog', undefined), undefined);
});

test('an answer refused because it was answered already isn\'t followed by an older prompt\'s reason', () => {
  const older = { id: 'need-2', kind: 'terminal', agent: 'pig', since: 0, why: 'timed-out' };
  const gone = { snapshot: { ...snapshot, approvals: [], needs: [older] } };
  const { reasonFor } = loadTs('src/shared/phoneClient/approval.ts');
  for (const by of ['desktop', 'phone']) assert.equal(reasonFor(gone.snapshot.needs, 'pig', { stage: 'refused', reason: 'answered', detail: { by } }), undefined, by);
});

test('the end counts as seen only once it has stayed in view', () => {
  const { gate, pass } = clock();
  gate.show('one', 'page');
  pass(1000);
  let there = true;
  // Flung past: in view for a moment, and gone at the next look.
  gate.look('one', () => there);
  pass(100);
  there = false;
  gate.look('one', () => there);
  pass(1000);
  assert.equal(gate.ready('one', 'page'), false, 'a fling past the end turned "allow" on');
  // Gone before anything looked again, as when the page is busy.
  there = true;
  gate.look('one', () => there);
  there = false;
  pass(1000);
  assert.equal(gate.ready('one', 'page'), false);
  // It stays. Further looks don't start the wait again.
  there = true;
  gate.look('one', () => there);
  pass(200);
  gate.look('one', () => there);
  assert.equal(gate.ready('one', 'page'), false);
  pass(100);
  assert.equal(gate.ready('one', 'page'), true);
});

test('a look at the end of an action that has been replaced or left counts for nothing', () => {
  const { gate, pass } = clock();
  gate.show('one', 'page');
  gate.look('one', () => true);
  gate.show('two', 'page');
  pass(1000);
  assert.equal(gate.ready('two', 'page'), false);
  gate.look('two', () => true);
  gate.close();
  gate.show('two', 'page');
  pass(1000);
  assert.equal(gate.ready('two', 'page'), false);
});

test('buttons that move other than by scrolling start the second again', () => {
  const { gate, pass } = clock();
  gate.show('one', 'page');
  gate.at('0,500 900');
  gate.sawEnd('one');
  pass(1000);
  gate.at('0,500 900');
  assert.equal(gate.ready('one', 'page'), true);
  gate.at('0,470 870');
  assert.equal(gate.ready('one', 'page'), false, 'it moved, and was still on');
  pass(999);
  assert.equal(gate.ready('one', 'page'), false);
  pass(1);
  assert.equal(gate.ready('one', 'page'), true);
});

test('the end is seen only inside what a pinch zoom shows', () => {
  const { inView } = loadTs('src/shared/phoneClient/approval.ts');
  const mark = { left: 12, top: 300, right: 308, bottom: 301 };
  const whole = { offsetLeft: 0, offsetTop: 0, width: 320, height: 700 };
  assert.equal(inView(mark, whole), true);
  assert.equal(inView({ ...mark, top: 710, bottom: 711 }, whole), false);
  assert.equal(inView({ ...mark, top: -5, bottom: -4 }, whole), false);
  // Zoomed four times: an eighth of the line, and then nowhere near it.
  assert.equal(inView(mark, { offsetLeft: 0, offsetTop: 200, width: 80, height: 175 }), false);
  assert.equal(inView(mark, { offsetLeft: 0, offsetTop: 0, width: 320, height: 175 }), false);
  assert.equal(inView(mark, { offsetLeft: 0, offsetTop: 200, width: 320, height: 175 }), true);
});

test('the hint keeps its room when "allow" turns on, so that nothing moves', () => {
  assert.match(render(PAGE, holding()), /<p id="allow-waits" class="quiet" style="visibility:visible">/);
  assert.match(render(PAGE, { ...holding(), link: 'offline' }), /<p id="allow-waits" class="quiet" style="visibility:hidden">/);
});

test('an action with a line too wide to be seen whole cannot be allowed', () => {
  const { gate, pass } = clock();
  gate.show('one', 'page');
  gate.sawEnd('one');
  pass(1000);
  gate.fits(false);
  assert.equal(gate.cut(), true);
  assert.equal(gate.ready('one', 'page'), false);
  gate.fits(true);
  assert.equal(gate.ready('one', 'page'), true);
});

test('relay-10: decide() refuses stale, disconnected, unpermitted, and notification states even with a permissive commands stub', () => {
  const makeStub = (viewOverride) => {
    const sent = [];
    return {
      sent,
      commands: {
        view: () => ({ device: 'd1', link: 'connected', can: ['command', 'approve'], offset: 0, snapshot, ...viewOverride }),
        send: (cmd) => (sent.push(cmd), true)
      }
    };
  };

  for (const [label, override] of [
    ['offline', { link: 'offline' }],
    ['connecting', { link: 'connecting' }],
    ['desktop-unavailable', { link: 'desktop-unavailable' }],
    ['missing approve grant', { can: ['command'] }],
    ['read-only grant', { can: [] }],
    ['sanitized action stripped', { snapshot: { ...snapshot, approvals: [{ ...held, action: undefined }] } }]
  ]) {
    const stub = makeStub(override);
    assert.equal(decide({ commands: stub.commands, now: () => 0, id: held.id, digest: 'DIGEST', decision: 'allow', ready: true }), false, label);
    assert.equal(decide({ commands: stub.commands, now: () => 0, id: held.id, digest: 'DIGEST', decision: 'deny', ready: false }), false, `${label} deny`);
    assert.equal(stub.sent.length, 0, label);
  }

  // Notification open route while disconnected/stale shows no approval buttons and sends nothing
  const notifHtml = render('#/open/alert-1', { link: 'connecting', can: [], snapshot: { ...snapshot, approvals: [{ ...held, action: undefined }] } });
  assert.deepEqual(buttons(notifHtml), []);
});

test('relay-10: agent output on approval page renders strictly as text with zero HTML or markdown link injection', () => {
  const xssCmd = 'echo "<img src=x onerror=alert(1)>" && [click](javascript:alert(1))';
  const html = render(PAGE, holding({
    action: {
      digest: 'DIGEST',
      cwd: '/tmp/<svg onload=alert(1)>',
      reason: '<iframe src="javascript:alert(1)"></iframe> [md](https://evil.example)',
      input: { command: xssCmd }
    }
  }));
  assert.doesNotMatch(html, /<img\b|<svg\b|<iframe\b|href="javascript:/i);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
  assert.match(html, /\[click\]\(javascript:alert\(1\)\)/);
});
