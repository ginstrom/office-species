'use strict';
// What Settings → スマホ and the title bar's phone button decide by themselves (components/settings/phoneSteps.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const {
  canShowPairQr,
  defaultReplaceId,
  replaceOptions,
  isPairingExpired,
  formatVerificationCode,
  problemOf,
  staleProblem,
  canGiveInstructions,
  canAnswerApprovals,
  nextCommandGrant,
  nextApprovalGrant,
  permissionSummaryKey,
  glanceOf,
  buttonOf,
  opensList,
  canTest
} = loadTs('src/renderer/src/components/settings/phoneSteps.ts');

test('QR pairing can only show when enabled, sealed, not an extra floor, and not waiting for confirm', () => {
  assert.equal(canShowPairQr({ floor: false, sealing: 'ready', on: true, waiting: null }), true);
  assert.equal(canShowPairQr({ floor: true, sealing: 'ready', on: true, waiting: null }), false);
  assert.equal(canShowPairQr({ floor: false, sealing: 'no-sealing', on: true, waiting: null }), false);
  assert.equal(canShowPairQr({ floor: false, sealing: 'ready', on: false, waiting: null }), false);
  assert.equal(canShowPairQr({ floor: false, sealing: 'ready', on: true, waiting: { request: 'r' } }), false);
});

test('replace selector offers optional replacement below cap and requires one at the 5-phone cap', () => {
  const one = [{ id: 'p1', name: 'Phone 1' }];
  assert.equal(defaultReplaceId([], 5), '');
  assert.equal(defaultReplaceId(one, 5), '');
  assert.deepEqual(replaceOptions(one, 5), { mustReplace: false, choices: one });

  const five = Array.from({ length: 5 }, (_, i) => ({ id: `p${i + 1}`, name: `Phone ${i + 1}` }));
  assert.equal(defaultReplaceId(five, 5), 'p1');
  assert.deepEqual(replaceOptions(five, 5), { mustReplace: true, choices: five });
});

test('pairing QR expiry and verification code formatting', () => {
  assert.equal(isPairingExpired(null, 1000), false);
  assert.equal(isPairingExpired({ url: 'u', qr: 'q', until: 2000 }, 1999), false);
  assert.equal(isPairingExpired({ url: 'u', qr: 'q', until: 2000 }, 2000), true);
  assert.equal(formatVerificationCode('123456'), '123 456');
  assert.equal(formatVerificationCode('1234'), '1234');
});

test('a problem is there to show whether or not the switch is on', () => {
  assert.equal(problemOf('not-saved', { error: undefined }), 'not-saved');
  assert.equal(problemOf(null, { error: 'damaged' }), 'damaged');
  assert.equal(problemOf(null, {}), null);
});

test('an answered problem goes when the state that had it no longer does', () => {
  assert.equal(staleProblem('not-saved', 'not-saved', undefined), null);
  assert.equal(staleProblem('not-saved', 'not-saved', 'not-saved'), 'not-saved');
  // One the state never carried stays until the person does something else.
  assert.equal(staleProblem('try-later', undefined, undefined), 'try-later');
  assert.equal(staleProblem(null, 'damaged', undefined), null);
});

test('relay-10: phoneSteps command & approval helpers enforce command dependency and cascade revocation', () => {
  assert.equal(canGiveInstructions({ can: [] }), false);
  assert.equal(canGiveInstructions({ can: ['command'] }), true);
  assert.equal(canAnswerApprovals({ can: [] }), false);
  assert.equal(canAnswerApprovals({ can: ['command'] }), false);
  assert.equal(canAnswerApprovals({ can: ['approve'] }), false);
  assert.equal(canAnswerApprovals({ can: ['command', 'approve'] }), true);

  assert.deepEqual(nextCommandGrant(true), ['command']);
  assert.deepEqual(nextCommandGrant(false), []);
  // Approvals require command; turning on approve without command grants nothing
  assert.deepEqual(nextApprovalGrant(true, []), []);
  assert.deepEqual(nextApprovalGrant(true, ['command']), ['command', 'approve']);
  assert.deepEqual(nextApprovalGrant(false, ['command', 'approve']), ['command']);
  assert.deepEqual(nextApprovalGrant(false, []), []);

  assert.equal(permissionSummaryKey({ can: [] }), 'settings.phone.row.viewOnly');
  assert.equal(permissionSummaryKey({ can: ['command'] }), 'settings.phone.permission.command');
  assert.equal(permissionSummaryKey({ can: ['command', 'approve'] }), 'settings.phone.permission.approve');
});

