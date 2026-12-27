/**
 * The phone's language: the office's, from `hello` and then from what it shows.
 * Only offered languages. Each language is loaded when it is asked for, cut down
 * to the text the phone shows (vite.phone.config.ts).
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { byCode, chooseLanguage, DEFAULT_LANGUAGE, offeredLocales, type Flavor, type LocaleInfo, type TextTree } from '../shared/locales';

const INFOS = byCode(import.meta.glob<LocaleInfo>('../locales/*/locale.json', { eager: true, import: 'default' }));
const TEXTS = import.meta.glob<TextTree>('../locales/*/app.json', { import: 'default' });
const FLAVORS = import.meta.glob<Flavor>('../locales/*/flavor.json', { import: 'default' });
const OFFERED = offeredLocales(Object.values(INFOS), false);

let flavor: Flavor = {};
let wanted: string | null = null;

/** Names and jokes, which i18next doesn't hold. */
export const flavorNow = (): Flavor => flavor;

export function startI18n(): Promise<unknown> {
  return i18n.use(initReactI18next).init({
    resources: {},
    fallbackLng: false,
    react: { useSuspense: false },
    interpolation: { escapeValue: false, defaultVariables: { godName: '' } },
    returnNull: false
  });
}

/** Change to the language asked for, or the default. */
export async function speak(asked: string | null): Promise<void> {
  const code = chooseLanguage(asked ?? DEFAULT_LANGUAGE, OFFERED);
  if (code === wanted) return;
  wanted = code;
  try {
    const [text, loaded] = await Promise.all([TEXTS[`../locales/${code}/app.json`](), FLAVORS[`../locales/${code}/flavor.json`]?.()]);
    if (wanted !== code) return;
    flavor = loaded ?? {};
    i18n.addResourceBundle(code, 'translation', text, true, true);
    setBear(undefined);
    document.documentElement.lang = code;
    document.documentElement.dir = INFOS[code].dir;
    await i18n.changeLanguage(code);
  } catch {
    // Out of reach, and not kept yet. The next change of language tries again.
    wanted = null;
  }
}

/** Many sentences name whoever runs the office. */
export function setBear(name: string | undefined): void {
  const variables = i18n.options.interpolation!.defaultVariables!;
  const next = name || flavor.cast?.bear?.name || '';
  if (variables.godName !== next) variables.godName = next;
}
