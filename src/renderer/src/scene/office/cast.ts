// The cast as the scene draws it: the roster, plus sprite frames as textures.

import { Texture } from 'pixi.js';
import { loadPoses } from '@/theme/cast';
import {
  OFFICE_CAST,
  CAST_BY_NAME,
  DEFAULT_CHARACTER,
  castMemberFor,
  hexToNumber,
  type OfficeCharacterName,
  type CastMember
} from './castRoster';

// Re-exported so scene code has one place to import the roster and frames from.
export { OFFICE_CAST, CAST_BY_NAME, DEFAULT_CHARACTER, castMemberFor, hexToNumber };
export type { OfficeCharacterName, CastMember };

const frameCache = new Map<string, Texture[][]>();

function toTexture(image: HTMLImageElement): Texture {
  const texture = Texture.from(image);
  texture.source.scaleMode = 'nearest';
  return texture;
}

/**
 * The frame grid that CharacterSprite expects: 3 rows (down, up, right) of 7
 * frames [walk1, walk2, walk3, type1, type2, read1, read2]. Walking sideways
 * reuses the front view, so we always see a face.
 */
export async function getCastFrames(name: OfficeCharacterName): Promise<Texture[][]> {
  const cached = frameCache.get(name);
  if (cached) return cached;
  const { front, back } = await loadPoses(name);
  const toRow = (images: HTMLImageElement[]): Texture[] => {
    const [stand, stepL, stepR] = images.map(toTexture);
    return [stand, stepL, stepR, stand, stand, stand, stand];
  };
  const frontRow = toRow(front);
  const frames = [frontRow, toRow(back), frontRow];
  frameCache.set(name, frames);
  return frames;
}
