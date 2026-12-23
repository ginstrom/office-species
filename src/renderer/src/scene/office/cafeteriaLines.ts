// Break-room small talk: a stand-in until the cast get lines of their own (M3).
//
// Upstream's lines quote its own show, so they aren't here. These are plain and
// belong to nobody. The real ones will be written per language, in the locale
// folders, which is why these aren't worth adding to.

import type { OfficeCharacterName } from './cast';

/** Where an agent is lingering: picks a line that fits. */
export type BreakSpot = 'coffee' | 'vending' | 'snack' | 'table';

const pick = <T,>(arr: readonly T[], seed: number): T =>
  arr[((seed % arr.length) + arr.length) % arr.length];

const SOLO: Record<BreakSpot, readonly string[]> = {
  coffee: ["we're out of beans again", 'first cup of the day. and the fifth.', 'who took my mug?'],
  vending: ['it’s stuck. classic.', 'shaking it. gently. respectfully.', 'the machine ate my change'],
  snack: ['who finished the chips??', 'just a little treat', 'second breakfast'],
  table: ['big day. lots of meetings.', 'just five more minutes', 'pretending to read my notes'],
};

/** What one animal mutters at a break spot. `seed` picks the line. */
export function pickSoloLine(_character: OfficeCharacterName, spot: BreakSpot, seed: number): string {
  return pick(SOLO[spot], seed);
}

/** Beats alternate between two animals at a table, starting with the speaker. */
type Exchange = readonly string[];

const EXCHANGES: readonly Exchange[] = [
  ['standup ran 40 minutes.', 'could’ve been an email.'],
  ['is the build green yet?', '...don’t look.'],
  ['who reply-all’d everyone?', 'we don’t talk about it.'],
  ['I’ve watched that clock since 4.', 'weren’t you working?', 'watching the clock.'],
  ['sign this.', 'what is it?', 'doesn’t matter.', '...fine.'],
];

/** A conversation for two animals at one table. */
export function pickExchange(_speaker: OfficeCharacterName, seed: number): Exchange {
  return pick(EXCHANGES, seed);
}
