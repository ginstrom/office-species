'use strict';
// The rest of the phone app: what the screens ask of the platform (rendered on a stub), the storage on a
// stand-in for IndexedDB, and the service worker with a network that never answers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

// ── Screens ──────────────────────────────────────────────────────────────────

const words = { t: (key) => key, i18n: { language: 'en' } };
const snapshot = { office: { name: 'Made-up Office', lang: 'en' }, people: 0, needs: [], questions: [], approvals: [], jobs: [], agents: [], controls: [], features: {} };

function render(install, view, { hash = '', commands, alerts, kind = 'android' } = {}) {
  globalThis.location = { hash };
  const { App } = loadTs('src/phone/App.tsx', {
    'react-i18next': { useTranslation: () => words },
    './faces': { Face: () => null },
    '../faces': { Face: () => null },
    './i18n': { speak: async () => {}, setBear() {}, flavorNow: () => ({}) },
    '../i18n': { flavorNow: () => ({}) },
    './platform': { platform: { kind, install: () => install } }
  });
  const state = { ready: true, device: 'd1', name: 'Phone', storage: 'ok', link: 'connected', closed: null, lastContact: 0, snapshot, can: [], lang: 'en', offset: 0, pairing: null, ...view };
  return renderToStaticMarkup(React.createElement(App, {
    connection: { view: () => state, subscribe: () => () => {} },
    commands: commands?.(state),
    alerts
  }));
}
const unpaired = { device: null, link: 'idle', snapshot: null };

test('after pairing, a browser that could install the app shows how', () => {
  const page = render({ state: 'optional', steps: ['android.app'] }, {});
  assert.match(page, /native\.phone\.steps\.android\.app/);
  assert.doesNotMatch(render({ state: 'optional', steps: [] }, {}), /native\.phone\.setup\.title/);
  assert.doesNotMatch(render({ state: 'ready', steps: [] }, {}), /native\.phone\.setup\.title/);
});

test('a browser that can\'t be used is told so, and isn\'t offered pairing', () => {
  const page = render({ state: 'unsupported', steps: [] }, unpaired);
  assert.match(page, /phone\.pair\.unsupported/);
  assert.doesNotMatch(page, /<input|phone\.pair\.scan/);
});

test('iOS Safari tab can pair first, and installed Home Screen app offers fresh QR scan hint', () => {
  const safariConnect = render(
    { state: 'needs-install', steps: ['ios.home', 'ios.open', 'ios.scan'] },
    { ...unpaired, pairing: { step: 'confirm-connect' } },
    { kind: 'ios' }
  );
  assert.match(safariConnect, /phone\.pair\.connectIntro/);
  assert.match(safariConnect, /phone\.pair\.connect</);
  assert.doesNotMatch(safariConnect, /phone\.pair\.installTitle/);

  const installedUnpaired = render(
    { state: 'ready', steps: [] },
    unpaired,
    { kind: 'ios' }
  );
  assert.match(installedUnpaired, /phone\.pair\.iosInstalledHint/);
  assert.match(installedUnpaired, /phone\.pair\.scan/);
});

test('alerts are offered only after seeing the live office, and iOS Safari explains Add to Home Screen first', () => {
  const fakeAlerts = (state) => ({
    state: () => state,
    subscribe: () => () => {},
    set() {},
    forget: async () => {},
    dismissOffer() {}
  });
  const baseAlertState = { busy: false, on: [], stopped: false, problem: null, offerDismissed: false };
  const liveView = { alerts: { key: 'vapid-pub', kinds: [], stopped: false } };

  // Not offered while disconnected / stale / before welcome.
  assert.doesNotMatch(render({ state: 'ready', steps: [] }, { ...liveView, link: 'offline' }, { alerts: fakeAlerts(baseAlertState) }), /data-alerts-offer/);
  assert.doesNotMatch(render({ state: 'ready', steps: [] }, { link: 'connected', alerts: null }, { alerts: fakeAlerts(baseAlertState) }), /data-alerts-offer/);
  assert.doesNotMatch(render({ state: 'ready', steps: [] }, liveView, { alerts: fakeAlerts({ ...baseAlertState, offerDismissed: true }) }), /data-alerts-offer/);

  // Offered on live Home view for capable browsers.
  const androidLive = render({ state: 'optional', steps: [] }, liveView, { alerts: fakeAlerts(baseAlertState) });
  assert.match(androidLive, /data-alerts-offer/);
  assert.match(androidLive, /phone\.alerts\.offerTitle/);
  assert.match(androidLive, /phone\.alerts\.turnOn/);
  assert.match(androidLive, /phone\.alerts\.notNow/);

  // Permission denial renders guidance cleanly without hiding the office view.
  const deniedLive = render(
    { state: 'ready', steps: [] },
    liveView,
    { kind: 'ios', alerts: fakeAlerts({ ...baseAlertState, problem: { why: 'denied', steps: ['ios.alerts'] } }) }
  );
  assert.match(deniedLive, /phone\.alerts\.denied/);
  assert.match(deniedLive, /native\.phone\.steps\.ios\.alerts/);
  assert.match(deniedLive, /jobs\.closed|native\.tray\.jobs/);

  // Non-standalone iOS Safari explains Add to Home Screen before requesting permission.
  const safariLive = render(
    { state: 'needs-install', steps: ['ios.home', 'ios.open', 'ios.scan'] },
    liveView,
    { kind: 'ios', alerts: fakeAlerts(baseAlertState) }
  );
  assert.match(safariLive, /data-alerts-offer/);
  assert.match(safariLive, /phone\.alerts\.iosInstallTitle/);
  assert.match(safariLive, /phone\.alerts\.iosInstallBody/);
  assert.match(safariLive, /native\.phone\.steps\.ios\.home/);
  assert.doesNotMatch(safariLive, /phone\.alerts\.turnOn/);
});

test('saved data that couldn\'t be deleted is reported', () => {
  assert.match(render({ state: 'optional', steps: [] }, { storage: 'kept' }), /phone\.forgetFailed/);
});

