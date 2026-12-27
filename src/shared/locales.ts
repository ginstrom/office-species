/**
 * The languages, as the folders in src/locales say.
 *
 * Each folder has locale.json (everything about a language that isn't a
 * sentence), app.json (plain UI text, translated) and flavor.json (names and
 * small talk, written fresh for each language). No list of languages exists in
 * the code: main and the window each find the folders when they're built.
 *
 * Pure, so the checks in tools/check-locales.cjs run on the same rules.
 */
import { SOUVENIRS, type SouvenirId } from './souvenirs';
import type { Line } from './speech';
import type { ActKind } from './jobShow';
import { CONSULTANTS, type SpeakerId, type SpeciesId } from './species';

/** What a new install shows. */
export const DEFAULT_LANGUAGE = 'ja';
/** Where keys are added first. No other language falls back to it. */
export const SOURCE_LANGUAGE = 'en';
/** Made from English on the fly. Text that stays plain in it is hardcoded. */
export const PSEUDO_LANGUAGE = 'qps';

export interface BundledFont {
  family: string;
  /** In the locale's fonts folder. */
  file: string;
  /** CSS size-adjust, for a face that is unreadable at our heading sizes. */
  sizeAdjust?: string;
}

export interface LocaleInfo {
  code: string;
  /** In its own language, for the picker. */
  label: string;
  /** In English, for the line that tells agents what to write in. */
  english: string;
  dir: 'ltr' | 'rtl';
  /** `supported` has to be complete. `draft` is offered in development only. */
  status: 'supported' | 'draft';
  /** Faces tried after our Latin ones and before the general stack. */
  fonts?: { ui?: string[]; mono?: string[]; pixel?: string[] };
  bundledFonts?: BundledFont[];
  /** The longest text over a head, in half-width columns: a kanji takes two. */
  bubble?: { columns: number };
}

export const SIGNS = ['ringi', 'approved', 'report', 'badges', 'fraction', 'monday', 'basement', 'clear', 'phoneClear'] as const;
export type Sign = typeof SIGNS[number];

export interface Flavor {
  cast?: Partial<Record<SpeakerId, { name: string; blurb: string }>>;
  /** By species, then by place. `any` fits every place, and `all` every animal. */
  chatter?: Partial<Record<SpeakerId | 'all', Partial<Record<string, Line[]>>>>;
  /** Said when handing work out, taking it, finishing it and delivering it. */
  work?: Partial<Record<SpeciesId, Partial<Record<ActKind, Line[]>>>>;
  /** The office's own paperwork, each beside plain words that say the same (components/Signs.tsx). */
  signs?: Partial<Record<Sign, string>>;
  /** What's on the break room's shelf. Its owner explains it, under `chatter`. */
  souvenirs?: Partial<Record<SouvenirId, string>>;
  /** Conversations for two, taking turns. */
  exchanges?: string[][];
}

/** A tree of strings, as app.json holds. */
export interface TextTree { [key: string]: string | TextTree | string[] }

/** `../locales/ja/app.json` -> `ja`. */
export function codeOfPath(path: string): string {
  return path.match(/locales\/([^/]+)\//)?.[1] ?? '';
}

/** Glob results, by language code. */
export function byCode<T>(files: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(files).map(([path, file]) => [codeOfPath(path), file]));
}

export const PSEUDO_INFO: LocaleInfo = {
  code: PSEUDO_LANGUAGE, label: '［Pśéüđö］', english: 'English', dir: 'ltr', status: 'draft'
};

/** The languages a picker shows, the default first and then by label. */
export function offeredLocales(infos: readonly LocaleInfo[], development: boolean): LocaleInfo[] {
  const shown = infos.filter((l) => development || l.status === 'supported');
  if (development) shown.push(PSEUDO_INFO);
  const rank = (l: LocaleInfo): number => (l.code === DEFAULT_LANGUAGE ? 0 : l.code === PSEUDO_LANGUAGE ? 2 : 1);
  return shown.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

/** The saved language if it can still be offered, or the default. Never the
 *  computer's language: the app is written for Japanese readers first. */
export function chooseLanguage(saved: unknown, offered: readonly LocaleInfo[]): string {
  return typeof saved === 'string' && offered.some((l) => l.code === saved) ? saved : DEFAULT_LANGUAGE;
}

// ─── The pseudo-locale ───────────────────────────────────────────────────────

const ACCENTS: Record<string, string> = {
  a: 'à', c: 'ç', d: 'đ', e: 'é', g: 'ĝ', h: 'ĥ', i: 'ï', j: 'ĵ', k: 'ķ', l: 'ĺ', n: 'ñ', o: 'ö', r: 'ŕ', s: 'ś', t: 'ţ', u: 'ü', w: 'ŵ', y: 'ý', z: 'ž',
  A: 'À', C: 'Ç', D: 'Đ', E: 'É', G: 'Ĝ', H: 'Ĥ', I: 'Ï', J: 'Ĵ', K: 'Ķ', L: 'Ĺ', N: 'Ñ', O: 'Ö', R: 'Ŕ', S: 'Ś', T: 'Ţ', U: 'Ü', W: 'Ŵ', Y: 'Ý', Z: 'Ž'
};

/** `Save {{count}}` -> `［Śàvé {{count}}～～］`. Placeholders and tags survive. */
export function pseudo(text: string): string {
  if (!text) return text;
  const body = text.split(/(\{\{[^}]*\}\}|<[^>]*>|\$t\([^)]*\))/).map((part, i) => (i % 2 ? part : part.replace(/[a-z]/gi, (c) => ACCENTS[c] ?? c))).join('');
  return `［${body}${'～'.repeat(Math.max(1, Math.round(text.length * 0.3)))}］`;
}

