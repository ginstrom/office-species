/** How the rest of the app has an animal say something aloud. The words must be on screen already. */
import { utterance } from '@shared/language';
import type { SpeakerId } from '@shared/species';
import type { Chatter } from '@shared/sound';
import type { Occasion, Utterance } from '@shared/speech';

type Speaker = (what: Utterance, occasion: Occasion) => void;
let often: Chatter = 'sometimes';
let speaker: Speaker | null = null;

export const speak = (species: SpeakerId, text: string, occasion: Occasion): void => speaker?.(utterance(species, text), occasion);

/** Two of them, one after the other, so nobody gets a word in between. */
export const speakTogether = ([first, second]: [[SpeakerId, string], [SpeakerId, string]]): void =>
  speaker?.({ ...utterance(...first), then: utterance(...second) }, 'work');

/** How much small talk there is. The bubbles follow it too, with the sound on or off. */
export const setChatter = (now: Chatter): void => { often = now; };
export const chatterNow = (): Chatter => often;

export function onSpeak(f: Speaker): () => void {
  speaker = f;
  return () => { if (speaker === f) speaker = null; };
}