test('relay-10: PhoneSection exposes separate Approvals switch requiring Instructions and desktop-user warning in EN & JA', () => {
  const lookup = (obj, dotted) => dotted.split('.').reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), obj);
  for (const lang of ['en', 'ja']) {
    const dict = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/locales', lang, 'app.json'), 'utf8'));
    const t = (key, vars = {}) => {
      const raw = lookup(dict, key) ?? key;
      return String(raw).replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));
    };

    const renderWith = (can, extra = {}, asking = null) => {
      const phoneRow = {
        id: 'p1', name: 'My iPhone', kind: 'ios', can, pairedAt: 1000, connected: true,
        alerts: { kinds: ['decision'], stopped: extra.stopped === true }
      };
      const state = {
        floor: false, on: true, registered: true, sealing: 'ready', relayStatus: 'connected',
        always: false, remoteInstructions: true, remoteApprovals: true, phones: [phoneRow], waiting: null, pairing: null, ...extra
      };
      let stateCall = 0;
      const ReactStub = {
        ...React,
        useState(init) {
          const idx = stateCall++;
          const val = typeof init === 'function' ? init() : init;
          // The first is the section's state, the fourth the question it asks.
          return [idx === 0 ? state : idx === 3 ? asking : val, () => {}];
        },
        useEffect() {},
        useRef: (v) => ({ current: v }),
        useCallback: (fn) => fn
      };
      const { PhoneSection } = loadTs('src/renderer/src/components/settings/PhoneSection.tsx', {
        react: ReactStub,
        'react-i18next': { useTranslation: () => ({ t, i18n: { language: lang } }) },
        '../PixelButton': {
          PixelButton: ({ children, disabled, onClick }) => React.createElement('button', { disabled, onClick }, children)
        },
        './classicChrome': { settingsKit: { sectionHeadFlush: {}, sectionHeadTight: {} } },
        './classicBits': { classicInput: {} }
      });
      return renderToStaticMarkup(React.createElement(PhoneSection, { onShowKeepAwake: () => {} }));
    };

    // Files the system won't open: said as such, with only the full reset to press.
    const off = { on: false, registered: false, relayStatus: 'off', phones: [] };
    const unreadable = renderWith([], { ...off, sealing: 'unreadable' });
    assert.ok(dict.settings.phone.error.unreadable, lang);
    assert.match(unreadable, /data-phone-unreadable/, lang);
    assert.ok(unreadable.includes(`<button>${dict.settings.phone.reset}</button>`), lang);
    assert.doesNotMatch(unreadable, /data-phone-connect-box|data-phone-unsealed/, lang);
    // Its question says what that reset does, and a working setup keeps the usual one.
    const { resetAsk, resetAskUnreadable } = dict.settings.phone;
    assert.ok(resetAskUnreadable, lang);
    const asks = (extra) => renderWith([], extra, 'reset').match(/data-phone-confirm[^>]*><p[^>]*>([^<]*)</)[1].replaceAll('&#x27;', "'").replaceAll('&amp;', '&');
    assert.equal(asks({ ...off, sealing: 'unreadable' }), resetAskUnreadable, lang);
    assert.equal(asks({}), resetAsk, lang);
    const locked = renderWith([], { ...off, sealing: 'no-sealing' });
    assert.match(locked, /data-phone-unsealed/, lang);
    assert.ok(!locked.includes(`<button>${dict.settings.phone.reset}</button>`), lang);

    // After a full reset: that it is done, and whether the relay still has to be told
    for (const reset of ['done', 'untold']) {
      const html = renderWith([], { ...off, reset });
      assert.ok(dict.settings.phone.resetResult[reset], lang);
      assert.ok(html.replaceAll('&#x27;', "'").includes(dict.settings.phone.resetResult[reset]), `${lang} ${reset}`);
    }
    assert.doesNotMatch(renderWith([], off), /data-phone-reset/, lang);

    // A pairing that failed: to try again, and which phones went for it
    const failed = dict.settings.phone.pairingFailed;
    assert.ok(renderWith([], { pairingFailed: { replaced: [] } }).includes(failed.alone), lang);
    assert.ok(renderWith([], { pairingFailed: { replaced: ['Old Phone'] } }).includes(failed.replaced.replace('{{names}}', 'Old Phone')), lang);
    assert.doesNotMatch(renderWith([]), /data-phone-pairing-failed/, lang);

    // View-only phone: command OFF, approve OFF and disabled
    const viewOnlyHtml = renderWith([]);
    assert.match(viewOnlyHtml, /data-phone-command-switch/, lang);
    assert.match(viewOnlyHtml, /data-phone-approve-switch/, lang);
    assert.match(viewOnlyHtml, new RegExp(dict.settings.phone.permission.command), lang);
    assert.match(viewOnlyHtml, new RegExp(dict.settings.phone.permission.approve), lang);
    assert.match(viewOnlyHtml, new RegExp(dict.settings.phone.row.viewOnly), lang);
    assert.match(viewOnlyHtml, new RegExp(`<span data-phone-command-switch="true"><button>${dict.common.off}</button></span>`), lang);
    assert.match(viewOnlyHtml, new RegExp(`<span data-phone-approve-switch="true"><button disabled="">${dict.common.off}</button></span>`), lang);
    assert.doesNotMatch(viewOnlyHtml, /data-phone-always/, lang);

    // Command-only phone: command ON, approve OFF and enabled
    const commandHtml = renderWith(['command']);
    assert.match(commandHtml, new RegExp(`<span data-phone-command-switch="true"><button>${dict.common.on}</button></span>`), lang);
    assert.match(commandHtml, new RegExp(`<span data-phone-approve-switch="true"><button>${dict.common.off}</button></span>`), lang);
    assert.doesNotMatch(commandHtml, /data-phone-view-only/, lang);
    assert.doesNotMatch(commandHtml, /data-phone-always/, lang);

    // Approving phone: both switches ON, always & approvalsAtDesk rendered
    const approveHtml = renderWith(['command', 'approve'], { approvalsAtDesk: true });
    assert.match(approveHtml, new RegExp(`<span data-phone-command-switch="true"><button>${dict.common.on}</button></span>`), lang);
    assert.match(approveHtml, new RegExp(`<span data-phone-approve-switch="true"><button>${dict.common.on}</button></span>`), lang);
    assert.match(approveHtml, new RegExp(dict.settings.phone.permission.approve), lang);
    assert.match(approveHtml, /data-phone-always/, lang);
    assert.match(approveHtml, /data-phone-at-desk/, lang);

    // A build without remote approvals offers instructions only
    const offHtml = renderWith(['command'], { remoteApprovals: undefined });
    assert.match(offHtml, /data-phone-command-switch/, lang);
    assert.doesNotMatch(offHtml, /data-phone-approve-switch/, lang);
    assert.doesNotMatch(offHtml, new RegExp(dict.settings.phone.permission.approve), lang);

    // Alerts come in phase 3: a subscription on file is neither offered a test nor said to have stopped
    for (const html of [commandHtml, renderWith(['command'], { stopped: true })]) {
      assert.doesNotMatch(html, /data-phone-test/, lang);
      assert.doesNotMatch(html, new RegExp(dict.settings.phone.row.alertsStopped), lang);
    }

    // Floor process hides both switches
    const floorHtml = renderWith(['command', 'approve'], { floor: true });
    assert.doesNotMatch(floorHtml, /data-phone-command-switch/, lang);
    assert.doesNotMatch(floorHtml, /data-phone-approve-switch/, lang);

    // Warning text explicitly states approved commands run as the desktop user
    if (lang === 'en') {
      assert.match(dict.settings.phone.permission.approveAsk, /desktop user/i);
    } else {
      assert.match(dict.settings.phone.permission.approveAsk, /ユーザー権限/);
    }
  }
});

