'use strict';
// What Settings → スマホ decides by itself (components/settings/phoneSteps.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const {
  needsInviteCode,
  canShowPairQr,
  defaultReplaceId,
  replaceOptions,
  isPairingExpired,
  formatVerificationCode,
  problemOf,
  staleProblem,
  canGiveInstructions,
  nextCommandGrant,
  permissionSummaryKey
} = loadTs('src/renderer/src/components/settings/phoneSteps.ts');

test('invite code is required only on first enable before registration', () => {
  assert.equal(needsInviteCode({ on: false, registered: false }), true);
  assert.equal(needsInviteCode({ on: false, registered: true }), false);
  assert.equal(needsInviteCode({ on: true, registered: true }), false);
});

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
  assert.equal(staleProblem('invalid-invite', undefined, undefined), 'invalid-invite');
  assert.equal(staleProblem(null, 'damaged', undefined), null);
});

test('relay-09: phoneSteps command permission helpers grant/revoke command only and report summary key', () => {
  assert.equal(canGiveInstructions({ can: [] }), false);
  assert.equal(canGiveInstructions({ can: ['command'] }), true);
  assert.deepEqual(nextCommandGrant(true), ['command']);
  assert.deepEqual(nextCommandGrant(false), []);
  assert.equal(permissionSummaryKey({ can: [] }), 'settings.phone.row.viewOnly');
  assert.equal(permissionSummaryKey({ can: ['command'] }), 'settings.phone.permission.command');
});

test('relay-09: PhoneSection exposes desktop-only Instructions switch in EN & JA and keeps Approvals hidden', () => {
  const lookup = (obj, dotted) => dotted.split('.').reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), obj);
  for (const lang of ['en', 'ja']) {
    const dict = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/locales', lang, 'app.json'), 'utf8'));
    const t = (key, vars = {}) => {
      const raw = lookup(dict, key) ?? key;
      return String(raw).replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));
    };

    const renderWith = (can) => {
      const phoneRow = {
        id: 'p1', name: 'My iPhone', kind: 'ios', can, pairedAt: 1000, connected: true,
        alerts: { kinds: [], stopped: false }
      };
      const state = {
        floor: false, on: true, registered: true, sealing: 'ready', relayStatus: 'connected',
        always: false, phones: [phoneRow], waiting: null, pairing: null
      };
      let stateCall = 0;
      const ReactStub = {
        ...React,
        useState(init) {
          const idx = stateCall++;
          const val = typeof init === 'function' ? init() : init;
          return [idx === 0 ? state : val, () => {}];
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

    const viewOnlyHtml = renderWith([]);
    assert.match(viewOnlyHtml, /data-phone-command-switch/, lang);
    assert.match(viewOnlyHtml, new RegExp(dict.settings.phone.permission.command), lang);
    assert.match(viewOnlyHtml, new RegExp(dict.settings.phone.row.viewOnly), lang);
    assert.match(viewOnlyHtml, new RegExp(`<span data-phone-command-switch="true"><button>${dict.common.off}</button></span>`), lang);
    // Approvals toggle MUST stay hidden until relay-10
    assert.doesNotMatch(viewOnlyHtml, new RegExp(dict.settings.phone.permission.approve), lang);
    assert.doesNotMatch(viewOnlyHtml, /data-phone-approve-switch/, lang);

    const commandHtml = renderWith(['command']);
    assert.match(commandHtml, new RegExp(`<span data-phone-command-switch="true"><button>${dict.common.on}</button></span>`), lang);
    assert.doesNotMatch(commandHtml, /data-phone-view-only/, lang);
    assert.doesNotMatch(commandHtml, new RegExp(dict.settings.phone.permission.approve), lang);
  }
});