export function pseudoTree<T>(node: T): T {
  if (typeof node === 'string') return pseudo(node) as T;
  if (Array.isArray(node)) return node.map(pseudoTree) as T;
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, pseudoTree(v)])) as T;
  return node;
}

// ─── The checks ──────────────────────────────────────────────────────────────

function flatten(node: unknown, prefix = '', out = new Map<string, unknown>()): Map<string, unknown> {
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else out.set(prefix, node);
  return out;
}

const variables = (text: unknown): string =>
  [...new Set([...String(text).matchAll(/\{\{\s*([\w.]+)/g)].map((m) => m[1]))].sort().join(', ');
const tags = (text: unknown): string => [...String(text).matchAll(/<\/?([a-z]+)>/g)].map((m) => m[0]).sort().join('');
/** i18next plural forms, which languages have different sets of. */
const PLURAL = /_(zero|one|two|few|many|other)$/;

export interface LocaleFiles { info: LocaleInfo | undefined; app: TextTree | undefined; flavor: Flavor | undefined }

/**
 * What is wrong with one language. `errors` always fail CI: they'd show as
 * broken text. `missing` fails it for a supported language only.
 */
export function checkLocale(code: string, files: LocaleFiles, source: TextTree, species: readonly string[]): { errors: string[]; missing: string[] } {
  const errors: string[] = [];
  const missing: string[] = [];
  const { info, app, flavor } = files;
  if (!info) return { errors: ['locale.json is missing'], missing };
  if (info.code !== code) errors.push(`locale.json says "${info.code}", but the folder is "${code}"`);
  for (const key of ['label', 'english'] as const) if (!info[key]) errors.push(`locale.json has no ${key}`);
  if (!['ltr', 'rtl'].includes(info.dir)) errors.push('locale.json: dir is ltr or rtl');
  if (!['supported', 'draft'].includes(info.status)) errors.push('locale.json: status is supported or draft');
  if (info.bubble && !(info.bubble.columns > 0)) errors.push('locale.json: bubble.columns is a number above 0');

  const want = flatten(source);
  const have = flatten(app ?? {});
  for (const [key, text] of want) {
    const value = have.get(key);
    // A language without this plural form is right to leave it out.
    if (value === undefined && PLURAL.test(key) && !key.endsWith('_other')) continue;
    if (value === undefined || value === '') { missing.push(`app: ${key}`); continue; }
    // "1 file" may be written without its number.
    const loose = PLURAL.test(key) && !key.endsWith('_other');
    if (!loose && variables(value) !== variables(text)) errors.push(`app: ${key} has {{${variables(value)}}}, and English has {{${variables(text)}}}`);
    if (tags(value) !== tags(text)) errors.push(`app: ${key} has different tags from English`);
  }
  for (const key of have.keys()) {
    if (!want.has(key) && !(PLURAL.test(key) && want.has(key.replace(PLURAL, '_other')))) errors.push(`app: ${key} isn't in English`);
  }

  const names = new Set<string>();
  for (const id of species) {
    const who = flavor?.cast?.[id as SpeciesId];
    if (!who?.name || !who.blurb) missing.push(`flavor: ${id} needs a name and a blurb`);
    // A typed name picks its character, so two can't share one.
    else if (names.has(who.name.toLowerCase())) errors.push(`flavor: two characters are called ${who.name}`);
    else names.add(who.name.toLowerCase());
    if (!Object.values(flavor?.chatter?.[id as SpeciesId] ?? {}).some((lines) => lines?.length)) missing.push(`flavor: ${id} has no lines`);
  }
  for (const id of SIGNS) if (!flavor?.signs?.[id]) missing.push(`flavor: no ${id} sign`);
  for (const { id, who } of SOUVENIRS) if (!flavor?.souvenirs?.[id] || !flavor.chatter?.[who]?.souvenir?.length) missing.push(`flavor: the ${id} needs a name, and somebody to explain it`);
  // The Bobs share a name. That's the joke, and nobody types it to pick one.
  for (const id of CONSULTANTS) {
    if (!flavor?.cast?.[id]?.name) missing.push(`flavor: ${id} needs a name`);
    for (const place of ['audit', 'stop']) if (!flavor?.chatter?.[id]?.[place]?.length) missing.push(`flavor: ${id} has no ${place} lines`);
  }
  for (const place of ['audit', 'stop']) {
    const [a, b] = CONSULTANTS.map((id) => flavor?.chatter?.[id]?.[place]?.length ?? 0);
    if (a !== b) errors.push(`flavor: the Bobs speak in pairs, and their ${place} lines don't match up`);
  }
  const known: readonly string[] = [...species, ...CONSULTANTS, 'all'];
  for (const id of [...Object.keys(flavor?.cast ?? {}), ...Object.keys(flavor?.chatter ?? {}), ...Object.keys(flavor?.work ?? {})]) {
    if (!known.includes(id)) errors.push(`flavor: there's no ${id} in the cast`);
  }
  return { errors, missing };
}