const glance = (over = {}) => ({ floor: false, on: true, problem: false, phones: 0, connected: 0, ...over });

/** The settings as drawn for one state. `cells` replaces what other `useState` calls hold: 4 is "a code was shown". */
function drawSettings(lang, extra = {}, cells = {}) {
  const dict = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/locales', lang, 'app.json'), 'utf8'));
  const t = (key, vars = {}) => String(key.split('.').reduce((acc, part) => acc?.[part], dict) ?? key)
    .replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));
  const state = {
    floor: false, on: true, registered: true, sealing: 'ready', relayStatus: 'connected',
    always: false, phones: [], waiting: null, pairing: null, test: null, ...extra
  };
  let call = 0;
  const { PhoneSection } = loadTs('src/renderer/src/components/settings/PhoneSection.tsx', {
    react: {
      ...React,
      useState(init) {
        const at = call++;
        return [at === 0 ? state : at in cells ? cells[at] : typeof init === 'function' ? init() : init, () => {}];
      },
      useEffect() {},
      useRef: (v) => ({ current: v }),
      useCallback: (fn) => fn
    },
    'react-i18next': { useTranslation: () => ({ t, i18n: { language: lang } }) },
    '../PixelButton': { PixelButton: ({ children, disabled }) => React.createElement('button', { disabled }, children) },
    './classicChrome': { settingsKit: { sectionHeadFlush: {}, sectionHeadTight: {} } },
    './classicBits': { classicInput: {} }
  });
  const html = renderToStaticMarkup(React.createElement(PhoneSection, { onShowKeepAwake: () => {} }))
    .replaceAll('&#x27;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&');
  return { html, words: dict.settings.phone, t };
}

