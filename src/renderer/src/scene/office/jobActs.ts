/**
 * What an animal does when it takes work and when it finishes: the pig stamps
 * his hanko, the frog leaps to a conclusion, and at the very end the bear
 * presents the folder.
 *
 * The pictures are in art/<species>_act. Only what flies is drawn here. (0, 0)
 * is between the feet, up is minus, and the animal is 22 by 26 pixels.
 */
import type { Graphics } from 'pixi.js';
import type { ActKind } from '@shared/jobShow';
import { isSpecies, type SpeciesId } from '@shared/species';

/** How far the sprite is moved and squashed. */
export interface ActPose { up: number; wide: number; tall: number; lean: number }
const REST: ActPose = { up: 0, wide: 1, tall: 1, lean: 0 };

export const ACT_SECONDS: Record<ActKind, number> = { handout: 1.7, pickup: 1.8, finish: 2, deliver: 2.8 };
/** The moment that says it best, for when nothing may move. */
const STILL_AT: Record<ActKind, number> = { handout: 0.7, pickup: 0.75, finish: 1, deliver: 1.4 };

const PAPER = 0xfff8e6, RED = 0xd63a3a, GOLD = 0xffd166;
const CONFETTI = [0xffd93d, 0xff6b6b, 0x6bcb77, 0x4d96ff, 0xf6a6ff];
const IMPACT = 0.55;

type Frames = readonly (readonly [until: number, frame: string])[];
const only = (frame: string): Frames => [[9, frame]];

/** Only the bear hands out and delivers, unless there's no bear to do it. */
const PICTURES: Record<SpeciesId, { pickup: Frames; finish: Frames; handout?: Frames; deliver?: Frames }> = {
  bear: { handout: only('handout'), pickup: only('pickup'), finish: only('finish'), deliver: only('deliver') },
  gibbon: { pickup: [[0.3, 'stand'], [9, 'shrug']], finish: only('hang') },
  pig: { pickup: [[IMPACT, 'windup'], [1.05, 'slam'], [9, 'stamped']], finish: only('finish') },
  shark: { pickup: [[0.3, 'stand'], [9, 'bite']], finish: only('cheer') },
  colt: { pickup: [[0.3, 'stand'], [9, 'card']], finish: only('music') },
  kangaroo: { pickup: only('pouch'), finish: only('badges') },
  frog: { pickup: [[0.2, 'stand'], [0.75, 'leap'], [9, 'conclude']], finish: [[0.7, 'leap'], [9, 'conclude']] },
  donkey: { pickup: only('listen'), finish: only('cheers') }
};
/** Everyone else is pleased with themselves. */
const NO_CONFETTI = new Set(['bear', 'gibbon', 'colt']);

/** Which picture of the act to show, for a species that has them. */
export function pictureAt(species: string, kind: ActKind, at: number, still = false): string | null {
  if (at < 0 || at >= ACT_SECONDS[kind]) return null;
  const t = still ? STILL_AT[kind] : at;
  const acts = isSpecies(species) ? PICTURES[species] : undefined;
  return (acts?.[kind] ?? (kind === 'handout' ? only('stand') : acts?.finish))?.find(([until]) => t < until)?.[1] ?? null;
}

/** What flies about round a picture. */
function flourish(g: Graphics, species: string, kind: ActKind, t: number, fade: number, still: boolean): void {
  if (kind === 'deliver') {
    rays(g, 0, -20, 16, 27, 36 + (still ? 0 : Math.sin(t * 6) * 3), GOLD, fade * 0.9, still ? 0 : t * 0.5, true);
    if (!still) { confetti(g, t - 0.35, 34, -30); confetti(g, t - 1, 20, -30); }
  } else if (kind === 'finish') {
    if (!still && !NO_CONFETTI.has(species)) confetti(g, t - 0.15, 24, -44);
  } else if (kind === 'pickup' && species === 'pig') {
    if (!still && t > 0.42 && t < IMPACT) for (const dx of [-13, -9, 9, 13]) g.rect(dx, -44, 1, 22).fill({ color: PAPER, alpha: 0.9 });
    const hit = part(t, IMPACT, IMPACT + 0.4);
    if (still || (t >= IMPACT && hit < 1)) rays(g, 0, -4, 16, 17 + (still ? 0 : hit * 8), 23 + (still ? 0 : hit * 16), RED, still ? 1 : 1 - hit, 0, true);
  } else if (kind === 'handout' && !still) {
    const push = part(t, 0.1, 0.5);
    for (const y of [-9, -6, -3]) g.rect(-20 - push * 6, y, Math.round(4 * (1 - push)) + 1, 1).fill({ color: PAPER, alpha: (1 - push) * 0.9 });
  }
}

