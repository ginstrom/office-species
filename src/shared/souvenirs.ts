/**
 * What turns up on the break room's shelf as jobs are delivered. It counts jobs
 * and nothing else: not days, tokens or how many agents it took. Nothing is ever
 * taken away.
 */
import type { SpeciesId } from './species';

export const SOUVENIR_IDS = ['carving', 'pennant', 'daruma', 'trophy'] as const;
export type SouvenirId = typeof SOUVENIR_IDS[number];

export interface Souvenir {
  id: SouvenirId;
  /** Stamps in the ledger when it turns up. */
  at: number;
  /** Who left it, and will explain. */
  who: SpeciesId;
}

export const SOUVENIRS: readonly Souvenir[] = [
  { id: 'carving', at: 2, who: 'bear' },
  { id: 'pennant', at: 4, who: 'frog' },
  { id: 'daruma', at: 7, who: 'pig' },
  { id: 'trophy', at: 10, who: 'kangaroo' }
];
/** Who answers for the empty part of the shelf. */
export const SHELF_KEEPER: SpeciesId = 'bear';
export const PAGE = SOUVENIRS[SOUVENIRS.length - 1].at;

export const onShelf = (stamps: number): Souvenir[] => SOUVENIRS.filter((s) => stamps >= s.at);
export const nextSouvenir = (stamps: number): Souvenir | undefined => SOUVENIRS.find((s) => stamps < s.at);
/** What turned up between two counts. */
export const arrivals = (before: number, now: number): Souvenir[] => SOUVENIRS.filter((s) => before < s.at && now >= s.at);
