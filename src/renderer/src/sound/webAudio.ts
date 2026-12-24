/**
 * The speakers: Web Audio, made the first time something plays, so an office
 * with its sound off never opens an audio device.
 *
 * Every file is optional. A fork can take the music out (LICENSE-ASSETS), and
 * the app runs the same without it.
 */
import type { Cue } from '@shared/sound';
import type { Speakers } from './player';

const nameOf = (path: string): string => path.split('/').pop()!.replace(/\.[^.]+$/, '');
const byName = (found: Record<string, unknown>): Map<string, string> =>
  new Map(Object.entries(found).map(([path, url]) => [nameOf(path), url as string]));

const MUSIC = byName(import.meta.glob('@assets/music/*.{opus,ogg,mp3}', { eager: true, query: '?url', import: 'default' }));
const BANKS = byName(import.meta.glob('@assets/sfx/*.opus', { eager: true, query: '?url', import: 'default' }));
const SPRITES = Object.values(import.meta.glob('@assets/sfx/*.json', { eager: true, import: 'default' })) as Bank[];

interface Bank { resources: string[]; spritemap: Record<string, { start: number; end: number }> }

const FADE = 2.5;
const BANK = 'office';

export class WebSpeakers implements Speakers {
  readonly tracks = [...MUSIC.keys()];
  private ctx: AudioContext | null = null;
  private musicOut!: GainNode;
  private effectsOut!: GainNode;
  private levels = { music: 0, effects: 0 };
  private deck: { audio: HTMLAudioElement; gain: GainNode } | null = null;
  private sounding = new Set<AudioBufferSourceNode>();
  private bank: Promise<AudioBuffer | null> | null = null;
  private turn = new Map<Cue, number>();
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
    this.musicOut.gain.setTargetAtTime(music, this.ctx.currentTime, 0.05);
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

  effect(cue: Cue): void {
    const url = BANKS.get(BANK);
    const sprite = SPRITES.find((s) => s.resources.includes(`${BANK}.opus`));
    const takes = Object.keys(sprite?.spritemap ?? {}).filter((m) => m.startsWith(`${BANK}.${cue}#`));
    if (!url || !sprite || !takes.length) return;
    const ctx = this.open();
    this.bank ??= fetch(url).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b))
      .catch((e) => { console.warn(`[sound] effects: ${e}`); return null; });
    const turn = this.turn.get(cue) ?? 0;
    this.turn.set(cue, turn + 1);
    const { start, end } = sprite.spritemap[takes[turn % takes.length]];
    const hushes = this.hushes;
    void this.bank.then((buffer) => {
      if (!buffer || hushes !== this.hushes) return;
      const source = new AudioBufferSourceNode(ctx, { buffer });
      source.connect(this.effectsOut);
      source.onended = () => { this.sounding.delete(source); };
      this.sounding.add(source);
      source.start(0, start, end - start);
    });
  }

  hush(): void {
    this.hushes++;
    this.deck?.audio.pause();
    for (const source of this.sounding) source.stop();
    this.sounding.clear();
  }
}