test('QR invitation prompts to tap Connect when unpaired, and prompts to replace when already paired', () => {
  const connectHtml = render({ state: 'optional', steps: [] }, { ...unpaired, pairing: { step: 'confirm-connect' } });
  assert.match(connectHtml, /phone\.pair\.connectIntro/);
  assert.match(connectHtml, /phone\.pair\.connect</);
  assert.doesNotMatch(connectHtml, /phone\.pair\.connecting/);

  const replaceHtml = render({ state: 'ready', steps: [] }, { device: 'd1', name: 'Office A', pairing: { step: 'confirm-replace', currentName: 'Office A' } });
  assert.match(replaceHtml, /phone\.pair\.replaceTitle/);
  assert.match(replaceHtml, /phone\.pair\.replaceConfirm/);
  assert.match(replaceHtml, /common\.cancel/);

  const checkHtml = render({ state: 'ready', steps: [] }, { ...unpaired, pairing: { step: 'check', check: '482910' } });
  assert.match(checkHtml, /482910/);
  assert.match(checkHtml, /phone\.pair\.compare/);
});

const lookup = (obj, dotted) => dotted.split('.').reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), obj);
/** The app with a language's real words. */
const renderLang = (lang, view, hash = '') => {
  const dict = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/locales', lang, 'app.json'), 'utf8'));
  const t = (key, vars = {}) => {
    const raw = lookup(dict, key) ?? key;
    return String(raw).replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));
  };
  globalThis.location = { hash };
  const { App } = loadTs('src/phone/App.tsx', {
    'react-i18next': { useTranslation: () => ({ t, i18n: { language: lang } }) },
    './faces': { Face: () => null },
    '../faces': { Face: () => null },
    './i18n': { speak: async () => {}, setBear() {}, flavorNow: () => ({}) },
    '../i18n': { flavorNow: () => ({}) },
    './platform': { platform: { kind: 'android', install: () => ({ state: 'ready', steps: [] }) } }
  });
  const state = { ready: true, device: 'd1', name: 'Phone', storage: 'ok', link: 'connected', closed: null, lastContact: Date.UTC(2026, 0, 1, 12, 0), snapshot, can: [], lang, offset: 0, pairing: null, ...view };
  return renderToStaticMarkup(React.createElement(App, { connection: { view: () => state, subscribe: () => () => {} } }));
};

test('the page says which end is too old, in both EN and JA, and only while it isn\'t connected', () => {
  const both = {
    en: { app: /role="alert">This page is an old version\. Close it and open it again\.</, computer: /role="alert">Update the app on your computer</ },
    ja: { app: /role="alert">このページは古いバージョンです。一度閉じて、開き直してください。</, computer: /role="alert">パソコンのアプリを更新してください</ }
  };
  const asleep = { en: /Check that it&#x27;s awake/, ja: /スリープしておらず/ };
  for (const lang of ['en', 'ja']) {
    for (const update of ['app', 'computer']) {
      const text = both[lang][update];
      const other = both[lang][update === 'app' ? 'computer' : 'app'];
      for (const view of [
        { link: 'desktop-unavailable' }, { link: 'connecting' },
        { link: 'idle', device: null, snapshot: null, pairing: { step: 'failed', why: 'code' } }
      ]) {
        const html = renderLang(lang, { ...view, update });
        assert.match(html, text);
        assert.doesNotMatch(html, other);
        assert.doesNotMatch(html, asleep[lang]);
      }
      // The office seen before stays in view, as old.
      assert.match(renderLang(lang, { link: 'desktop-unavailable', update }), /class="old"/);
    }
    assert.match(renderLang(lang, { link: 'desktop-unavailable', update: null }), asleep[lang]);
  }
});

test('relay and offline error states render in both EN and JA, and stale views keep actions disabled', () => {
  for (const [lang, expectedDesktop, expectedRelay, expectedRemoved] of [
    ['en', /Can&#x27;t reach your computer\. Check that it&#x27;s awake and Office Species is open\./, /relay service is temporarily unavailable/i, /This phone has been removed/],
    ['ja', /パソコンに接続できません。スリープしておらず、Office Species が開いているか確認してください。/, /中継サービスに一時的に接続できません/, /このスマホは登録を解除されました/]
  ]) {
    const desktopHtml = renderLang(lang, { link: 'desktop-unavailable' });
    assert.match(desktopHtml, expectedDesktop, lang);
    assert.match(desktopHtml, /class="old"/, lang);
    const relayHtml = renderLang(lang, { link: 'relay-unavailable' });
    assert.match(relayHtml, expectedRelay, lang);
    const quotaHtml = renderLang(lang, { link: 'quota-exceeded' });
    assert.match(quotaHtml, lang === 'en' ? /busy right now/i : /混み合っています/, lang);
    const removedHtml = renderLang(lang, { device: null, snapshot: null, link: 'removed' });
    assert.match(removedHtml, expectedRemoved, lang);
    // Refused by the relay: it may have been removed, and forgetting the office is at hand.
    const refusedHtml = renderLang(lang, { link: 'refused' });
    assert.match(refusedHtml, lang === 'en' ? /Can&#x27;t reach this computer\. If this phone was removed on the computer, pair it again\./ : /このパソコンに接続できません。パソコンでこのスマホを削除した場合は、もう一度ペアリングしてください。/, lang);
    assert.match(refusedHtml, /class="old"/, lang);
    const forget = lang === 'en' ? /<button[^>]*>Forget this office<\/button>/ : /<button[^>]*>このオフィスを忘れる<\/button>/;
    assert.match(refusedHtml, forget, lang);
    assert.doesNotMatch(relayHtml, forget, lang);
    const offlineHtml = renderLang(lang, { link: 'offline' });
    assert.match(offlineHtml, lang === 'en' ? /Last contact/ : /最終接続/, lang);
    assert.match(offlineHtml, /class="old"/, lang);
  }
});

test('a job the phone was not sent may still be on the computer, and the jobs list says once how many there are', () => {
  const shortened = { ...snapshot, office: { ...snapshot.office, left: 48 } };
  for (const [lang, over, tooLarge, count] of [
    ['en', /It finished or was removed/, /too large to show everything on the phone\. This job may still be on the computer/, /Jobs not shown on this phone: 48/g],
    ['ja', /終わったか、削除されました/, /スマホにはすべてを表示できません。この案件は、まだパソコンにあるかもしれません/, /スマホに表示していない案件：48件/g]
  ]) {
    const missing = renderLang(lang, { snapshot: shortened }, '#/job/job-1');
    assert.match(missing, tooLarge, lang);
    assert.doesNotMatch(missing, over, lang);
    for (const office of [snapshot.office, { ...snapshot.office, left: 0 }]) {
      const gone = renderLang(lang, { snapshot: { ...snapshot, office } }, '#/job/job-1');
      assert.match(gone, over, lang);
      assert.doesNotMatch(gone, tooLarge, lang);
      assert.doesNotMatch(renderLang(lang, { snapshot: { ...snapshot, office } }), /not shown on this phone|表示していない案件/, lang);
    }
    // Only jobs are left out: an agent or a question that isn't there is over.
    for (const hash of ['#/agent/nobody', '#/question/none']) assert.match(renderLang(lang, { snapshot: shortened }, hash), over, `${lang} ${hash}`);
    assert.equal(renderLang(lang, { snapshot: shortened }).match(count)?.length, 1, lang);
  }
});

// ── What a phone with permission can press ───────────────────────────────────

const { PhoneCommands } = loadTs('src/shared/phoneClient/commands.ts');
const ref = { q: 'Which one?', askedAt: 'then', labels: ['A', 'B'] };
const office = {
  ...snapshot,
  agents: [{ id: 'pig', name: 'Pig', character: 'pig', title: '', engine: 'claude', state: 'idle', bear: false, start: 's1' }],
  jobs: [{ id: 'job-1', title: 'Invoices', state: 'open', stage: 'working', openedAt: '2026-12-26T00:00:00Z', stopped: { agents: ['pig'], seq: 4 }, pieces: [], events: [] }],
  needs: [{ id: 'need-1', kind: 'question', since: 0, question: { taskId: 't', ref } }, { id: 'need-2', kind: 'question', since: 0, question: { taskId: 'u', ref: { q: '' } } }],
  questions: [
    { taskId: 't', ref, card: 'Ship', q: 'Which one?', options: [{ label: 'A' }, { label: 'B' }], earlier: [] },
    { taskId: 'u', ref: { q: '' }, card: 'Hidden', q: '[redacted]', earlier: [] }
  ],
  features: { claude: { stop: { state: 'available' } }, codex: { stop: { state: 'unavailable', reason: 'turned-off' } } }
};

/** A page of a phone that may give instructions, with what it has sent. */
function page(hash, view = {}, sent = []) {
  let commands;
  const html = render({ state: 'optional', steps: [] }, { snapshot: office, can: ['command'], ...view }, {
    hash,
    commands: (state) => (commands = new PhoneCommands({
      connection: { view: () => state, pairing: () => (state.device === null ? null : { deviceId: state.device, devicePublicKey: 'key-1' }), subscribe: () => () => {}, onOutcome: () => () => {}, send: () => true, kept: () => sent, keepOpen: async () => {} },
      now: () => 0, newId: () => 'made-up-id'
    }))
  });
  return { html, commands };
}
const buttons = (html) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attrs, words]) => ({ words: words.replace(/<[^>]+>/g, ''), off: attrs.includes('disabled') }));
const button = (html, words) => buttons(html).find((b) => b.words === words);
const HOME = '#/', AGENT = '#/agent/pig', QUESTION = '#/question/need-1', JOB = '#/job/job-1';

