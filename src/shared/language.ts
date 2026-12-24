/**
 * The language in use, for main and the window alike. Each process sets it once
 * at start and again when the setting changes (main/localeFiles.ts and
 * renderer/src/i18n). Until then, and in tests, it's English.
 *
 * nativeText() is for text that main shows itself: dialogs, menus and
 * notifications. The window uses i18next's own t().
 */
import { createInstance } from 'i18next';
import { native as english } from '../locales/en/app.json';
import englishFlavor from '../locales/en/flavor.json';
import { SOURCE_LANGUAGE, type Flavor, type LocaleInfo, type TextTree } from './locales';
import type { SpeciesId } from './species';

const SOURCE_FLAVOR: Flavor = englishFlavor;

let flavor: Flavor = SOURCE_FLAVOR;
let writeIn: string | null = null;

const native = createInstance();
void native.init({
  lng: SOURCE_LANGUAGE,
  fallbackLng: SOURCE_LANGUAGE,
  resources: { [SOURCE_LANGUAGE]: { translation: { native: english } } },
  interpolation: { escapeValue: false }
});

export function applyLocale(info: LocaleInfo, itsFlavor: Flavor | undefined, itsNative?: TextTree): void {
  flavor = itsFlavor ?? {};
  // Agents already write English, and a brief that says so costs tokens on every turn.
  writeIn = info.english === 'English' ? null : info.english;
  if (itsNative) native.addResourceBundle(info.code, 'translation', { native: itsNative }, true, true);
  void native.changeLanguage(info.code);
}

export function nativeText(key: string, vars: Record<string, unknown> = {}): string {
  return native.t(key, vars) as string;
}

/** The language agents are asked to write to the user in, or null for English. */
export function agentLanguage(): string | null {
  return writeIn;
}

/** A name is needed even where nobody has written one yet, so it falls back. */
export function castName(id: SpeciesId): string {
  return flavor.cast?.[id]?.name || SOURCE_FLAVOR.cast?.[id]?.name || id;
}

export function castBlurb(id: SpeciesId): string {
  return flavor.cast?.[id]?.blurb || SOURCE_FLAVOR.cast?.[id]?.blurb || '';
}

const pick = <T,>(lines: readonly T[], seed: number): T | undefined =>
  lines.length ? lines[((seed % lines.length) + lines.length) % lines.length] : undefined;

/** What one animal mutters somewhere. Undefined where nothing has been written
 *  in this language: it stays quiet, and never falls back to another's joke. */
export function chatterLine(id: SpeciesId, place: string, seed: number): string | undefined {
  const own = flavor.chatter?.[id];
  const all = flavor.chatter?.all;
  return pick([...(own?.[place] ?? []), ...(own?.any ?? []), ...(all?.[place] ?? []), ...(all?.any ?? [])], seed);
}

export function chatterExchange(seed: number): readonly string[] | undefined {
  return pick(flavor.exchanges ?? [], seed);
}