const aPhone = (more) => ({
  id: more.id ?? 'p1', name: 'Phone', kind: 'android', mode: 'full', can: [], pairedAt: 1, connected: false,
  alerts: { kinds: ['decision'], stopped: true }, ...more
});

for (const lang of ['en', 'ja']) {
  test(`native-11: getting the app is said in words, with no code, before the pairing code (${lang})`, () => {
    for (const extra of [{ on: false, relayStatus: 'off' }, {}, { pairing: { url: 'x', qr: '<svg/>', until: Date.now() + 60_000 } }]) {
      const { html, words } = drawSettings(lang, extra);
      assert.ok(words.app.notOut, lang);
      assert.ok(html.includes(words.app.title) && html.includes(words.app.notOut), lang);
      assert.equal(html.split('<img').length - 1, extra.pairing ? 1 : 0, 'the only picture is the pairing code');
      if (extra.pairing) assert.ok(html.indexOf(words.app.notOut) < html.indexOf(words.pair.scan) && html.indexOf(words.pair.scan) < html.indexOf('<img'));
    }
  });

  test(`native-11: each phone says what it can do, and nothing of phase 3 or later is offered (${lang})`, () => {
    const phones = [
      aPhone({ id: 'a', mode: 'full', kind: 'ios', can: ['command', 'approve'] }),
      aPhone({ id: 'b', mode: 'limited' }),
      aPhone({ id: 'c', mode: 'view-only' })
    ];
    const { html, words } = drawSettings(lang, { phones, approvalsAtDesk: true });
    for (const mode of [words.mode.full, words.mode.limited, words.mode.viewOnly, words.mode.lookOnly]) assert.ok(mode && html.includes(mode), `${lang} ${mode}`);
    assert.equal(html.split(words.mode.reported).length - 1, 1, 'said of the iPhone only');
    assert.doesNotMatch(html, /data-phone-command-switch|data-phone-approve-switch|data-phone-test|data-phone-always|data-phone-at-desk/, lang);
    for (const gone of [words.permission.command, words.permission.approve, words.test.send, words.row.alertsStopped]) assert.ok(!html.includes(gone), `${lang} ${gone}`);
  });

  test(`native-11: a phone with an old app is to be updated (${lang})`, () => {
    const { html, words } = drawSettings(lang, { oldApp: true });
    assert.ok(words.oldApp && html.includes(words.oldApp), lang);
    assert.doesNotMatch(drawSettings(lang).html, /data-phone-old-app/);
  });

  test(`native-11: a used-up code has words of its own, offers a new one, and names what was removed (${lang})`, () => {
    const used = drawSettings(lang, { pairingFailed: { replaced: [], codeUsed: true } }, { 4: true });
    const { codeUsed, alone } = used.words.pairingFailed;
    assert.ok(codeUsed && used.html.includes(codeUsed), lang);
    assert.ok(!used.html.includes(alone), lang);
    assert.ok(!used.html.includes(used.words.pair.expired), 'the code did not run out');
    assert.ok(used.html.includes(`<button>${used.words.pair.refresh}</button>`), lang);
    const both = drawSettings(lang, { pairingFailed: { replaced: ['Old Phone'], codeUsed: true } });
    assert.ok(both.html.includes(codeUsed) && both.html.includes(both.t('settings.phone.pairingFailed.replacedToo', { names: 'Old Phone' })), lang);
    assert.ok(drawSettings(lang, {}, { 4: true }).html.includes(used.words.pair.expired), 'a code that ran out still says so');
  });
}