test('the bear can be asked from Home, an agent steered and stopped, a question answered, a job gone on with', () => {
  assert.ok(button(page(HOME).html, 'phone.command.tell.send'));
  const agent = page(AGENT).html;
  for (const words of ['phone.command.pause', 'phone.command.stop', 'phone.command.steer.send']) assert.ok(button(agent, words), words);
  const question = page(QUESTION).html;
  for (const words of ['A', 'B', 'phone.command.answer.send']) assert.ok(button(question, words), words);
  assert.doesNotMatch(question, /phone\.atComputer/);
  assert.ok(button(page(JOB).html, 'jobs.stopped.goOn'));
});

test('without the permission there is nothing to press', () => {
  for (const hash of [HOME, AGENT, QUESTION, JOB]) {
    const { html } = page(hash, { can: [] });
    assert.doesNotMatch(html, /<textarea|phone\.command\./, hash);
  }
  assert.match(page(QUESTION, { can: [] }).html, /phone\.atComputer/);
});

test('a question shown without its own words gets no answer controls', () => {
  const { html } = page('#/question/need-2');
  assert.doesNotMatch(html, /<textarea|phone\.command\./);
  assert.match(html, /phone\.atComputer/);
});

test('when it is not connected every button is off', () => {
  for (const hash of [HOME, AGENT, QUESTION, JOB]) {
    const { html } = page(hash, { link: 'offline' });
    const commands = buttons(html).filter((b) => !b.words.startsWith('jobs.show'));
    assert.ok(commands.length && commands.every((b) => b.off), hash);
  }
});

test('stop, pause and notes are offered only where the engine can, and the reason shows otherwise', () => {
  const codex = { ...office, agents: [{ ...office.agents[0], engine: 'codex' }] };
  const { html } = page(AGENT, { snapshot: codex });
  assert.equal(button(html, 'phone.command.stop'), undefined);
  assert.equal(button(html, 'phone.command.pause'), undefined);
  assert.match(html, /engineFeatures\.reason\.turned-off/);
  assert.doesNotMatch(html, /<textarea/);
});

test('how far a command got is shown, also after its question is gone', () => {
  const sent = (stage, more = {}) => [{ id: 'c1', a: 'answer', slot: 'answer t ["Which one?","then",null]', page: 'need-9', at: 0, stage, ...more }];
  for (const stage of ['sending', 'acknowledged', 'applied', 'unknown']) {
    assert.match(page('#/question/need-9', {}, sent(stage)).html, new RegExp(`phone\\.command\\.stage\\.${stage}`), stage);
  }
  const refused = page('#/question/need-9', {}, sent('refused', { reason: 'answered', detail: { by: 'desktop', at: '2026-12-26T09:00:00Z' } })).html;
  assert.match(refused, /phone\.command\.answeredDesktop/);
  assert.doesNotMatch(refused, /phone\.gone/);
  const stop = [{ id: 'c2', a: 'stop', slot: 'stop pig', at: 0, stage: 'acknowledged' }];
  assert.match(page(AGENT, {}, stop).html, /phone\.command\.nextTurn/);
});

