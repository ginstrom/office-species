/** The characters' faces. The files are made from the office's sprites by tools/phone-faces.cjs. */
import { Image, type ImageSourcePropType } from 'react-native';
import { speciesOf } from '../../../src/shared/species';

const UNKNOWN = require('../../assets/faces/unknown.png') as ImageSourcePropType;
/** Metro packs only what is named here. */
const FACES = new Map<string, ImageSourcePropType>([
  ['bear', require('../../assets/faces/bear.png')],
  ['bobcat-a', require('../../assets/faces/bobcat_a.png')],
  ['bobcat-b', require('../../assets/faces/bobcat_b.png')],
  ['colt', require('../../assets/faces/colt.png')],
  ['donkey', require('../../assets/faces/donkey.png')],
  ['frog', require('../../assets/faces/frog.png')],
  ['gibbon', require('../../assets/faces/gibbon.png')],
  ['kangaroo', require('../../assets/faces/kangaroo.png')],
  ['pig', require('../../assets/faces/pig.png')],
  ['shark', require('../../assets/faces/shark.png')]
]);

export const faceOf = (character = ''): ImageSourcePropType => FACES.get(speciesOf(character) ?? character) ?? UNKNOWN;

/** The name is beside it, so a screen reader passes it by. */
export function Face({ character }: { character: string | undefined }) {
  return (
    <Image testID="face" source={faceOf(character)} style={{ width: 44, height: 52 }} fadeDuration={0}
      accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
  );
}
