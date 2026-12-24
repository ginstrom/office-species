// The cast's names and colours, in the shape that upstream's code expects.
// No pixi and no pictures, so the store and the modals can import it cheaply.
// Who is in the cast is decided in src/shared/species.ts.

import { castBlurb, castName } from '@shared/language';
import { DEFAULT_SPECIES, ORCHESTRATOR, SPECIES, SPECIES_COLOR, speciesOf, type SpeciesId } from '@shared/species';
import { SPRITE_H, SPRITE_W } from '@/theme/cast';

/** What an agent's `character` field may hold. */
export type OfficeCharacterName = SpeciesId;

export interface CastMember {
  name: OfficeCharacterName;
  /** In the language in use, like the blurb: read it when you need it. */
  readonly displayName: string;
  /** Accent colour (hex), for the glow around a selected character. */
  shirt: string;
  /** Shown when this character is picked and has no description yet. */
  readonly blurb: string;
}

/** Everyone, in display order. */
export const OFFICE_CAST: CastMember[] = SPECIES.map((name) => {
  return {
    name,
    shirt: SPECIES_COLOR[name],
    get displayName() { return castName(name); },
    get blurb() { return castBlurb(name); }
  };
});

/** Everyone the user can hire: the bear already runs the place. */
export const HIREABLE_CAST = OFFICE_CAST.filter((c) => c.name !== ORCHESTRATOR);

export const CAST_BY_NAME = Object.fromEntries(OFFICE_CAST.map((c) => [c.name, c])) as Record<OfficeCharacterName, CastMember>;

/** Also what an unknown character falls back to. */
export const DEFAULT_CHARACTER: OfficeCharacterName = DEFAULT_SPECIES;

/** Undefined for a character we can't draw: callers fall back to DEFAULT_CHARACTER. */
export function castMemberFor(name: string): CastMember | undefined {
  const species = speciesOf(name);
  return species && CAST_BY_NAME[species];
}

export function hexToNumber(hex: string): number {
  return parseInt(hex.replace('#', ''), 16);
}

/** Portrait size, in source pixels. */
export const PORTRAIT_W = SPRITE_W;
export const PORTRAIT_H = SPRITE_H;