test('relay-09: offline disables textareas too, disconnect shows Checking whether your answer arrived in EN/JA even when can is empty, and unknown requires human review', () => {
  const { html: offlineHtml } = page(HOME, { link: 'offline' });
  assert.match(offlineHtml, /<textarea[^>]*disabled/);

  const ansSlot = `answer t ${JSON.stringify([ref.q, ref.askedAt, ref.nth, ref.labels])}`;
  const checkingSent = [{ id: 'c1', a: 'answer', slot: ansSlot, page: 'need-1', at: 0, stage: 'sending', checking: true }];
  // Even when PhoneConnection cleared `can: []` on disconnect, checking notice stays visible
  const { html: disconnectedHtml } = page(QUESTION, { link: 'offline', can: [] }, checkingSent);
  assert.match(disconnectedHtml, /phone\.command\.checking/);

  // Unknown renders review notice + confirmation button (and EN/JA translations exist)
  const unknownSent = [{ id: 'c1', a: 'answer', slot: ansSlot, page: 'need-1', at: 0, stage: 'unknown' }];
  const { html: unknownHtml } = page(QUESTION, { link: 'connected', can: ['command'] }, unknownSent);
  assert.match(unknownHtml, /phone\.command\.unknownReview/);
  assert.match(unknownHtml, /phone\.command\.reviewConfirm/);
  assert.equal(button(unknownHtml, 'phone.command.answer.send').off, true);

  for (const lang of ['en', 'ja']) {
    const dict = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/locales', lang, 'app.json'), 'utf8'));
    assert.ok(dict.phone.command.checking);
    assert.ok(dict.phone.command.unknownReview);
    assert.ok(dict.phone.command.reviewConfirm);
    if (lang === 'en') {
      assert.equal(dict.phone.command.checking, 'Checking whether your answer arrived.');
    }
  }
});

test('a new session is asked for only by the tap that confirms it, for this cut-off only', () => {
  const React = require('react');
  const cells = [];
  let cell = 0;
  const sent = [];
  const last = { id: 'c', a: 'go-on', stage: 'refused', reason: 'problems', detail: { problems: [{ agent: 'pig', kind: 'session' }, { agent: 'frog', kind: 'session' }] } };
  const commands = { list: () => [], subscribe: () => () => {}, busy: () => false, latest: () => last, send: (c) => { sent.push(c.fresh); return true; } };
  const { GoOnControls } = loadTs('src/phone/screens/Commands.tsx', {
    react: {
      ...React,
      useContext: () => ({ commands, view: { can: ['command'], link: 'connected' } }),
      useSyncExternalStore: (_, get) => get(),
      useState: (first) => { const i = cell++; if (!(i in cells)) cells[i] = first; return [cells[i], (next) => { cells[i] = next; }]; }
    },
    'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } }) }
  });
  const found = (node, out = []) => {
    if (Array.isArray(node)) for (const child of node) found(child, out);
    else if (node?.props) { if (node.type === 'button') out.push(node); found(node.props.children, out); }
    return out;
  };
  const press = (seq, words, nth = 0) => {
    cell = 0;
    const job = { id: 'j', state: 'open', stopped: { agents: ['pig', 'frog'], seq }, names: {} };
    found(GoOnControls({ job, snapshot: { agents: [] } })).filter((b) => b.props.children === words)[nth].props.onClick();
  };
  const fresh = (seq, nth = 0) => { press(seq, 'jobs.stopped.fresh', nth); press(seq, 'jobs.stopped.fresh', nth); };
  press(4, 'jobs.stopped.goOn');
  fresh(4);
  fresh(4, 1);
  press(4, 'jobs.stopped.goOn');
  fresh(9, 1);
  assert.deepEqual(sent, [undefined, ['pig'], ['pig', 'frog'], undefined, ['frog']]);
});

test('nothing sends on Enter, so the Enter that picks a kanji never does', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/phone/screens/Commands.tsx'), 'utf8');
  assert.doesNotMatch(src, /onKey|<form|<input/);
});

// ── What the app decides ─────────────────────────────────────────────────────

const model = loadTs('src/shared/phoneClient/model.ts');

test('a code is used wherever a browser can pair, including iOS Safari before Add to Home Screen', () => {
  assert.deepEqual(['ready', 'optional', 'needs-install', 'unsupported'].map((state) => loadTs('src/phone/mayPair.ts').mayPair({ state, steps: [] })), [true, true, true, false]);
});

test('the badge follows the office, and goes with it', () => {
  assert.equal(model.badgeFor({ ready: true, device: 'd', link: 'connected', snapshot: { people: 3 } }), 3);
  assert.equal(model.badgeFor({ ready: true, device: null, link: 'idle', snapshot: null }), 0);
  assert.equal(model.badgeFor({ ready: true, device: null, link: 'removed', snapshot: null }), 0);
  assert.equal(model.badgeFor({ ready: true, device: 'd', link: 'offline', snapshot: { people: 3 } }), null);
  assert.equal(model.badgeFor({ ready: false, device: null, link: 'idle', snapshot: null }), null);
});

test('a need finds its own agent\'s question', () => {
  const ref = { n: 1 };
  const questions = [{ taskId: 't', ref, agent: 'a', q: 'first' }, { taskId: 't', ref, agent: 'b', q: 'second' }];
  assert.equal(model.questionOf(questions, { agent: 'b', question: { taskId: 't', ref } }).q, 'second');
});

// ── Storage ──────────────────────────────────────────────────────────────────

const fakeIndexedDB = require('./fake-indexeddb.cjs');

