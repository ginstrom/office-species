/**
 * What an animal does when it takes work and when it finishes: the pig stamps
 * his hanko and later holds up the certificate, the bear slides a memo over his
 * mug and, at the very end, presents the folder.
 *
 * Those two have pictures for it (art/bear_act, art/pig_act), and only what
 * flies is drawn here. The others get simple shapes round their usual sprite. (0, 0) is between the
 * feet, up is minus, and the animal is 22 by 26 pixels.
 */
import type { Graphics } from 'pixi.js';
import type { ActKind } from '@shared/jobShow';

/** How far the sprite is moved and squashed. */
export interface ActPose { up: number; wide: number; tall: number; lean: number }
const REST: ActPose = { up: 0, wide: 1, tall: 1, lean: 0 };

export const ACT_SECONDS: Record<ActKind, number> = { handout: 1.7, pickup: 1.8, finish: 2, deliver: 2.8 };
/** The moment that says it best, for when nothing may move. */
const STILL_AT: Record<ActKind, number> = { handout: 0.7, pickup: 0.75, finish: 1, deliver: 1.4 };

const INK = 0x2b2130, PAPER = 0xfff8e6, RED = 0xd63a3a, WOOD = 0x8a5a3c, GOLD = 0xffd166, MUG = 0xf4f1ea;
const CONFETTI = [0xffd93d, 0xff6b6b, 0x6bcb77, 0x4d96ff, 0xf6a6ff];
const IMPACT = 0.55;

const PICTURES: Record<string, Record<ActKind, readonly (readonly [until: number, frame: string])[]>> = {
  bear: { handout: [[9, 'handout']], pickup: [[9, 'pickup']], finish: [[9, 'finish']], deliver: [[9, 'deliver']] },
  pig: { handout: [[9, 'stand']], pickup: [[IMPACT, 'windup'], [1.05, 'slam'], [9, 'stamped']], finish: [[9, 'finish']], deliver: [[9, 'finish']] }
};

/** Which picture of the act to show, for a species that has them. */
export function pictureAt(species: string, kind: ActKind, at: number, still = false): string | null {
  if (at < 0 || at >= ACT_SECONDS[kind]) return null;
  const t = still ? STILL_AT[kind] : at;
  return PICTURES[species]?.[kind].find(([until]) => t < until)?.[1] ?? null;
}

/** What flies about round a picture. */
function flourish(g: Graphics, species: string, kind: ActKind, t: number, fade: number, still: boolean): void {
  if (kind === 'deliver') {
    rays(g, 0, -20, 16, 27, 36 + (still ? 0 : Math.sin(t * 6) * 3), GOLD, fade * 0.9, still ? 0 : t * 0.5, true);
    if (!still) { confetti(g, t - 0.35, 34, -30); confetti(g, t - 1, 20, -30); }
  } else if (kind === 'finish' && species === 'pig') {
    if (!still) confetti(g, t - 0.15, 24, -44);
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
  if (kind === 'finish' && species === 'bear') return REST; // he's drinking
  if (kind === 'finish') return { ...REST, up: Math.abs(Math.sin(t * Math.PI * 1.5)) * 8 * (1 - t / length) };
  if (species !== 'pig') return { ...REST, up: Math.sin(part(t, 0.1, 0.6) * Math.PI) * 4 };
  if (t < IMPACT) { const wind = part(t, 0, 0.4); return { up: 2 * wind, wide: 1 - 0.06 * wind, tall: 1 + 0.08 * wind, lean: 0 }; }
  const back = part(t, IMPACT, IMPACT + 0.25);
  return { up: 0, wide: 1.14 - 0.14 * back, tall: 0.84 + 0.16 * back, lean: 0 };
}

function box(g: Graphics, x: number, y: number, w: number, h: number, fill: number, alpha = 1): void {
  g.rect(Math.round(x) - 1, Math.round(y) - 1, w + 2, h + 2).fill({ color: INK, alpha });
  g.rect(Math.round(x), Math.round(y), w, h).fill({ color: fill, alpha });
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

/** A sheet held over the head. */
function sheet(g: Graphics, up: number, w: number, h: number, fill: number, alpha: number): void {
  const top = -30 - h - up;
  box(g, -w / 2, top, w, h, fill, alpha);
  for (let i = 0; i < 2; i++) g.rect(-w / 2 + 2, top + 3 + i * 3, w - 9, 1).fill({ color: INK, alpha: alpha * 0.6 });
  g.circle(w / 2 - 4, top + h - 4, 2.5).fill({ color: RED, alpha });
}

/** Draw one moment. `still` leaves out everything that flies, and `pictured` everything that's in the picture. */
export function drawAct(g: Graphics, species: string, kind: ActKind, at: number, still = false, pictured = false): void {
  g.clear();
  const length = ACT_SECONDS[kind];
  if (at < 0 || at >= length) return;
  const t = still ? STILL_AT[kind] : at;
  const fade = still ? 1 : Math.min(part(t, 0, 0.1), 1 - part(t, length - 0.25, length));
  if (pictured) { flourish(g, species, kind, t, fade, still); return; }
  const up = still ? 0 : poseAt(species, kind, t).up;

  if (kind === 'handout') {
    // The mug stays level. The memo goes.
    box(g, -15, -13, 6, 6, MUG, fade);
    g.rect(-17, -11, 2, 3).fill({ color: INK, alpha: fade });
    g.rect(-14, -12, 4, 1).fill({ color: WOOD, alpha: fade });
    const slide = still ? 0.3 : part(t, 0.45, 1.3);
    box(g, 9 + slide * 26, -14 + slide * 4, 9, 11, PAPER, fade * (1 - slide * 0.7));
    g.rect(Math.round(11 + slide * 26), Math.round(-11 + slide * 4), 5, 1).fill({ color: INK, alpha: fade * (1 - slide * 0.7) });
  } else if (kind === 'deliver') {
    rays(g, 0, -40 - up, 14, 20, 30 + (still ? 0 : Math.sin(t * 6) * 3), GOLD, fade * 0.9, still ? 0 : t * 0.5, true);
    sheet(g, up + 4, 26, 16, GOLD, fade);
    if (!still) { confetti(g, t - 0.35, 34, -44); confetti(g, t - 1, 20, -44); }
  } else if (kind === 'finish') {
    sheet(g, up, 18, 12, PAPER, fade);
    if (!still) confetti(g, t - 0.15, 18, -34);
  } else if (species === 'pig') {
    // Beside him, clear of his face and his name.
    const x = 21;
    box(g, x - 7, -10, 14, 8, PAPER, fade);
    const down = t >= IMPACT;
    if (down) g.circle(x, -6, 2.5).fill({ color: RED, alpha: fade });
    const y = still ? -26 : down ? -16 - part(t, 0.85, 1.05) * 14 : t < 0.42 ? -23 - part(t, 0, 0.35) * 20 : -43 + part(t, 0.42, IMPACT) * 27;
    box(g, x - 3, y - 5, 6, 8, WOOD, fade);
    g.rect(x - 3, Math.round(y) + 3, 6, 3).fill({ color: RED, alpha: fade });
    if (!still && t > 0.42 && !down) for (const dx of [-9, -6, 6, 9]) g.rect(x + dx, y - 16, 1, 12).fill({ color: PAPER, alpha: 0.9 });
    const hit = part(t, IMPACT, IMPACT + 0.35);
    if (still || (down && hit < 1)) rays(g, x, -6, 12, 10 + (still ? 0 : hit * 8), 15 + (still ? 0 : hit * 14), RED, still ? 1 : 1 - hit);
  } else {
    sheet(g, up, 9, 10, PAPER, fade);
  }
}
