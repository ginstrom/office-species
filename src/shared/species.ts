/**
 * The cast, by species. An agent's `character` holds one of these ids, so they
 * stay the same when a name changes.
 *
 * Plain data, for main and the window alike. The sprites are in
 * src/renderer/src/theme/cast.ts. The Bobs aren't here because they aren't
 * agents: they come with the spending checks. See docs/designs/office-species.md.
 *
 * The names are the English ones. They move to the locale folders in M2.
 */
export const SPECIES = ['bear', 'gibbon', 'pig', 'shark', 'colt', 'kangaroo', 'frog', 'donkey'] as const;
export type SpeciesId = typeof SPECIES[number];

/** Runs the office. Everyone else can be hired. */
export const ORCHESTRATOR: SpeciesId = 'bear';

/** Who turns up when nobody was picked, or the pick can't be drawn. */
export const DEFAULT_SPECIES: SpeciesId = 'gibbon';

export interface SpeciesInfo {
  displayName: string;
  /** Accent for the glow around a selected character. */
  color: string;
  blurb: string;
}

export const SPECIES_INFO: Readonly<Record<SpeciesId, SpeciesInfo>> = {
  bear: { displayName: 'Bill Lumbear', color: '#8cc8ea', blurb: 'Runs the office' },
  gibbon: { displayName: 'Peter Gibbon', color: '#a9cbb0', blurb: 'Software' },
  pig: { displayName: 'Hamilton', color: '#f8bcb8', blurb: 'Collation' },
  shark: { displayName: 'Sameru', color: '#8fa9c9', blurb: 'Software' }, // placeholder: サメール, until it has an English name
  colt: { displayName: 'Michael Colton', color: '#ffd166', blurb: 'Software' },
  kangaroo: { displayName: 'Joeyanna', color: '#e2574c', blurb: 'Front of house' },
  frog: { displayName: 'Tom Croakowski', color: '#9ccf72', blurb: 'Customer relations' },
  donkey: { displayName: 'Robarence', color: '#aaa1a8', blurb: 'Lives next door' } // placeholder: ロバレンス
};

/** The species for a stored character, or undefined. Offices opened with 0.0.1
 *  before the animals arrived have upstream's boss on file. */
export function speciesOf(id: string): SpeciesId | undefined {
  return isSpecies(id) ? id : id === 'michael' ? ORCHESTRATOR : undefined;
}

export function isSpecies(id: unknown): id is SpeciesId {
  return typeof id === 'string' && (SPECIES as readonly string[]).includes(id);
}