const samplePairing = (deviceId = 'd1') => ({
  schemaVersion: 2,
  routeId: 'route_12345678',
  desktopPublicKey: 'A'.repeat(43),
  deviceId,
  channelId: `ch-${deviceId}`,
  devicePublicKey: 'B'.repeat(43),
  deviceSecretKey: 'C'.repeat(43),
  renewalToken: 'renew-token-123',
  pairedAt: 1000,
  pwaOrigin: 'https://phone.officespecies.com'
});

test('a database the browser closed is opened again and uses v2 schema', async (t) => {
  const indexed = fakeIndexedDB();
  globalThis.indexedDB = indexed;
  t.after(() => { delete globalThis.indexedDB; });
  const storage = loadTs('src/phone/storage.ts').createStorage();
  const pairing = samplePairing('d1');
  await storage.save(pairing);
  assert.equal(indexed.opened[0].name, 'office-species-phone');
  assert.equal(indexed.opened[0].version, 2);
  assert.deepEqual(indexed.stores.get('pairing').get('current'), pairing);
  indexed.opened[0].onclose();
  indexed.opened[0].close();
  assert.deepEqual((await storage.load()).pairing, pairing);
  // Closed without saying so.
  indexed.opened[1].close();
  assert.deepEqual((await storage.load()).pairing, pairing);
  assert.equal(indexed.opened.length, 3);
  assert.equal(await storage.forget('other'), false);
  assert.equal(await storage.forget(), true);
  assert.equal(await storage.load(), null);
});

test('a spent admission ticket is cleared from its own pairing only, and nothing else is', async (t) => {
  const indexed = fakeIndexedDB();
  globalThis.indexedDB = indexed;
  t.after(() => { delete globalThis.indexedDB; });
  const storage = loadTs('src/phone/storage.ts').createStorage();
  const pairing = samplePairing('d1');
  const withTicket = { ...pairing, channelTicket: 'cached-ticket', channelTicketExpiresAt: 2000 };
  await storage.spendTicket('d1');
  assert.equal(await storage.load(), null);
  await storage.save(withTicket);
  await storage.keepOpen('d1', [{ id: 'mine' }]);
  await storage.spendTicket('d2');
  assert.deepEqual(indexed.stores.get('pairing').get('current'), withTicket);
  await storage.spendTicket('d1');
  assert.deepEqual(indexed.stores.get('pairing').get('current'), pairing);
  assert.deepEqual((await storage.load()).open, [{ id: 'mine' }]);
});

test('open commands and sanitized view are kept with their own device only', async (t) => {
  const indexed = fakeIndexedDB();
  globalThis.indexedDB = indexed;
  t.after(() => { delete globalThis.indexedDB; });
  const storage = loadTs('src/phone/storage.ts').createStorage();
  const pairing = samplePairing('d1');
  await storage.save(pairing);
  await storage.keepOpen('d2', [{ id: 'other' }]);
  assert.equal((await storage.load()).open, undefined);
  await storage.keepOpen('d1', [{ id: 'mine' }]);
  const approval = { id: 'ap-1', agent: 'pig', engine: 'claude', tool: 'Bash', at: 1, until: 2, action: { digest: 'd', cwd: '/', input: { command: 'secret' } } };
  await storage.keep('d1', { snapshot: { ...snapshot, approvals: [approval] }, can: ['command'], lang: 'en', at: 123 });
  const loaded = await storage.load();
  assert.deepEqual(loaded.open, [{ id: 'mine' }]);
  assert.equal(loaded.view.at, 123);
  assert.equal(loaded.view.snapshot.approvals[0].action, undefined);
  assert.equal(JSON.stringify(indexed.stores.get('view').get('last')).includes('secret'), false);
  assert.equal(indexed.stores.get('view').get('last').savedAt, 123);
  // Replacing pairing clears previous view and open commands.
  await storage.save(samplePairing('d2'));
  const replaced = await storage.load();
  assert.equal(replaced.pairing.deviceId, 'd2');
  assert.equal(replaced.view, undefined);
  assert.equal(replaced.open, undefined);
});

test('a view still being written when the phone is forgotten is not left behind', async (t) => {
  const indexed = fakeIndexedDB();
  globalThis.indexedDB = indexed;
  t.after(() => { delete globalThis.indexedDB; });
  const storage = loadTs('src/phone/storage.ts').createStorage();
  const view = { snapshot, can: [], lang: 'en', at: 123 };
  await storage.save(samplePairing('d1'));
  await Promise.all([storage.keep('d1', view), storage.forget('d1')]);
  assert.equal(indexed.stores.get('view').get('last'), undefined);
  await Promise.all([storage.forget('d1'), storage.keep('d1', view)]);
  assert.equal(indexed.stores.get('view').get('last'), undefined);
});

test('prefs store saves minimal UI preferences without pairing and resets alertsOptIn on new pairing', async (t) => {
  globalThis.indexedDB = fakeIndexedDB();
  t.after(() => { delete globalThis.indexedDB; });
  const storage = loadTs('src/phone/storage.ts').createStorage();
  await storage.savePrefs({ lang: 'ja', alertsOptIn: true });
  assert.deepEqual(await storage.loadPrefs(), { lang: 'ja', alertsOptIn: true });
  await storage.save(samplePairing('d1'));
  assert.deepEqual(await storage.loadPrefs(), { lang: 'ja' });
});

// ── The service worker & Pages build ─────────────────────────────────────────

/** The worker's answer to a request for "/", and the delays it asked for. */
function worker({ fetch, copy }) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/phone/sw.js'), 'utf8').replace('__CACHE__', '"c"').replace('__FILES__', '["/"]');
  const on = {};
  const timers = [];
  new Function('self', 'caches', 'fetch', 'location', 'setTimeout', 'clearTimeout', 'Response', src)(
    { addEventListener: (name, cb) => { on[name] = cb; } },
    { match: async () => copy, open: async () => ({ put: async () => {} }) },
    fetch, { origin: 'https://x' }, (cb, ms) => timers.push({ cb, ms }), () => {}, { error: () => 'error' });
  let answer;
  on.fetch({ request: { url: 'https://x/', method: 'GET' }, respondWith: (p) => { answer = p; } });
  return { answer, timers, on };
}
const soon = () => new Promise((resolve) => setImmediate(resolve));

