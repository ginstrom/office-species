/**
 * Main's side of the language: the locale folders, found when the app is built,
 * and the setting they're chosen by. Only the `native` part of each app.json is
 * used here. The window has the rest.
 */
import { applyLocale } from '../shared/language';
import { byCode, chooseLanguage, offeredLocales, PSEUDO_INFO, PSEUDO_LANGUAGE, pseudoTree, SOURCE_LANGUAGE, type Flavor, type LocaleInfo, type TextTree } from '../shared/locales';

const INFOS = byCode(import.meta.glob<LocaleInfo>('../locales/*/locale.json', { eager: true, import: 'default' }));
const TEXTS = byCode(import.meta.glob<TextTree>('../locales/*/app.json', { eager: true, import: 'default' }));
/** A draft may not have any of main's text yet. */
const nativeOf = (code: string): TextTree | undefined => TEXTS[code]?.native as TextTree | undefined;
const FLAVORS = byCode(import.meta.glob<Flavor>('../locales/*/flavor.json', { eager: true, import: 'default' }));

let current: string | null = null;

/** Use the saved language, or the default. True when that changed something. */
export function useSavedLanguage(saved: unknown, development: boolean): boolean {
  const code = chooseLanguage(saved, offeredLocales(Object.values(INFOS), development));
  if (code === current) return false;
  current = code;
  if (code === PSEUDO_LANGUAGE) applyLocale(PSEUDO_INFO, pseudoTree(FLAVORS[SOURCE_LANGUAGE]), pseudoTree(nativeOf(SOURCE_LANGUAGE)));
  else applyLocale(INFOS[code], FLAVORS[code], nativeOf(code));
  return true;
}

export function currentLanguage(): string {
  return current ?? SOURCE_LANGUAGE;
}