test('the phone button says how things are, a problem first', () => {
  assert.deepEqual(buttonOf(glance()), { mark: 'none', label: 'phoneButton.connect' });
  assert.deepEqual(buttonOf(glance({ phones: 2 })), { mark: 'paired', label: 'phoneButton.phones' });
  assert.deepEqual(buttonOf(glance({ phones: 2, connected: 1 })), { mark: 'connected', label: 'phoneButton.connected', count: 1 });
  assert.deepEqual(buttonOf(glance({ phones: 1, connected: 1, problem: true })), { mark: 'problem', label: 'phoneButton.problem' });
});

test('the state the windows are told gives the button the same', () => {
  const state = { floor: false, on: true, phones: [{ connected: true }, { connected: false }] };
  assert.deepEqual(glanceOf(state), glance({ phones: 2, connected: 1 }));
  assert.equal(glanceOf({ ...state, error: 'failed' }).problem, true);
});

test('the button lists the phones, and with none paired and no problem opens the settings', () => {
  assert.equal(opensList({ phones: [] }), false);
  assert.equal(opensList({ phones: [{ id: 'p' }] }), true);
  assert.equal(opensList({ phones: [], error: 'damaged' }), true);
});

test('a test alert is offered for a phone that has alerts on, while phone access is on', () => {
  const on = { alerts: { kinds: ['decision'], stopped: false } };
  assert.equal(canTest(on, true), true);
  assert.equal(canTest(on, false), false);
  assert.equal(canTest({ alerts: { kinds: [], stopped: false } }, true), false);
  assert.equal(canTest({ alerts: { kinds: ['decision'], stopped: true } }, true), false);
});

test('an unreachable relay is a problem for the button; reconnecting is not', () => {
  const state = { floor: false, on: true, relayStatus: 'unavailable', phones: [] };
  assert.equal(glanceOf(state).problem, true);
  assert.equal(opensList(state), true);
  assert.equal(glanceOf({ ...state, relayStatus: 'reconnecting' }).problem, false);
});

/** Renders the open list of the title bar's button, and gives its buttons by their words. */
function phoneList(over = {}) {
  const phone = { id: 'p1', name: 'My iPhone', kind: 'ios', can: [], pairedAt: 1, connected: false, alerts: { kinds: [], stopped: false } };
  const state = { floor: false, on: false, registered: true, sealing: 'ready', relayStatus: 'off', always: false, phones: [phone], waiting: null, pairing: null, test: null, ...over };
  const values = [glanceOf(state), { from: { bottom: 0, right: 0 }, state }, undefined];
  const buttons = {};
  const calls = [];
  const was = { window: global.window, document: global.document };
  global.document = { body: null };
  global.window = {
    innerWidth: 1000,
    dispatchEvent: (e) => { calls.push(e.detail.section); },
    cth: { phoneEnable: async (...args) => { calls.push(['enable', ...args]); return { state: { ...state, on: true } }; } }
  };
  let n = 0;
  const { PhoneButton } = loadTs('src/renderer/src/components/phone/PhoneButton.tsx', {
    react: { ...React, useState: () => [values[n++], () => {}], useEffect() {}, useRef: (v) => ({ current: v }), useCallback: (fn) => fn },
    'react-dom': { createPortal: (node) => node },
    'react-i18next': { useTranslation: () => ({ t: (k) => k, i18n: { language: 'en' } }) },
    '../PixelButton': { PixelButton: ({ children, onClick }) => { buttons[children] = onClick; return React.createElement('button', null, children); } },
    '../PixelPanel': { PixelPanel: ({ children }) => React.createElement('div', null, children) },
    '../settings/classicBits': { ToneDot: () => null, useEscapeToClose() {} }
  });
  const html = renderToStaticMarkup(React.createElement(PhoneButton, { style: {} }));
  return { html, buttons, calls, restore: () => Object.assign(global, was) };
}

