// Break-room small talk. The lines are written per language, in the flavor.json
// of each folder in src/locales. Upstream's quote its own show, so they aren't here.

import { chatterExchange, chatterLine } from '@shared/language';
import type { OfficeCharacterName } from './cast';

/** Where an agent is lingering: picks a line that fits. */
export type BreakSpot = 'coffee' | 'vending' | 'snack' | 'table';

/** What one animal mutters at a break spot, if it has a line in this language. */
export function pickSoloLine(character: OfficeCharacterName, spot: BreakSpot, seed: number): string | undefined {
  return chatterLine(character, spot, seed);
}

/** A conversation for two animals at one table. Beats alternate, starting with the speaker. */
export function pickExchange(_speaker: OfficeCharacterName, seed: number): readonly string[] | undefined {
  return chatterExchange(seed);
}
