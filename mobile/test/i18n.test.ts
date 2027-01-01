import type * as I18n from '../src/i18n';

let mockLocales: { languageTag: string; languageCode: string }[] = [];
jest.mock('expo-localization', () => ({ getLocales: () => mockLocales }));

const device = (...tags: string[]) => {
  mockLocales = tags.map((languageTag) => ({ languageTag, languageCode: languageTag.split('-')[0] }));
};
const load = (): typeof I18n & { i18n: typeof import('i18next').default } => {
  let loaded!: ReturnType<typeof load>;
  jest.isolateModules(() => {
    const i18next = require('i18next');
    loaded = { ...require('../src/i18n'), i18n: i18next.default ?? i18next };
  });
  return loaded;
};

// Hermes has no Intl.PluralRules.
const native = Intl.PluralRules;
beforeEach(() => { delete (Intl as { PluralRules?: unknown }).PluralRules; });
afterAll(() => { (Intl as { PluralRules: unknown }).PluralRules = native; });

test.each([
  [['en-US'], 'en'],
  [['ja-JP'], 'ja'],
  [['fr-FR', 'en-GB'], 'en'], // French is a draft, so the next of the phone's languages
  [['fr-FR'], 'ja'],
  [[], 'ja']
])('a phone set to %j starts in %s', (tags, code) => {
  device(...tags);
  const app = load();
  app.startI18n();
  expect(app.i18n.language).toBe(code);
});

test('it changes to the office language, and to the default for one that is not offered', async () => {
  device('ja-JP');
  const app = load();
  app.startI18n();
  expect(app.i18n.t('phone.link.connected')).toBe('接続中');
  await app.speak('en');
  expect(app.i18n.t('phone.link.connected')).toBe('Connected');
  await app.speak('qps');
  expect(app.i18n.language).toBe('ja');
});

test('plurals work without Intl.PluralRules in the engine', async () => {
  device('en-US');
  const app = load();
  app.startI18n();
  app.i18n.addResourceBundle('en', 'translation', { n_one: '{{count}} job', n_other: '{{count}} jobs' }, true);
  expect(typeof Intl.PluralRules).toBe('function');
  expect(app.i18n.t('n', { count: 1 })).toBe('1 job');
  expect(app.i18n.t('n', { count: 2 })).toBe('2 jobs');
});
