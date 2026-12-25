/**
 * What the animals say aloud, and when they keep it to themselves. The rules
 * are in the design, section 5 ("Chatter"). Pure: the player does the speaking.
 */
import { loudness, type Chatter, type Sound, type Surroundings } from './sound';
import type { SpeakerId } from './species';

/** A line, and how to record it. One that's only text has no recording. */
export type Line = string | {
  /** Names the recording. */
  id: string;
  text: string;
  /** What the engine is given: the reading, or only the part that's said aloud. */
  spoken?: string;
  emotion?: string;
  intensity?: number;
  /** Another throw of the dice, when the engine swallowed a word. */
  seed?: number;
  /** Recorded this many times over, for a joke that is its own repetition. Or one entry for each, saying how. */
  takes?: number | { emotion?: string; intensity?: number; spoken?: string; seed?: number }[];
};

export const textOf = (line: Line): string => (typeof line === 'string' ? line : line.text);

/** The recordings of a line, by file name. */
export function takesOf(line: Line): string[] {
  if (typeof line === 'string') return [];
  const count = typeof line.takes === 'number' ? line.takes : line.takes?.length ?? 1;
  return Array.from({ length: count }, (_, i) => `${line.id}-${i + 1}`);
}

export interface Utterance { species: SpeakerId; text: string; takes: readonly string[]; /** Somebody's answer, straight after. */ then?: Utterance }

/** `please` is the bear handing out work. `work` goes with a cut-in, and `aside` is small talk. */
export type Occasion = 'please' | 'work' | 'aside';

/** Nobody speaks until the last one has been quiet for this long. */
const GAP_MS = 4_000;
/** At least this long since anybody last spoke on the same sort of occasion. */
const REST_MS: Record<Exclude<Chatter, 'off'>, Record<Occasion, number>> = {
  sometimes: { please: 8 * 60_000, work: 45_000, aside: 3 * 60_000 },
  often: { please: 90_000, work: 0, aside: 40_000 }
};

/** Whether anything said now would be heard, and welcome. */
export const mayTalk = (sound: Sound, { hidden, microphone }: Surroundings): boolean =>
  loudness(sound).effects > 0 && sound.chatter !== 'off' && !hidden && !microphone;

/** Lets one animal speak at a time, and not too often. */
export class Floor {
  private freeAt = 0;
  private last = new Map<Occasion, number>();

  ask(occasion: Occasion, sound: Sound, around: Surroundings, now: number): boolean {
    if (sound.chatter === 'off' || !mayTalk(sound, around) || now < this.freeAt) return false;
    const last = this.last.get(occasion);
    if (last !== undefined && now - last < REST_MS[sound.chatter][occasion]) return false;
    this.last.set(occasion, now);
    this.freeAt = Infinity; // until told how long it takes
    return true;
  }

  /** Whoever has the floor will talk for this long. With nothing to be heard, it's free again at once. */
  lasts(ms: number, now: number): void { this.freeAt = ms > 0 ? now + ms + GAP_MS : now; }
}

/** How long until somebody mutters at their desk again, or null for never. `roll` is 0 to 1. */
export function nextMutter(chatter: Chatter, roll: number): number | null {
  if (chatter === 'off') return null;
  const [least, most] = chatter === 'often' ? [60_000, 120_000] : [4 * 60_000, 9 * 60_000];
  return least + (most - least) * roll;
}

/** Deals out lines so that none comes round again until the others have had a turn. */
export class Rotation {
  private said = new Map<string, Set<string>>();

  next<T extends Line>(from: string, lines: readonly T[], roll: number): T | undefined {
    if (!lines.length) return undefined;
    let said = this.said.get(from);
    if (!said) this.said.set(from, said = new Set());
    let fresh = lines.filter((l) => !said.has(textOf(l)));
    if (!fresh.length) {
      // Start again, but not with the one just heard.
      const last = [...said].at(-1);
      said.clear();
      fresh = lines.length > 1 ? lines.filter((l) => textOf(l) !== last) : [...lines];
    }
    const line = fresh[Math.min(fresh.length - 1, Math.floor(roll * fresh.length))];
    said.add(textOf(line));
    return line;
  }
}
