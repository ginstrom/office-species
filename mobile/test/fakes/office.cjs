'use strict';
// The fixture office, and what the old web page says about it, as JSON. A process of its own: the office and the web
// page take their packages from the root, and Jest would give them the app's.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '../../..');
const root = require('node:module').createRequire(path.join(ROOT, 'package.json'));
const React = root('react');
const { renderToStaticMarkup } = root('react-dom/server');
const loadTs = require('../../../test/load-ts.cjs');
const { createOffice } = require('../../../tools/phone-fixture/office.cjs');

const read = (lang, file) => JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', lang, `${file}.json`), 'utf8'));
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': '\'' };
/** The page's pieces of text, without its header. */
const textsOf = (html) => html.slice(html.indexOf('<main')).split(/<[^>]*>/).map((s) => s.replace(/&[#\w]+;/g, (e) => ENTITIES[e] ?? e)).filter((s) => s.trim());

/** What the fixture has none of: a job waiting for a reply, one behind a cut off one, a web address, somebody who left. */
function withMore(snapshot) {
  const [first] = snapshot.jobs;
  const cutOff = snapshot.jobs.find((j) => j.stopped);
  const bear = snapshot.agents.find((a) => a.bear).id;
  const job = (id, more) => ({ ...first, id, title: `Made-up ${id}`, state: 'open', stage: 'working', openedAt: '2026-01-02T03:04:05.000Z', stopped: undefined, pieces: [], events: [], ...more });
  const jobs = [...snapshot.jobs,
    job('reply', { stage: 'reply', asks: { at: '2026-01-02T03:04:05.000Z', text: 'I looked at both.\nShall I go on?' } }),
    job('behind', { stage: 'asked', behind: { job: cutOff.id, agent: bear } }),
    job('linked', { state: 'delivered', stage: 'delivered', closedAt: '2026-01-02T03:05:05.000Z', result: 'Ready', link: 'https://example.com/made-up' }),
    job('left', { names: { temp: 'A temp who left' }, pieces: [{ id: 'p1', title: 'Made-up piece', owner: 'temp', state: 'working', attempt: 2 }] })
  ];
  const needs = [...snapshot.needs, { id: 'need-reply', kind: 'question', reply: true, agent: bear, job: 'reply', since: 1 }];
  return { ...snapshot, jobs, needs, office: { ...snapshot.office, left: 3 } };
}

async function one(lang) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'native-14-'));
  const office = await createOffice({ home, lang });
  office.approvals.ask({});
  office.publish();
  const snapshot = JSON.parse(JSON.stringify(withMore(office.mirror.snapshotFor('made-up', []).snapshot)));
  await office.close();
  fs.rmSync(home, { recursive: true, force: true });

  const i18n = root('i18next').createInstance();
  const bear = snapshot.agents.find((a) => a.bear).name;
  await i18n.init({ resources: { [lang]: { translation: read(lang, 'app') } }, lng: lang, fallbackLng: false, interpolation: { escapeValue: false, defaultVariables: { godName: bear } } });
  const flavor = { flavorNow: () => read(lang, 'flavor') };
  const faces = { Face: () => null };
  const install = { state: 'ready', steps: [] };
  const page = (hash) => {
    globalThis.location = { hash };
    const { App } = loadTs('src/phone/App.tsx', {
      'react-i18next': { useTranslation: () => ({ t: i18n.t, i18n }) },
      './faces': faces, '../faces': faces, './i18n': { ...flavor, speak: async () => {}, setBear() {} }, '../i18n': flavor,
      './platform': { platform: { kind: 'android', install: () => install } }
    });
    const view = { ready: true, device: 'd1', name: 'Phone', storage: 'ok', link: 'connected', update: null, closed: null, lastContact: 0, snapshot, can: [], lang, offset: 0, pairing: null, alerts: null, opened: null };
    return textsOf(renderToStaticMarkup(React.createElement(App, { connection: { view: () => view, subscribe: () => () => {} } })));
  };
  const each = (name, list) => Object.fromEntries(list.map(({ id }) => [id, page(`#/${name}/${encodeURIComponent(id)}`)]));
  return { snapshot, web: {
    home: page(''), job: each('job', snapshot.jobs), agent: each('agent', snapshot.agents),
    question: each('question', snapshot.needs.filter((n) => n.question))
  } };
}

(async () => {
  const result = { en: await one('en'), ja: await one('ja') };
  fs.writeFileSync(process.argv[2], JSON.stringify(result));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
