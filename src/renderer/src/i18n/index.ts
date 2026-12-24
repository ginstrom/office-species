/**
 * The window's language.
 *
 * Languages are the folders in src/locales, found when the app is built. Adding
 * one needs no change here: see src/shared/locales.ts for what each file is.
 *
 * The choice is kept in the app's config, not in this window, so that main's
 * dialogs and menus follow it too. Main answers before the first render, and
 * tells every window when it changes. With nothing saved it's Japanese, whatever
 * language the computer is in.
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { defaultGodName } from '@shared/godIdentity';
import { applyLocale } from '@shared/language';
import { byCode, chooseLanguage, offeredLocales, PSEUDO_INFO, PSEUDO_LANGUAGE, pseudoTree, SOURCE_LANGUAGE, type Flavor, type LocaleInfo, type TextTree } from '@shared/locales';
import { knownText } from '@shared/knownText';
import { useLocaleFonts } from './localeFonts';

const INFOS = byCode(import.meta.glob<LocaleInfo>('../../../locales/*/locale.json', { eager: true, import: 'default' }));
const TEXTS = byCode(import.meta.glob<TextTree>('../../../locales/*/app.json', { eager: true, import: 'default' }));
const FLAVORS = byCode(import.meta.glob<Flavor>('../../../locales/*/flavor.json', { eager: true, import: 'default' }));

const boot = window.cth?.languageSync?.() ?? { language: undefined, development: false };

/** The languages the pickers show. Drafts are for development only. */
export const OFFERED_LANGUAGES = offeredLocales(Object.values(INFOS), boot.development);
if (boot.development) {
  INFOS[PSEUDO_LANGUAGE] = PSEUDO_INFO;
  TEXTS[PSEUDO_LANGUAGE] = pseudoTree(TEXTS[SOURCE_LANGUAGE]);
  FLAVORS[PSEUDO_LANGUAGE] = pseudoTree(FLAVORS[SOURCE_LANGUAGE]);
}

let current = chooseLanguage(boot.language, OFFERED_LANGUAGES);

/** Everything about the language in use that isn't a sentence. */
export function localeInfo(): LocaleInfo {
  return INFOS[current];
}

/** Right to left only for a language whose folder says so. An unknown code never
 *  mirrors the window. */
export function isRtlLanguage(lng: string | undefined | null): boolean {
  return !!lng && INFOS[lng]?.dir === 'rtl';
}

/** `'rtl'` or `'ltr'` for a language code, for a `dir` attribute. */
export function directionFor(lng: string | undefined | null): 'rtl' | 'ltr' {
  return isRtlLanguage(lng) ? 'rtl' : 'ltr';
}

/** The names and small talk, and the faces, which i18next doesn't hold. */
function dress(code: string): void {
  current = code;
  applyLocale(INFOS[code], FLAVORS[code]);
  useLocaleFonts(INFOS[code]);
}

let givenGodName: string | null = null;

/**
 * The orchestrator's display name, for every string that talks about it.
 *
 * The user can rename the god, and roughly forty strings mention it, so the
 * locales say `{{godName}}` and the live name is an i18next default variable:
 * no call site has to pass it. A call site that needs a variant (an upper-cased
 * title, say) still overrides it by passing `godName`.
 */
export function setGodName(name: string | undefined | null): void {
  givenGodName = name?.trim() || null;
  const next = givenGodName ?? defaultGodName();
  const interpolation = i18n.options.interpolation ?? (i18n.options.interpolation = {});
  const vars = interpolation.defaultVariables ?? (interpolation.defaultVariables = {});
  if (vars.godName === next) return;
  vars.godName = next;
  // react-i18next re-renders on this event. Without it a rename would only
  // reach strings that happened to re-render for some other reason.
  i18n.emit('languageChanged', i18n.language);
}

function use(lng: string): void {
  const code = chooseLanguage(lng, OFFERED_LANGUAGES);
  if (code === current) return;
  dress(code);
  setGodName(givenGodName);
  void i18n.changeLanguage(code);
}

/** Switch language now, here and in main, and keep it for next time. */
export function setLanguage(lng: string): void {
  use(lng);
  void window.cth.updateConfig({ language: lng });
}

/** A message from main, in the language in use where we know it. */
export function mainText(message: string): string {
  return knownText(message, (key, vars) => i18n.t(key, vars));
}

/** The same for something caught. */
export function caughtText(e: unknown): string {
  return mainText(e instanceof Error ? e.message : String(e));
}

dress(current);
void i18n
  .use(initReactI18next)
  .init({
    resources: Object.fromEntries(Object.entries(TEXTS).map(([code, translation]) => [code, { translation }])),
    lng: current,
    // A gap shows its key, in a draft too. A sentence in another language looks
    // finished, and nobody reports it. CI keeps gaps out of what we release.
    fallbackLng: false,
    // Resources are bundled inline, so nothing ever suspends — the string is
    // there at init time. Keeping this false lets every component call
    // useTranslation() without wrapping the tree in <Suspense>.
    react: { useSuspense: false },
    // `defaultVariables` is what lets every {{godName}} string resolve without
    // its call site knowing god's name. setGodName() keeps it current.
    interpolation: { escapeValue: false, defaultVariables: { godName: defaultGodName() } },
    returnNull: false
  });

// Another window, or a floor's own settings, changed it.
window.cth?.onConfigChanged?.((config) => { if (config.language) use(config.language); });

export default i18n;
