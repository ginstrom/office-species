/**
 * The cast, by species. An agent's `character` holds one of these ids, so they
 * stay the same when a name changes.
 *
 * Plain data, for main and the window alike. The sprites are in
 * src/renderer/src/theme/cast.ts. See docs/designs/office-species.md.
 *
 * Their names and blurbs are written per language, in src/locales, and read
 * through castName() and castBlurb() in ./language.ts.
 */
export const SPECIES = ['bear', 'gibbon', 'pig', 'shark', 'colt', 'kangaroo', 'frog', 'donkey'] as const;
export type SpeciesId = typeof SPECIES[number];

/** The Bobs. They aren't agents and can't be hired: they come with the spending checks. */
export const CONSULTANTS = ['bobcat-a', 'bobcat-b'] as const;
/** Anyone with a name and lines. */
export type SpeakerId = SpeciesId | typeof CONSULTANTS[number];

/** Runs the office. Everyone else can be hired. */
export const ORCHESTRATOR: SpeciesId = 'bear';

/** Who turns up when nobody was picked, or the pick can't be drawn. */
export const DEFAULT_SPECIES: SpeciesId = 'gibbon';

/** Accent for the glow around a selected character. */
export const SPECIES_COLOR: Readonly<Record<SpeciesId, string>> = {
  bear: '#8cc8ea',
  gibbon: '#a9cbb0',
  pig: '#f8bcb8',
  shark: '#8fa9c9',
  colt: '#ffd166',
  kangaroo: '#e2574c',
  frog: '#9ccf72',
  donkey: '#aaa1a8'
};

/** The species for a stored character, or undefined. Offices opened with 0.0.1
 *  before the animals arrived have upstream's boss on file. */
export function speciesOf(id: string): SpeciesId | undefined {
  return isSpecies(id) ? id : id === 'michael' ? ORCHESTRATOR : undefined;
}

export function isSpecies(id: unknown): id is SpeciesId {
  return typeof id === 'string' && (SPECIES as readonly string[]).includes(id);
}
