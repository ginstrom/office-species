/**
 * What the office sounds like, and when it keeps quiet. The rules are in the
 * design, section 5. Pure: the player (renderer/src/sound) does the playing.
 */

export type Chatter = 'off' | 'sometimes' | 'often';

export interface SoundSettings {
  /** Absent until someone has said. Nothing plays before that. */
  on?: boolean;
  /** 0 to 1. The master scales the other two. */
  master?: number;
  music?: number;
  effects?: number;
  /** A mute leaves the volume where it was. The master's is `on`. */
  musicMuted?: boolean;
  effectsMuted?: boolean;
  chatter?: Chatter;
}

export type Sound = Required<SoundSettings> & { asked: boolean };

const CHATTER: readonly Chatter[] = ['off', 'sometimes', 'often'];
const level = (v: unknown, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : or);

/** The settings with every gap filled. The file can be edited by hand, so nothing in it is trusted. */
export function soundOf(raw: unknown): Sound {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    asked: typeof s.on === 'boolean',
    on: s.on === true,
    master: level(s.master, 1),
    music: level(s.music, 0.4),
    effects: level(s.effects, 0.7),
    musicMuted: s.musicMuted === true,
    effectsMuted: s.effectsMuted === true,
    chatter: CHATTER.find((c) => c === s.chatter) ?? 'sometimes'
  };
}

/** How loud each one comes out, with the master volume and the mutes counted. */
export function loudness(s: Sound): { music: number; effects: number } {
  const master = s.on ? s.master : 0;
  return { music: s.musicMuted ? 0 : master * s.music, effects: s.effectsMuted ? 0 : master * s.effects };
}

// ─── Music ──────────────────────────────────────────────────────────────────

export type Mood = 'work' | 'busy' | 'idle' | 'overtime' | 'audit';
export const MOODS: readonly Mood[] = ['work', 'busy', 'idle', 'overtime', 'audit'];

export interface OfficeNow { working: number; auditing: boolean; hour: number }

/** This many at once is a busy office. */
export const BUSY_FROM = 4;

/** What the office is doing, for the music. */
export function moodOf({ working, auditing, hour }: OfficeNow): Mood {
  if (auditing) return 'audit';
  // 残業: somebody has to be there for it.
  if (working > 0 && (hour >= 22 || hour < 5)) return 'overtime';
  if (working >= BUSY_FROM) return 'busy';
  return working > 0 ? 'work' : 'idle';
}

/** Who the circuit breaker is watching. It reports on every beat, and a stop is only news once. */
export class Audit {
  private levels = new Map<string, string>();
  get on(): boolean { return this.levels.size > 0; }
  /** Somebody who has left isn't being watched. */
  keep(present: ReadonlySet<string>): void { for (const id of this.levels.keys()) if (!present.has(id)) this.levels.delete(id); }
  /** Take a report. True if it has just stopped somebody. */
  see(agent: string, level: string): boolean {
    const stopped = level === 'stopped' && this.levels.get(agent) !== 'stopped';
    if (level === 'healthy') this.levels.delete(agent); else this.levels.set(agent, level);
    return stopped;
  }
}

/** How long a mood has to last before the music follows it. */
const SETTLE_MS: Record<Mood, number> = { work: 20_000, busy: 45_000, idle: 60_000, overtime: 60_000, audit: 3_000 };

/** The mood the music is in, which changes only once a new one has lasted. */
export class MoodKeeper {
  private current: Mood | null = null;
  private next: Mood | null = null;
  private since = 0;

  /** Tell it what the office is doing now. Returns the mood to play. */
  see(mood: Mood, now: number): Mood {
    if (this.current === null) this.current = mood;
    if (mood === this.current) { this.next = null; return this.current; }
    if (mood !== this.next) { this.next = mood; this.since = now; }
    if (now - this.since >= SETTLE_MS[mood]) { this.current = mood; this.next = null; }
    return this.current;
  }
}

/**
 * The tracks a mood can play. Tracks are files named for a mood, `work-1`, `work-2`,
 * and any of them can be missing: a mood with none borrows the ordinary ones,
 * and an office with none is silent.
 */
export function tracksFor(tracks: readonly string[], mood: Mood): string[] {
  const of = (m: Mood): string[] => tracks.filter((t) => t === m || t.startsWith(`${m}-`)).sort();
  return of(mood).length ? of(mood) : of('work');
}

/** The one after `last`, or the first. */
export function trackFor(tracks: readonly string[], mood: Mood, last: string | null): string | null {
  const choice = tracksFor(tracks, mood);
  if (!choice.length) return null;
  return choice[(choice.indexOf(last ?? '') + 1) % choice.length];
}

// ─── Effects ────────────────────────────────────────────────────────────────

export type Cue =
  | 'pickup' | 'finish' | 'report' | 'victory' | 'approval.asked' | 'approval.given' | 'hired' | 'failure' | 'budget' | 'click';

interface CueRule {
  /** Plays with the window hidden too, because someone may be needed. */
  away?: true;
  /** The same cue again within this long is the same moment, and plays once. */
  gapMs: number;
}

export const CUES: Record<Cue, CueRule> = {
  pickup: { gapMs: 600 },
  finish: { gapMs: 1500 },
  report: { gapMs: 1500 },
  victory: { gapMs: 10_000 },
  'approval.asked': { away: true, gapMs: 3000 },
  'approval.given': { gapMs: 300 },
  hired: { gapMs: 2000 },
  failure: { away: true, gapMs: 5000 },
  budget: { gapMs: 5000 },
  click: { gapMs: 60 }
};

export interface Surroundings { hidden: boolean; microphone: boolean }

export const musicMayPlay = (s: Sound, { hidden, microphone }: Surroundings): boolean => loudness(s).music > 0 && !hidden && !microphone;
export const cueMayPlay = (cue: Cue, s: Sound, { hidden, microphone }: Surroundings): boolean =>
  loudness(s).effects > 0 && !microphone && (!hidden || CUES[cue].away === true);

/** Lets one of each cue through at a time. */
export class CueGate {
  private last = new Map<Cue, number>();
  pass(cue: Cue, now: number): boolean {
    const before = this.last.get(cue);
    if (before !== undefined && now - before < CUES[cue].gapMs) return false;
    this.last.set(cue, now);
    return true;
  }
}