test('the worker gives its copy when the office doesn\'t answer for about three seconds', async () => {
  const { answer, timers } = worker({ fetch: () => new Promise(() => {}), copy: 'saved page' });
  assert.deepEqual(timers.map((x) => x.ms), [3000]);
  timers[0].cb();
  assert.equal(await Promise.race([answer, soon().then(soon).then(() => 'still waiting')]), 'saved page');
});

test('the worker with no copy waits for the office, and takes its answer when there is one', async () => {
  let arrive;
  const slow = worker({ fetch: () => new Promise((resolve) => { arrive = resolve; }), copy: undefined });
  slow.timers[0].cb();
  await soon();
  const page = { ok: false };
  arrive(page);
  assert.equal(await slow.answer, page);
  assert.equal(await worker({ fetch: async () => page, copy: 'saved page' }).answer, page);
  assert.equal(await worker({ fetch: async () => { throw new Error('no'); }, copy: 'saved page' }).answer, 'saved page');
});

test('the worker caches only static files and supports clean rollback via skipWaiting + cache wipe', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/phone/sw.js'), 'utf8')
    .replace('__CACHE__', '"app-rollback1"')
    .replace('__FILES__', '["/", "/assets/app.js"]');
  const on = {};
  const added = [];
  const deleted = [];
  let cacheKeys = ['app-newer2', 'app-rollback1', 'other-stale'];
  let skipped = false;
  let claimed = false;
  new Function('self', 'caches', 'fetch', 'location', 'setTimeout', 'clearTimeout', 'Response', src)(
    {
      addEventListener: (name, cb) => { on[name] = cb; },
      skipWaiting: () => { skipped = true; },
      clients: { claim: async () => { claimed = true; } }
    },
    {
      keys: async () => cacheKeys,
      delete: async (k) => { deleted.push(k); },
      open: async (name) => ({ addAll: async (files) => { added.push({ name, files }); }, put: async () => {} }),
      match: async () => undefined
    },
    async () => ({ ok: true, clone: () => ({}) }),
    { origin: 'https://phone.officespecies.com' },
    setTimeout,
    clearTimeout,
    { error: () => 'error' }
  );

  for (const [url, method] of [
    ['https://phone.officespecies.com/v1/tickets', 'POST'],
    ['https://phone.officespecies.com/v1/tickets', 'GET'],
    ['https://relay.officespecies.com/v1/health', 'GET'],
    ['https://phone.officespecies.com/office', 'GET'],
    ['https://phone.officespecies.com/', 'POST']
  ]) {
    let intercepted = false;
    on.fetch({ request: { url, method }, respondWith: () => { intercepted = true; } });
    assert.equal(intercepted, false, `must not intercept ${method} ${url}`);
  }

  let installDone;
  on.install({ waitUntil: (p) => { installDone = p; } });
  await installDone;
  assert.deepEqual(added, [{ name: 'app-rollback1', files: ['/', '/assets/app.js'] }]);
  assert.equal(skipped, true);

  let activateDone;
  on.activate({ waitUntil: (p) => { activateDone = p; } });
  await activateDone;
  assert.deepEqual(deleted, ['app-newer2', 'other-stale']);
  assert.equal(claimed, true);
});

test('Pages _headers enforces strict CSP, Referrer-Policy, wasm-unsafe-eval, and VITE_RELAY_ORIGIN', () => {
  const { buildPhoneHeaders } = loadTs('vite.phone.config.ts');
  const prod = buildPhoneHeaders();
  assert.match(prod, /Content-Security-Policy:[^\n]*default-src 'none'/);
  assert.match(prod, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(prod, /connect-src 'self' https:\/\/relay\.officespecies\.com wss:\/\/relay\.officespecies\.com/);
  assert.match(prod, /Referrer-Policy:\s*no-referrer/);
  assert.doesNotMatch(prod, /'unsafe-inline'|'unsafe-eval'/);

  const staging = buildPhoneHeaders('https://relay-staging.officespecies.com');
  assert.match(staging, /connect-src 'self' https:\/\/relay-staging\.officespecies\.com wss:\/\/relay-staging\.officespecies\.com/);

  const local = buildPhoneHeaders('http://127.0.0.1:8787');
  assert.match(local, /connect-src 'self' http:\/\/127\.0\.0\.1:8787 ws:\/\/127\.0\.0\.1:8787/);
});

// ── Somebody waits: said wherever the person is ──────────────────────────────

const { jobHeld } = loadTs('src/shared/phoneClient/model.ts');
const bear = { id: 'god', name: 'Bear', character: 'bear', title: '', engine: 'claude', state: 'waiting', bear: true, start: 's0' };
const newJob = (id, more = {}) => ({ id, title: id, state: 'open', stage: 'asked', openedAt: '2026-12-28T00:00:00Z', pieces: [], events: [], ...more });
const held = { id: 'held-1', agent: 'god', engine: 'claude', tool: 'Bash', at: 0, until: 540_000 };
const waiting = {
  ...office, people: 1, agents: [bear, ...office.agents], questions: [], needs: [{ id: 'need-9', kind: 'approval', agent: 'god', approval: 'held-1', since: 0 }],
  approvals: [held], jobs: [newJob('job-1', { turn: true }), newJob('job-2')]
};
const atTerminal = { ...waiting, approvals: [], needs: [{ id: 'need-9', kind: 'terminal', agent: 'god', since: 0, why: 'at-desk' }] };

test('a held request is shown on every page, with the way to it, and not twice on its own page', () => {
  for (const hash of [HOME, JOB, AGENT, QUESTION, '#/settings', '#/approval/another']) {
    const { html } = page(hash, { snapshot: waiting });
    assert.match(html, /class="held"[^>]*role="alert"[\s\S]*?href="#\/approval\/held-1"/, hash);
  }
  assert.doesNotMatch(page('#/approval/held-1', { snapshot: waiting }).html, /class="held"/);
  assert.doesNotMatch(page(JOB).html, /class="held"/);
  // What was last heard may be long over.
  assert.doesNotMatch(page(JOB, { snapshot: waiting, link: 'offline' }).html, /class="held"/);
});

test('the banner is one link: who waits, and one short word for it', () => {
  const [, banner] = page(HOME, { snapshot: waiting }).html.match(/<p class="held" role="alert">([\s\S]*?)<\/p>/);
  assert.match(banner, /^<a href="#\/approval\/held-1"><span class="who">Bear<\/span> ?<span>phone\.held\.waiting<\/span><\/a>$/);
  // Cut to a number of lines, a sentence loses its meaning.
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'src/phone/phone.css'), 'utf8'), /line-clamp/);
  for (const lang of fs.readdirSync(path.join(__dirname, '..', 'src/locales'))) {
    const file = path.join(__dirname, '..', 'src/locales', lang, 'app.json');
    if (!fs.existsSync(file)) continue;
    const { waiting: word } = JSON.parse(fs.readFileSync(file, 'utf8')).phone.held;
    assert.ok(word && word.length <= 12, lang);
  }
});

