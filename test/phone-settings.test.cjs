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
        always: false, remoteApprovals: true, phones: [phoneRow], waiting: null, pairing: null, ...extra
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

    // A test alert is offered while alerts work; once they have stopped, the row says so
    assert.match(commandHtml, /data-phone-test-state="none"/, lang);
    assert.doesNotMatch(commandHtml, new RegExp(dict.settings.phone.row.alertsStopped), lang);
    const stoppedHtml = renderWith(['command'], { stopped: true });
    assert.doesNotMatch(stoppedHtml, /data-phone-test/, lang);
    assert.match(stoppedHtml, new RegExp(dict.settings.phone.row.alertsStopped), lang);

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
