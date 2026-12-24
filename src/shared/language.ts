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
import { SOURCE_LANGUAGE, type Flavor, type LocaleInfo, type Sign, type TextTree } from './locales';
import { CONSULTANTS, type SpeakerId, type SpeciesId } from './species';
import type { ActKind } from './jobShow';
import type { SouvenirId } from './souvenirs';
import { Rotation, takesOf, textOf, type Line, type Utterance } from './speech';

let flavor: Flavor = englishFlavor as Flavor;
let turns = new Rotation();
let writeIn = 'English';

const native = createInstance();
void native.init({
  lng: SOURCE_LANGUAGE,
  fallbackLng: false, // see renderer/src/i18n
  resources: { [SOURCE_LANGUAGE]: { translation: { native: english } } },
  interpolation: { escapeValue: false }
});

export function applyLocale(info: LocaleInfo, itsFlavor: Flavor | undefined, itsNative?: TextTree): void {
  flavor = itsFlavor ?? {};
  turns = new Rotation();
  writeIn = info.english;
  if (itsNative) native.addResourceBundle(info.code, 'translation', { native: itsNative }, true, true);
  void native.changeLanguage(info.code);
}

export function nativeText(key: string, vars: Record<string, unknown> = {}): string {
  return native.t(key, vars) as string;
}

/** The language agents are asked to write to the user in. */
export function agentLanguage(): string {
  return writeIn;
}

/** Everyone needs something to be called, so without a name it's the species. */
export function castName(id: SpeakerId): string {
  return flavor.cast?.[id]?.name || id;
}

export function castBlurb(id: SpeciesId): string {
  return flavor.cast?.[id]?.blurb || '';
}

const pick = <T,>(lines: readonly T[], seed: number): T | undefined =>
  lines.length ? lines[((seed % lines.length) + lines.length) % lines.length] : undefined;

const text = (line: Line | undefined): string | undefined => line && textOf(line);

/** What one animal mutters somewhere. Undefined where nothing has been written
 *  in this language: it stays quiet, and never falls back to another's joke. */
export function chatterLine(id: SpeciesId, place: string, seed: number): string | undefined {
  const own = flavor.chatter?.[id];
  const all = flavor.chatter?.all;
  return text(pick([...(own?.[place] ?? []), ...(own?.any ?? []), ...(all?.[place] ?? []), ...(all?.any ?? [])], seed));
}

/** What one animal says as it takes or finishes work. Undefined for an animal
 *  that has no line for it yet. */
export function workLine(id: SpeciesId, kind: ActKind, seed: number): string | undefined {
  return text(pick(flavor.work?.[id]?.[kind] ?? [], seed));
}

/** What one animal says about one thing, each of its lines in turn. Undefined
 *  when it has nothing of its own to say. */
export function ownLine(id: SpeakerId, place: string, roll = Math.random()): string | undefined {
  return text(turns.next(`${id}.${place}`, flavor.chatter?.[id]?.[place] ?? [], roll));
}

/** What the Bobs say to somebody: one asks, and the other agrees. */
export function consultantLines(place: 'audit' | 'stop', roll = Math.random()): [string, string] | undefined {
  const [first, second] = CONSULTANTS.map((id) => flavor.chatter?.[id]?.[place] ?? []);
  const asked = turns.next(`bobs.${place}`, first, roll);
  const reply = asked && second[first.indexOf(asked)];
  return asked && reply ? [textOf(asked), textOf(reply)] : undefined;
}

/** What's written on one of the office's own bits of paper. Undefined if this language has nothing for it. */
export function sign(id: Sign, vars: Record<string, string | number> = {}): string | undefined {
  return flavor.signs?.[id]?.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? ''));
}

export const souvenirName = (id: SouvenirId): string => flavor.souvenirs?.[id] ?? id;

/** The recordings of something an animal is saying. None, if it isn't one of its recorded lines. */
export function utterance(species: SpeakerId, words: string): Utterance {
  const lines = [flavor.chatter, flavor.work].flatMap((part) => Object.values((part as Flavor['chatter'])?.[species] ?? {}).flat());
  const line = lines.find((l) => l !== undefined && typeof l !== 'string' && l.text === words);
  return { species, text: words, takes: line ? takesOf(line) : [] };
}

export function chatterExchange(seed: number): readonly string[] | undefined {
  return pick(flavor.exchanges ?? [], seed);
}
