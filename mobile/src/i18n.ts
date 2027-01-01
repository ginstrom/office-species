/**
 * The app's language: the phone's until it is paired, then the office's.
 * Only offered languages. The texts are written by tools/phone-texts.cjs.
 */
// First: Hermes has no Intl.PluralRules, which i18next needs.
import 'intl-pluralrules';
import { getLocales } from 'expo-localization';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { byCode, chooseLanguage, offeredLocales, type Flavor, type LocaleInfo } from '../../src/shared/locales';
import { LANGUAGES } from './locales';

const INFOS = byCode(Object.fromEntries(LANGUAGES.map(({ locale }) => [`locales/${locale.code}/locale.json`, locale as LocaleInfo])));
const OFFERED = offeredLocales(Object.values(INFOS), false);
const RESOURCES = Object.fromEntries(LANGUAGES.map(({ locale, app }) => [locale.code, { translation: app }]));
const FLAVORS = Object.fromEntries(LANGUAGES.map(({ locale, flavor }) => [locale.code, flavor as unknown as Flavor]));

let flavor: Flavor = {};

/** Names and jokes, which i18next doesn't hold. */
export const flavorNow = (): Flavor => flavor;

/** The first of the phone's languages that we offer, by its whole tag or by the language alone. */
function deviceLanguage(): string | null {
  for (const { languageTag, languageCode } of getLocales()) {
    const found = OFFERED.find((l) => l.code === languageTag) ?? OFFERED.find((l) => l.code === languageCode);
    if (found) return found.code;
  }
  return null;
}

export function startI18n(): void {
  const code = chooseLanguage(deviceLanguage(), OFFERED);
  flavor = FLAVORS[code];
  void i18n.use(initReactI18next).init({
    resources: RESOURCES,
    lng: code,
    initAsync: false,
    fallbackLng: false,
    react: { useSuspense: false },
    interpolation: { escapeValue: false, defaultVariables: { godName: flavor.cast?.bear?.name ?? '' } },
    returnNull: false
  });
}

/** Change to the language asked for, or the default. */
export async function speak(asked: string | null): Promise<void> {
  const code = chooseLanguage(asked, OFFERED);
  flavor = FLAVORS[code];
  setBear(undefined);
  await i18n.changeLanguage(code);
}

/** Back to the phone's own language: no office says another. */
export const speakAsPhone = (): Promise<void> => speak(deviceLanguage());

/** Many sentences name whoever runs the office. */
export function setBear(name: string | undefined): void {
  const variables = i18n.options.interpolation!.defaultVariables!;
  variables.godName = name || flavor.cast?.bear?.name || '';
}
