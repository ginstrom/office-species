/**
 * Decides what plays. It's told the settings, whether the window is hidden,
 * whether the microphone is on, and what the office is doing. The `Speakers`
 * it's given make the noise (webAudio.ts), or in a test write it down.
 */
import {
  CueGate, MoodKeeper, cueMayPlay, loudness, musicMayPlay, soundOf, trackFor, tracksFor,
  type Cue, type Mood, type Sound, type Surroundings
} from '@shared/sound';
import { Floor, mayTalk, type Occasion, type Utterance } from '@shared/speech';

export interface Speakers {
  /** The tracks there are, by file name without its ending. May be none. */
  readonly tracks: readonly string[];
  /** Fade to a track, or to silence. */
  music(track: string | null): void;
  /** Hold the music where it is, or carry on from there. */
  hold(held: boolean): void;
  effect(cue: Cue): void;
  /** Say it, with the music down, and call back with how many ms it lasts. */
  say(what: Utterance, lasts: (ms: number) => void): void;
  volumes(music: number, effects: number): void;
  /** Cut off everything that's sounding, at once. */
  hush(): void;
}

const PLEASE_MS = 1200;
/** The answer's bubble comes up this long after the question's (scene/office/Bobs.ts). */
const ANSWER_MS = 3100;

export class SoundPlayer {
  private sound: Sound = soundOf(undefined);
  private around: Surroundings = { hidden: false, microphone: false };
  private readonly moods = new MoodKeeper();
  private readonly gate = new CueGate();
  private readonly floor = new Floor();
  private please: ReturnType<typeof setTimeout> | undefined;
  private mood: Mood | null = null;
  private track: string | null = null;
  private held = true;

  constructor(private readonly speakers: Speakers, private readonly now: () => number = Date.now) {}

  settings(raw: unknown): void {
    const was = this.sound;
    this.sound = soundOf(raw);
    const { music, effects } = loudness(this.sound);
    this.speakers.volumes(music, effects);
    if (was.on && !this.sound.on) this.speakers.hush();
    this.follow();
  }

  surroundings(around: Partial<Surroundings>): void {
    const was = this.around;
    this.around = { ...was, ...around };
    if (!was.microphone && this.around.microphone) this.speakers.hush();
    this.follow();
  }

  /** Say what the office is doing. Call it now and then: a mood has to last before the music changes. */
  office(mood: Mood): void {
    const settled = this.moods.see(mood, this.now());
    if (settled === this.mood) return;
    this.mood = settled;
    this.change();
    this.follow();
  }

  /** The track ran out: on to the next one of the same mood. */
  ended(): void { this.change(true); this.follow(); }

  cue(cue: Cue): void {
    if (cueMayPlay(cue, this.sound, this.around) && this.gate.pass(cue, this.now())) this.speakers.effect(cue);
  }

  /** Somebody wants to say what's on screen. Often the answer is no. */
  speak(what: Utterance, occasion: Occasion): void {
    // Handing out several jobs at once, the bear says it once, at the last desk.
    if (occasion === 'please') { clearTimeout(this.please); this.please = setTimeout(() => this.say(what, occasion), PLEASE_MS); }
    else this.say(what, occasion);
  }

  private say(what: Utterance, occasion: Occasion): void {
    if (this.floor.ask(occasion, this.sound, this.around, this.now())) this.aloud(what);
  }

  /** With an answer to come, the floor stays taken until that's over too. */
  private aloud({ then, ...what }: Utterance): void {
    this.speakers.say(what, (ms) => {
      if (!then) { this.floor.lasts(ms, this.now()); return; }
      setTimeout(() => {
        if (mayTalk(this.sound, this.around)) this.aloud(then);
        else this.floor.lasts(0, this.now());
      }, Math.max(ms, ANSWER_MS));
    });
  }

  private change(ended = false): void {
    if (!this.mood) return;
    // Two moods can share a track. It plays on, unless it has ended.
    if (!ended && this.track !== null && tracksFor(this.speakers.tracks, this.mood).includes(this.track)) return;
    this.track = trackFor(this.speakers.tracks, this.mood, this.track);
    this.started = false;
  }

  private started = false;
  private follow(): void {
    const play = musicMayPlay(this.sound, this.around) && this.track !== null;
    if (play && !this.started) { this.started = true; this.speakers.music(this.track); }
    if (play === !this.held) return;
    this.held = !play;
    this.speakers.hold(this.held);
  }
}
