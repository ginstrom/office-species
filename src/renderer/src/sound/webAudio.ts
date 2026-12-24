/**
 * The speakers: Web Audio, made the first time something plays, so an office
 * with its sound off never opens an audio device.
 *
 * Every file is optional. A fork can take the music out (LICENSE-ASSETS), and
 * the app runs the same without it.
 */
import type { Cue } from '@shared/sound';
import type { Utterance } from '@shared/speech';
import { localeInfo } from '@/i18n';
import type { Speakers } from './player';

const nameOf = (path: string): string => path.split('/').pop()!.replace(/\.[^.]+$/, '');
const byName = (found: Record<string, unknown>): Map<string, string> =>
  new Map(Object.entries(found).map(([path, url]) => [nameOf(path), url as string]));

const MUSIC = byName(import.meta.glob('@assets/music/*.{opus,ogg,mp3}', { eager: true, query: '?url', import: 'default' }));
const BANKS = byName(import.meta.glob('@assets/sfx/*.opus', { eager: true, query: '?url', import: 'default' }));
/** `ja/bear.please-1`, and so on. A language can have all of its lines recorded, some or none. */
const VOICES = new Map(Object.entries(import.meta.glob('../../../locales/*/voice/*.opus', { eager: true, query: '?url', import: 'default' }))
  .map(([path, url]) => { const [code, , file] = path.split('/').slice(-3); return [`${code}/${nameOf(file)}`, url as string]; }));
const SPRITES = Object.values(import.meta.glob('@assets/sfx/*.json', { eager: true, import: 'default' })) as Bank[];

interface Bank { resources: string[]; spritemap: Record<string, { start: number; end: number }> }

const FADE = 2.5;
const BANK = 'office';
/** How far the music drops while somebody is talking. */
const DUCK = 0.35;

export class WebSpeakers implements Speakers {
  readonly tracks = [...MUSIC.keys()];
  private ctx: AudioContext | null = null;
  private musicOut!: GainNode;
  private effectsOut!: GainNode;
  private levels = { music: 0, effects: 0 };
  private deck: { audio: HTMLAudioElement; gain: GainNode } | null = null;
  private sounding = new Set<AudioBufferSourceNode>();
  private bank: Promise<AudioBuffer | null> | null = null;
  private turn = new Map<string, number>();
  private talking = 0;
  /** Raised by `hush`, so an effect still being decoded doesn't play after it. */
  private hushes = 0;

  constructor(private readonly onEnded: () => void) {}

  private open(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.musicOut = new GainNode(this.ctx, { gain: this.levels.music });
      this.effectsOut = new GainNode(this.ctx, { gain: this.levels.effects });
      this.musicOut.connect(this.ctx.destination);
      this.effectsOut.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  volumes(music: number, effects: number): void {
    this.levels = { music, effects };
    if (!this.ctx) return;
    this.musicOut.gain.setTargetAtTime(this.talking ? music * DUCK : music, this.ctx.currentTime, 0.05);
    this.effectsOut.gain.setTargetAtTime(effects, this.ctx.currentTime, 0.05);
  }

  music(track: string | null): void {
    const old = this.deck;
    this.deck = null;
    const url = track === null ? undefined : MUSIC.get(track);
    if (!old && !url) return;
    const ctx = this.open();
    if (old) {
      old.gain.gain.cancelScheduledValues(ctx.currentTime);
      old.gain.gain.setTargetAtTime(0, ctx.currentTime, FADE / 4);
      setTimeout(() => { old.audio.pause(); old.audio.removeAttribute('src'); old.gain.disconnect(); }, FADE * 1000);
    }
    if (!url) return;
    const audio = new Audio(url);
    const gain = new GainNode(ctx, { gain: 0 });
    ctx.createMediaElementSource(audio).connect(gain).connect(this.musicOut);
    const deck = { audio, gain };
    audio.addEventListener('ended', () => { if (this.deck === deck) this.onEnded(); });
    gain.gain.setTargetAtTime(1, ctx.currentTime, FADE / 4);
    this.deck = deck;
    void audio.play().catch((e) => console.warn(`[sound] ${track}: ${e}`));
  }

  hold(held: boolean): void {
    if (!this.deck) return;
    if (held) this.deck.audio.pause();
    else void this.deck.audio.play().catch((e) => console.warn(`[sound] music: ${e}`));
  }

  /** The next take of something that has several, so the same one isn't heard twice running. */
  private next(of: string, takes: readonly string[]): string {
    const turn = this.turn.get(of) ?? 0;
    this.turn.set(of, turn + 1);
    return takes[turn % takes.length];
  }

  say({ species, takes }: Utterance, lasts: (ms: number) => void): void {
    const recorded = takes.map((take) => VOICES.get(`${localeInfo().code}/${take}`)).filter((url) => url !== undefined);
    const ctx = this.open();
    const hushes = this.hushes;
    const talk = (source: AudioBufferSourceNode | null, seconds: number): void => {
      lasts(seconds * 1000);
      if (!source) return;
      this.talking++;
      this.volumes(this.levels.music, this.levels.effects);
      source.addEventListener('ended', () => { this.talking--; this.volumes(this.levels.music, this.levels.effects); });
    };
    // With no recording, a few notes in its own voice.
    if (!recorded.length) { this.play(`say.${species.replace('-', '')}`, talk); return; }
    void fetch(this.next(takes[0], recorded)).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b)).then((buffer) => {
      if (hushes !== this.hushes) { talk(null, 0); return; }
      talk(this.sound(buffer), buffer.duration);
    }).catch((e) => { console.warn(`[sound] ${takes[0]}: ${e}`); talk(null, 0); });
  }

  private sound(buffer: AudioBuffer, from = 0, length = buffer.duration): AudioBufferSourceNode {
    const source = new AudioBufferSourceNode(this.ctx!, { buffer });
    source.connect(this.effectsOut);
    source.addEventListener('ended', () => { this.sounding.delete(source); });
    this.sounding.add(source);
    source.start(0, from, length);
    return source;
  }

  effect(cue: Cue): void { this.play(cue); }

  /** One of the takes of something in the bank. `then` hears what played, or null for nothing, and for how long. */
  private play(name: string, then: (source: AudioBufferSourceNode | null, seconds: number) => void = () => {}): void {
    const url = BANKS.get(BANK);
    const sprite = SPRITES.find((s) => s.resources.includes(`${BANK}.opus`));
    const takes = Object.keys(sprite?.spritemap ?? {}).filter((m) => m.startsWith(`${BANK}.${name}#`));
    if (!url || !sprite || !takes.length) { then(null, 0); return; }
    const ctx = this.open();
    this.bank ??= fetch(url).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b))
      .catch((e) => { console.warn(`[sound] effects: ${e}`); return null; });
    const { start, end } = sprite.spritemap[this.next(name, takes)];
    const hushes = this.hushes;
    void this.bank.then((buffer) => {
      if (!buffer || hushes !== this.hushes) { then(null, 0); return; }
      then(this.sound(buffer, start, end - start), end - start);
    });
  }

  hush(): void {
    this.hushes++;
    this.deck?.audio.pause();
    for (const source of this.sounding) source.stop();
    this.sounding.clear();
  }
}