test('"Turn it on" turns phone access on, registered or not, and sends nothing with it', async (t) => {
  for (const registered of [true, false]) {
    const list = phoneList({ registered });
    t.after(list.restore);
    await list.buttons['phoneButton.turnOn']();
    assert.deepEqual(list.calls, [['enable']]);
  }

  assert.equal(phoneList({ on: true, relayStatus: 'connected' }).buttons['phoneButton.turnOn'], undefined);
});

test('the list says that the relay cannot be reached', (t) => {
  const got = phoneList({ on: true, relayStatus: 'unavailable' });
  t.after(got.restore);
  assert.match(got.html, /settings\.phone\.relayStatus\.unavailable/);
});

/**
 * The section with a phone waiting to pair, kept between renders as React keeps it: a component starts over when its
 * place or its `key` changes. `push` is a state from the main process, a copy as it arrives over IPC.
 */
function confirming(phones, waiting = { request: 'r1', suggestedName: 'iPhone', kind: 'ios', check: '123456' }) {
  const state = {
    floor: false, on: true, registered: true, sealing: 'ready', relayStatus: 'connected', always: false,
    phones, waiting, pairing: null, test: null
  };
  const kept = new Map();
  let now;
  let effects;
  let shown;
  let push;
  let focused = 0;
  let changed = false;
  const calls = [];
  const cell = (first) => {
    const at = now.at++;
    if (!(at in now.cells)) now.cells[at] = first();
    return now.cells[at];
  };
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    ...React,
    useState(init) {
      const it = cell(() => ({ value: typeof init === 'function' ? init() : init }));
      return [it.value, (next) => { it.value = typeof next === 'function' ? next(it.value) : next; changed = true; }];
    },
    useRef: (first) => cell(() => ({ current: first })),
    useCallback: (fn) => cell(() => fn),
    useEffect(run, deps) {
      const it = cell(() => ({}));
      if (!same(it.deps, deps)) effects.push(run);
      it.deps = deps;
    }
  };
  const { PhoneSection } = loadTs('src/renderer/src/components/settings/PhoneSection.tsx', {
    react,
    'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } }) },
    '../PixelButton': { PixelButton: ({ children, disabled, onClick }) => React.createElement('button', { disabled, onClick }, children) },
    './classicChrome': { settingsKit: {} },
    './classicBits': { classicInput: {} }
  });

  const walk = (node, at, seen) => {
    if (Array.isArray(node)) return node.forEach((child, i) => walk(child, `${at}/${child?.key ?? i}`, seen));
    if (!React.isValidElement(node)) return undefined;
    if (typeof node.type === 'function') {
      const id = `${at}<${node.type.name}:${node.key}>`;
      seen.add(id);
      if (!kept.has(id)) kept.set(id, { cells: [] });
      now = kept.get(id);
      now.at = 0;
      return walk(node.type(node.props), id, seen);
    }
    if (node.ref) node.ref.current = { focus: () => { focused += 1; } };
    if (typeof node.type === 'string') shown.push(node);
    return walk(node.props.children, `${at}<${String(node.type)}:${node.key}>`, seen);
  };
  const render = () => {
    changed = false;
    const seen = new Set();
    [effects, shown] = [[], []];
    walk(React.createElement(PhoneSection, { onShowKeepAwake() {} }), '', seen);
    for (const id of kept.keys()) if (!seen.has(id)) kept.delete(id);
    for (const run of effects) run();
    if (changed) render(); // an effect set something
  };
  const find = (attribute) => shown.find((e) => attribute in e.props);
  const optionsOf = () => React.Children.toArray(find('data-phone-replace').props.children)
    .map(({ props }) => ({ value: props.value, words: props.children, disabled: props.disabled === true }));

  const was = global.window;
  global.window = {
    cth: {
      onPhoneChanged: (take) => { push = take; return () => {}; },
      phoneState: () => new Promise(() => {}),
      phoneConfirm: (asked) => { calls.push(asked); return new Promise(() => {}); }
    }
  };
  const pushed = (over = {}) => { push(structuredClone({ ...state, ...over })); render(); };
  render();
  pushed();
  return {
    push: pushed,
    name: () => find('data-phone-name').props.value,
    type: (value) => { find('data-phone-name').props.onChange({ target: { value } }); render(); },
    enter: () => find('data-phone-name').props.onKeyDown({ key: 'Enter', nativeEvent: {} }),
    replaces: () => find('data-phone-replace').props.value,
    choose: (value) => { find('data-phone-replace').props.onChange({ target: { value } }); render(); },
    options: optionsOf,
    pairButton: () => find('data-phone-pair').props.children.props,
    focused: () => focused,
    calls,
    restore: () => { global.window = was; }
  };
}