test('what is scrolled to for focus is kept below the header that stays', () => {
  const { keepClear } = loadTs('src/phone/keepClear.ts');
  const root = { style: {} };
  let resized, off = false;
  globalThis.ResizeObserver = class { constructor(cb) { resized = cb; } observe() {} disconnect() { off = true; } };
  const header = { offsetHeight: 54 };
  const stop = keepClear(header, root);
  assert.equal(root.style.scrollPaddingTop, 'calc(54px + env(safe-area-inset-top))');
  header.offsetHeight = 90;
  resized();
  assert.equal(root.style.scrollPaddingTop, 'calc(90px + env(safe-area-inset-top))');
  stop();
  assert.equal(root.style.scrollPaddingTop, '');
  assert.equal(off, true);
  delete globalThis.ResizeObserver;
});

test('the banner takes the header\'s own room, so nothing under it moves when it comes', () => {
  for (const hash of [HOME, JOB, AGENT, QUESTION]) {
    const [, header] = page(hash, { snapshot: waiting }).html.match(/<header([\s\S]*?)<\/header>/);
    assert.match(header, /class="held"/, hash);
    assert.doesNotMatch(page(hash, { snapshot: waiting }).html.split('</header>')[1], /class="held"/, hash);
    // The header stays at the top with or without one, and keeps its own controls.
    assert.match(header, /^ class="top stays"/, hash);
    assert.match(header, hash === HOME ? /class="settings"/ : /class="back"/, hash);
  }
  // Nothing is laid over what is read before Allow.
  assert.match(page('#/approval/held-1', { snapshot: waiting }).html, /<header class="top">/);
});

test('a job whose agent waits for an answer says so, and one behind it says it comes after', () => {
  assert.deepEqual(jobHeld(atTerminal.jobs[0], atTerminal), { kind: 'terminal', agent: 'god', sure: true, queued: false });
  assert.deepEqual(jobHeld(atTerminal.jobs[1], atTerminal), { kind: 'terminal', agent: 'god', sure: false, queued: true });
  assert.deepEqual(jobHeld(waiting.jobs[0], waiting), { kind: 'approval', agent: 'god', approval: 'held-1', sure: true, queued: false });
  assert.deepEqual(jobHeld(waiting.jobs[1], waiting), { kind: 'approval', agent: 'god', approval: 'held-1', sure: false, queued: true });
  // Nothing says which job the bear is on: none is called queued.
  const unknown = { ...atTerminal, jobs: [newJob('job-1'), newJob('job-2')] };
  assert.equal(jobHeld(unknown.jobs[1], unknown).queued, false);
});

test('only what is known is said of a job: elsewhere it says that the agent waits, and keeps its stage', () => {
  const piece = (job, owner, state) => ({ id: `${job}.${owner}`, title: 'p', owner, state, attempt: 1 });
  const stopped = (agent, jobs) => ({ needs: [{ id: 'n', kind: 'terminal', agent, since: 0 }], agents: waiting.agents, jobs });
  const sure = (jobs, agent = 'pig') => jobs.map((j) => jobHeld(j, stopped(agent, jobs))?.sure);
  // The bear is stopped on a turn about no open job: nothing says any job is what waits.
  assert.deepEqual(sure([newJob('job-1'), newJob('job-2')], 'god'), [false, false]);
  const working = newJob('job-1', { stage: 'working', pieces: [piece('job-1', 'pig', 'working')] });
  // A piece they haven't started isn't what they're stopped on.
  assert.deepEqual(sure([working, newJob('job-2', { stage: 'working', pieces: [piece('job-2', 'pig', 'assigned')] })]), [true, false]);
  // Two at once: which one they're on isn't known.
  const two = newJob('job-2', { stage: 'working', pieces: [piece('job-2', 'pig', 'working')] });
  assert.deepEqual(sure([working, two]), [false, false]);
  assert.deepEqual(sure([newJob('job-1', { by: 'pig', stage: 'working' })]), [true]);
  // One asked of them directly is theirs to finish, whatever the stage.
  const finishing = newJob('job-1', { by: 'pig', stage: 'finishing' });
  assert.equal(jobHeld(finishing, stopped('pig', [finishing])).agent, 'pig');
  assert.equal(jobHeld(finishing, atTerminal), null);
  // The row of a job nobody can place keeps its own stage.
  const { html } = page(HOME, { snapshot: { ...atTerminal, jobs: [newJob('job-1')] } });
  assert.match(html, /jobs\.stage\.asked/);
  assert.doesNotMatch(html, /phone\.held\.tag/);
  assert.match(html, /phone\.held\.terminal/);
});

