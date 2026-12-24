import { useEffect, useRef, useState } from 'react';
import type { ActKind } from '@shared/jobShow';
import { ACT_SECONDS, pictureAt } from '@/scene/office/jobActs';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import { stillMotion } from '@/store/jobs';
import { loadActs } from '@/theme/cast';
import { SpritePortrait } from './SpritePortrait';

const SCALE = 3;
/** Rows of the picture that fit in the bar. */
const ROWS = 34;

/** An animal doing what it does, as big as the bar allows. It just stands there until its pictures have loaded. */
export function ActPortrait({ character, kind }: { character: OfficeCharacterName; kind: ActKind }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [pictures, setPictures] = useState<Map<string, HTMLImageElement> | null>(null);
  useEffect(() => {
    let live = true;
    loadActs(character).then((found) => { if (live) setPictures(found); }, (e) => console.error(`[act] ${character}:`, e));
    return () => { live = false; };
  }, [character]);

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d', { willReadFrequently: true });
    if (!ctx || !pictures) return;
    const began = performance.now();
    const still = stillMotion();
    let shown = '';
    const draw = (): void => {
      const t = Math.min((performance.now() - began) / 1000, ACT_SECONDS[kind] - 0.01);
      const name = pictureAt(character, kind, t, still) ?? '';
      const image = pictures.get(name);
      if (!image || name === shown) return;
      shown = name;
      const { width, height } = ctx.canvas;
      const paint = (top: number): void => {
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(image, 0, top);
      };
      // Something held overhead matters more than feet.
      paint(0);
      const overhead = ctx.getImageData(0, 0, width, image.height - ROWS).data.some((v, i) => i % 4 === 3 && v > 0);
      if (!overhead) paint(ROWS - image.height);
    };
    draw();
    if (still) return;
    const timer = setInterval(draw, 50);
    return () => clearInterval(timer);
  }, [character, kind, pictures]);

  if (!pictures?.size) return <SpritePortrait character={character} scale={SCALE} />;
  return <canvas ref={canvas} width={40} height={ROWS} style={{ width: 40 * SCALE, height: ROWS * SCALE, imageRendering: 'pixelated', display: 'block' }} />;
}