const paired = (...ids) => ids.map((id) => ({
  id, name: `Phone ${id}`, kind: 'ios', can: [], pairedAt: 1, connected: false, alerts: { kinds: [], stopped: false }
}));
const PLACEHOLDER = { value: '', words: 'settings.phone.confirm.replaceChoose', disabled: true };
const ADD = { value: '', words: 'settings.phone.confirm.replaceNone', disabled: false };

test('relay-11: a new state keeps the typed name and the phone to replace, and leaves the focus alone', (t) => {
  const step = confirming(paired('a', 'b', 'c', 'd', 'e'));
  t.after(step.restore);
  assert.equal(step.name(), 'iPhone');
  assert.equal(step.replaces(), 'a');
  step.type('My phone');
  step.choose('c');

  step.push({ always: true });
  assert.equal(step.name(), 'My phone');
  assert.equal(step.replaces(), 'c');
  assert.equal(step.focused(), 1);

  // Another phone asks: its own name, and the choice from the start.
  step.push({ waiting: { request: 'r2', suggestedName: 'Pixel', kind: 'android', check: '654321' } });
  assert.equal(step.name(), 'Pixel');
  assert.equal(step.replaces(), 'a');
  assert.equal(step.focused(), 2);
});

test('relay-11: when the phone to replace is gone at the limit, neither the button nor Enter pairs until one is chosen', (t) => {
  const step = confirming(paired('a', 'b', 'c', 'd', 'e'));
  t.after(step.restore);
  assert.ok(!step.options().some((o) => o.value === ''), 'nothing to choose while one is chosen');
  step.choose('c');

  step.push({ phones: paired('a', 'b', 'd', 'e', 'f') });
  assert.equal(step.replaces(), '');
  assert.deepEqual(step.options()[0], PLACEHOLDER);
  assert.equal(step.pairButton().disabled, true);
  step.enter();
  assert.deepEqual(step.calls, []);

  step.choose('f');
  assert.equal(step.pairButton().disabled, false);
  assert.ok(!step.options().some((o) => o.value === ''));
  step.enter();
  assert.deepEqual(step.calls, [{ request: 'r1', name: 'iPhone', replaceId: 'f' }]);
});

test('relay-11: reaching the limit while a phone waits asks which to replace', (t) => {
  const step = confirming(paired('a', 'b', 'c', 'd'));
  t.after(step.restore);
  step.push({ phones: paired('a', 'b', 'c', 'd', 'e') });
  assert.deepEqual(step.options()[0], PLACEHOLDER);
  step.enter();
  assert.deepEqual(step.calls, []);
});