test('a job waits on whoever holds it, and not on a stopped agent, a dropped request or somebody else', () => {
  const piece = (owner, state) => ({ id: `job-1.${owner}`, title: 'p', owner, state, attempt: 1 });
  const working = newJob('job-1', { stage: 'working', pieces: [piece('pig', 'working')] });
  const pig = { needs: [{ id: 'n', kind: 'terminal', agent: 'pig', since: 0 }], agents: waiting.agents, jobs: [working] };
  assert.equal(jobHeld(working, pig).agent, 'pig');
  assert.equal(jobHeld(working, atTerminal), null, 'the bear has handed it out');
  assert.equal(jobHeld(newJob('job-1', { stage: 'finishing', pieces: [piece('pig', 'finished')] }), atTerminal).agent, 'god');
  assert.equal(jobHeld(newJob('job-1', { by: 'pig', stage: 'waiting' }), pig).agent, 'pig');
  for (const need of [{ kind: 'held' }, { kind: 'terminal', why: 'dropped' }, { kind: 'question' }]) {
    assert.equal(jobHeld(newJob('job-1'), { ...atTerminal, needs: [{ id: 'n', agent: 'god', since: 0, ...need }] }), null, need.kind);
  }
  assert.equal(jobHeld(newJob('job-1', { state: 'delivered', stage: 'delivered' }), atTerminal), null);
  assert.equal(jobHeld(newJob('job-1', { stopped: { agents: ['god'], seq: 1 } }), atTerminal), null);
});

test('the job\'s row and its page say it waits at the computer, instead of only who has it', () => {
  const home = page(HOME, { snapshot: atTerminal }).html;
  assert.match(home, /phone\.held\.tag\.terminal/);
  assert.match(home, /phone\.held\.terminal/);
  assert.match(home, /phone\.held\.tag\.queued/);
  assert.match(home, /phone\.held\.queuedTerminal/);
  assert.doesNotMatch(home, /jobs\.stage\.asked/);
  const first = page(JOB, { snapshot: atTerminal }).html;
  assert.match(first, /phone\.held\.terminal/);
  assert.doesNotMatch(first, /jobs\.stage\.asked/);
  assert.match(page('#/job/job-2', { snapshot: atTerminal }).html, /phone\.held\.queuedTerminal/);
  assert.match(page(JOB, { snapshot: waiting }).html, /phone\.held\.tag\.approval/);
  assert.match(page('#/job/job-2', { snapshot: waiting }).html, /phone\.held\.queuedApproval/);
});

test('a job behind a cut off one says so, with the way to it, instead of that somebody is looking', () => {
  const cut = newJob('job-1', { title: 'Fix the page', stopped: { agents: ['god'], seq: 3 } });
  const behind = newJob('job-2', { behind: { job: 'job-1', agent: 'god' } });
  const snapshot = { ...waiting, approvals: [], needs: [], jobs: [cut, behind] };
  const home = page(HOME, { snapshot }).html;
  assert.match(home, /jobs\.held\.badge/);
  assert.match(home, /phone\.held\.behind/);
  assert.doesNotMatch(home, /jobs\.stage\.asked/);
  const job = page('#/job/job-2', { snapshot }).html;
  assert.match(job, /phone\.held\.behind[\s\S]*href="#\/job\/job-1"/);
  assert.doesNotMatch(job, /jobs\.stage\.asked/);
});

const asked = newJob('job-1', { stage: 'reply', asks: { at: 'then', text: 'Cancel, or run it again?' } });
const replying = { ...waiting, approvals: [], needs: [{ id: 'need-9', kind: 'question', reply: true, job: 'job-1', agent: 'god', since: 0 }], jobs: [asked] };

test('a job that waits for a reply shows what was said, and takes one', () => {
  const { html } = page(JOB, { snapshot: replying });
  assert.match(html, /phone\.reply\.line/);
  assert.match(html, /Cancel, or run it again\?/);
  assert.match(html, /<textarea/);
  assert.equal(button(html, 'phone.reply.send').off, true, 'nothing written yet');
  const home = page(HOME, { snapshot: replying }).html;
  assert.match(home, /href="#\/job\/job-1"[^>]*>[\s\S]*?phone\.need\.reply[\s\S]*?Cancel, or run it again\?/);
  assert.match(home, /jobs\.stage\.reply/);
});

test('a phone that may only look is told to answer at the computer', () => {
  const { html } = page(JOB, { snapshot: replying, can: [] });
  assert.match(html, /Cancel, or run it again\?/);
  assert.match(html, /phone\.atComputer/);
  assert.doesNotMatch(html, /<textarea/);
});

test('an alert for a reply opens its job', () => {
  assert.equal(loadTs('src/shared/phoneClient/model.ts').openTarget({ need: 'need-9', job: 'job-1' }, replying), '#/job/job-1');
});

test('a request the bear has not taken says so on its job and on Home', () => {
  const need = { id: 'n', kind: 'terminal', agent: 'god', job: 'job-1', why: 'not-taken', since: 0 };
  const snapshot = { ...atTerminal, needs: [need], jobs: [newJob('job-1')] };
  assert.equal(jobHeld(snapshot.jobs[0], snapshot).notTaken, true);
  // Waiting on a temp, the bear holds nothing of the job, and what was sent about it still waits for him.
  const away = newJob('job-1', { stage: 'waiting', pieces: [{ id: 'job-1.1', title: 'p', owner: 'pig', state: 'assigned', attempt: 1 }] });
  assert.equal(jobHeld(away, { ...snapshot, jobs: [away] }).notTaken, true);
  const home = page(HOME, { snapshot }).html;
  assert.match(home, /phone\.held\.notTaken/);
  assert.match(home, /phone\.approval\.why\.not-taken/);
  assert.doesNotMatch(home, /phone\.held\.terminal/);
  assert.match(page('#/job/job-1', { snapshot }).html, /phone\.held\.notTaken/);
});

test('a request made while the office is not open says so, on its job and on Home', () => {
  const need = { id: 'n', kind: 'terminal', agent: 'god', job: 'job-1', why: 'office-closed', since: 0 };
  const snapshot = { ...atTerminal, needs: [need], jobs: [newJob('job-1')] };
  assert.equal(jobHeld(snapshot.jobs[0], snapshot).closed, true);
  const away = newJob('job-1', { stage: 'waiting', pieces: [{ id: 'job-1.1', title: 'p', owner: 'pig', state: 'assigned', attempt: 1 }] });
  assert.equal(jobHeld(away, { ...snapshot, jobs: [away] }).closed, true);
  const home = page(HOME, { snapshot }).html;
  assert.match(home, /phone\.held\.officeClosed/);
  assert.match(home, /phone\.approval\.why\.office-closed/);
  assert.match(page('#/job/job-1', { snapshot }).html, /phone\.held\.officeClosed/);
});
