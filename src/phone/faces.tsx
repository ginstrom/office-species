/** The animals' faces, drawn at twice their size. */
import { DEFAULT_SPECIES, speciesOf } from '../shared/species';

const FILES = import.meta.glob<string>('../../assets/sprites/*__front_0.png', { eager: true, query: '?url', import: 'default' });
const urls = new Map(Object.entries(FILES).map(([file, url]) => [file.split('/').pop()!.replace('__front_0.png', ''), url]));

/** Sprite files have no dash in a name. An animal we can't draw gets the default one. */
export function Face({ character }: { character: string | undefined }) {
  const src = urls.get((character ?? '').replace('-', '_')) ?? urls.get(speciesOf(character ?? '') ?? DEFAULT_SPECIES);
  return <img className="face" src={src} alt="" width={44} height={52} />;
}
