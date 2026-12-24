/**
 * How the cast looks: which picture each species uses, and how big it is.
 *
 * The animals are drawn in art/ and exported by sprite-tool to assets/sprites.
 * Upstream draws people from parts instead, so this takes the place of its
 * portraitArt.ts and costumes.ts. test/cast.test.cjs checks that every species
 * has every picture.
 */
import { DEFAULT_SPECIES, speciesOf, type SpeciesId } from '@shared/species';

const files = import.meta.glob<string>('@assets/sprites/*__*.png', { eager: true, query: '?url', import: 'default' });
const urls = new Map(Object.entries(files).map(([file, url]) => [file.split('/').pop()!.replace('.png', ''), url]));

export const SPRITE_W = 22;
export const SPRITE_H = 26;

/** Bubbles and status marks sit this much lower than over upstream's 32px people. */
export const HEAD_DROP = 32 - SPRITE_H;

/** Pixels hidden below the desk when seated: facing us, and facing away. */
export const SEAT_CROP = { front: 5, back: 1 };

/** Standing, left step, right step. */
export type Pose = 0 | 1 | 2;
const POSES: readonly Pose[] = [0, 1, 2];

const images = new Map<string, Promise<HTMLImageElement>>();

function load(name: string): Promise<HTMLImageElement> {
  let image = images.get(name);
  if (!image) {
    image = (async () => {
      const el = new Image();
      el.src = urls.get(name) ?? '';
      await el.decode();
      return el;
    })();
    image.catch(() => images.delete(name)); // so the next caller tries again
    images.set(name, image);
  }
  return image;
}

const drawable = (id: string): SpeciesId => speciesOf(id) ?? DEFAULT_SPECIES;

/** The picture for cards and the picker. An id we can't draw gets the default species. */
export function loadPortrait(id: string): Promise<HTMLImageElement> {
  return load(`${drawable(id)}__front_0`);
}

/** The pictures of a species taking and finishing work, by name. */
export async function loadActs(id: string): Promise<Map<string, HTMLImageElement>> {
  const prefix = `${id}_act__`;
  const names = [...urls.keys()].filter((name) => name.startsWith(prefix));
  return new Map(await Promise.all(names.map(async (name) => [name.slice(prefix.length), await load(name)] as const)));
}

/** The walking pictures, seen from the front and from behind. */
export const loadPoses = (id: string) => posesOf(drawable(id));

/** The Bobs aren't in the cast, and sprite-tool allows no dash in a name. */
export const loadConsultant = (id: string) => posesOf(id.replace('-', '_'));

async function posesOf(sprite: string): Promise<{ front: HTMLImageElement[]; back: HTMLImageElement[] }> {
  const side = (view: 'front' | 'back') => Promise.all(POSES.map((pose) => load(`${sprite}__${view}_${pose}`)));
  const [front, back] = await Promise.all([side('front'), side('back')]);
  return { front, back };
}