test('relay-11: below the limit again, the phone is added and replaces nothing', (t) => {
  // The chosen one is the one that went.
  const chosen = confirming(paired('a', 'b', 'c', 'd', 'e'));
  t.after(chosen.restore);
  chosen.choose('c');
  chosen.push({ phones: paired('a', 'b', 'd', 'e') });
  assert.deepEqual(chosen.options()[0], ADD);
  assert.equal(chosen.replaces(), '');
  assert.equal(chosen.pairButton().disabled, false);
  chosen.enter();
  assert.deepEqual(chosen.calls, [{ request: 'r1', name: 'iPhone' }]);

  // Another one went, and the person had chosen none: the first was only the default.
  const untouched = confirming(paired('a', 'b', 'c', 'd', 'e'));
  t.after(untouched.restore);
  untouched.push({ phones: paired('a', 'b', 'd', 'e') });
  assert.equal(untouched.replaces(), '');

  // One the person chose stays chosen.
  const kept = confirming(paired('a', 'b', 'c', 'd', 'e'));
  t.after(kept.restore);
  kept.choose('b');
  kept.push({ phones: paired('a', 'b', 'd', 'e') });
  assert.equal(kept.replaces(), 'b');
});

/** The section as it is while something waits for the relay, or not. `answers`: what each call of the page answers. */
function section(over, { pending = 0, answers = {} } = {}) {
  const state = {
    floor: false, on: true, registered: true, sealing: 'ready', relayStatus: 'connected', always: false,
    phones: paired('p1'), waiting: null, pairing: null, test: null, ...over
  };
  const buttons = {};
  const calls = [];
  const sets = [];
  let n = 0;
  const { PhoneSection } = loadTs('src/renderer/src/components/settings/PhoneSection.tsx', {
    react: {
      ...React,
      // The first is the section's state, the third how many calls wait.
      useState(init) {
        const at = n++;
        const value = at === 0 ? state : at === 2 ? pending : typeof init === 'function' ? init() : init;
        return [value, (next) => { sets.push([at, next]); }];
      },
      useEffect() {}, useRef: (v) => ({ current: v }), useCallback: (fn) => fn
    },
    'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } }) },
    '../PixelButton': {
      PixelButton: ({ children, disabled, onClick }) => {
        buttons[children] = { disabled: disabled === true, onClick };
        return React.createElement('button', { disabled, onClick }, children);
      }
    },
    './classicChrome': { settingsKit: {} },
    './classicBits': { classicInput: {} }
  });
  const was = global.window;
  const cth = Object.fromEntries(['phoneEnable', 'phoneDisable', 'phoneNewCode', 'phoneRemove'].map((name) => [name, async () => {
    calls.push(name);
    return { state: { ...state, ...answers[name] } };
  }]));
  global.window = { cth };
  renderToStaticMarkup(React.createElement(PhoneSection, { onShowKeepAwake() {} }));
  return { buttons, calls, sets, restore: () => { global.window = was; } };
}

test('relay-11: turning off and Remove stay usable while something else waits, and nothing else does', (t) => {
  const on = section({}, { pending: 1 });
  t.after(on.restore);
  assert.equal(on.buttons['common.on'].disabled, false, 'the switch turns off');
  assert.equal(on.buttons['settings.phone.row.remove'].disabled, false);
  for (const other of ['settings.phone.connectPhone', 'settings.phone.row.rename', 'settings.phone.reset']) {
    assert.equal(on.buttons[other].disabled, true, other);
  }
  const off = section({ on: false }, { pending: 1 });
  t.after(off.restore);
  assert.equal(off.buttons['common.off'].disabled, true, 'turning on waits');
  assert.equal(section({ on: false }).buttons['common.off'].disabled, false);
});

test('relay-11: the page counts what waits, so one answer does not free it for another', async (t) => {
  const page = section({});
  t.after(page.restore);
  page.buttons['common.on'].onClick();
  await new Promise(setImmediate);
  let waits = 1; // something else
  const seen = page.sets.filter(([at]) => at === 2).map(([, next]) => { waits = next(waits); return waits; });
  assert.deepEqual(seen, [2, 1]);
});

test('relay-11: a code is asked for after turning on, unless phone access was turned off meanwhile', async (t) => {
  for (const [on, expected] of [[true, ['phoneEnable', 'phoneNewCode']], [false, ['phoneEnable']]]) {
    const page = section({ on: false, phones: [] }, { answers: { phoneEnable: { on } } });
    t.after(page.restore);
    page.buttons['settings.phone.connectPhone'].onClick();
    await new Promise(setImmediate);
    assert.deepEqual(page.calls, expected);
  }
});