const clamp = (v: number): number => Math.max(0, Math.min(1, v));
const part = (t: number, from: number, to: number): number => clamp((t - from) / (to - from));

export function poseAt(species: string, kind: ActKind, t: number): ActPose {
  const length = ACT_SECONDS[kind];
  if (t < 0 || t >= length) return REST;
  if (kind === 'handout') return { ...REST, lean: Math.sin(part(t, 0, length) * Math.PI) * 0.14 };
  if (kind === 'deliver') {
    const grow = Math.min(part(t, 0, 0.35), 1 - part(t, length - 0.4, length));
    return { up: 3 * grow, wide: 1 + 0.12 * grow, tall: 1 + 0.16 * grow, lean: 0 };
  }
  // He's drinking, he's hanging, he's listening to something, and he's already in the air.
  if (kind === 'finish' && ['bear', 'gibbon', 'colt', 'frog'].includes(species)) return REST;
  if (kind === 'finish') return { ...REST, up: Math.abs(Math.sin(t * Math.PI * 1.5)) * 8 * (1 - t / length) };
  if (species === 'gibbon' || species === 'donkey' || species === 'frog') return REST;
  if (species !== 'pig') return { ...REST, up: Math.sin(part(t, 0.1, 0.6) * Math.PI) * 4 };
  if (t < IMPACT) { const wind = part(t, 0, 0.4); return { up: 2 * wind, wide: 1 - 0.06 * wind, tall: 1 + 0.08 * wind, lean: 0 }; }
  const back = part(t, IMPACT, IMPACT + 0.25);
  return { up: 0, wide: 1.14 - 0.14 * back, tall: 0.84 + 0.16 * back, lean: 0 };
}

function rays(g: Graphics, x: number, y: number, count: number, near: number, far: number, color: number, alpha: number, turn = 0, above = false): void {
  for (let i = 0; i < count; i++) {
    const a = turn + (i / count) * Math.PI * 2;
    if (above && Math.sin(a) > 0.2) continue;
    g.moveTo(x + Math.cos(a) * near, y + Math.sin(a) * near).lineTo(x + Math.cos(a) * far, y + Math.sin(a) * far).stroke({ width: 1.5, color, alpha });
  }
}

function confetti(g: Graphics, t: number, count: number, y: number): void {
  if (t < 0 || t > 1.7) return;
  for (let i = 0; i < count; i++) {
    // Spread by the golden ratio, so it looks scattered and is the same each time.
    const r = (i * 0.618034) % 1, s = (i * 0.754878) % 1;
    g.rect(Math.round((r - 0.5) * 70 * t), Math.round(y - (28 + s * 34) * t + 48 * t * t), 2, 2)
      .fill({ color: CONFETTI[i % CONFETTI.length], alpha: clamp((1.7 - t) / 0.4) });
  }
}

/** Draw one moment. `still` leaves out everything that flies. */
export function drawAct(g: Graphics, species: string, kind: ActKind, at: number, still = false): void {
  g.clear();
  const length = ACT_SECONDS[kind];
  if (at < 0 || at >= length) return;
  const t = still ? STILL_AT[kind] : at;
  flourish(g, species, kind, t, still ? 1 : Math.min(part(t, 0, 0.1), 1 - part(t, length - 0.25, length)), still);
}
