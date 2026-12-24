import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { sign } from '@shared/language';
import { FINALE_SECONDS } from '@shared/jobEndings';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import { playCue } from '@/sound/cues';
import { stillMotion } from '@/store/jobs';
import { ActPortrait } from './ActPortrait';
import { PixelButton } from './PixelButton';

export interface Star { id: string; name: string; character: OfficeCharacterName; boss: boolean }

/**
 * The whole job is done. Everyone poses, the banner lands, streamers come in from
 * both sides, and the fanfare is far too long. Only the skip button takes clicks,
 * and it never takes the focus from what you're typing.
 */
export function JobFinale({ team, titles, onEnd }: { team: Star[]; titles: string[]; onEnd: () => void }) {
  const { t } = useTranslation();
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    playCue('victory');
    const timer = setTimeout(() => end.current(), FINALE_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="cth-finale" role="status" aria-live="polite">
      <div className="cth-finale-banner">
        <span className="cth-finale-clear">{sign('clear') ?? t('jobs.stage.delivered')}</span>
        {titles.map((title, i) => <span key={i} className="cth-finale-title">{title}</span>)}
      </div>
      <div className="cth-finale-team">
        {team.map((star) => <span key={star.id} title={star.name}><ActPortrait character={star.character} kind={star.boss ? 'deliver' : 'finish'} /></span>)}
      </div>
      <Streamers />
      <div className="cth-finale-skip" onMouseDown={(e) => e.preventDefault()}>
        <PixelButton variant="secondary" size="sm" onClick={() => end.current()}>{t('jobs.skip')}</PixelButton>
      </div>
    </div>
  );
}

const PIXEL = 3;
const COLORS = ['#e2574c', '#ffd166', '#8cc8ea', '#9ed9b5', '#c9a7e0', '#fff8e6'];
/** Where the picture stops when nothing may move. */
const STILL_AT = 1.7;
const GRAVITY = 46;

interface Bit { x: number; y: number; vx: number; vy: number; from: number; color: string; phase: number; ribbon: boolean }

function throwThem(w: number, h: number): Bit[] {
  const random = (a: number, b: number): number => a + Math.random() * (b - a);
  const bits: Bit[] = [];
  for (let i = 0; i < 18; i++) {
    const left = i % 2 === 0;
    bits.push({ x: left ? -4 : w + 4, y: random(h * 0.35, h * 0.8), vx: (left ? 1 : -1) * random(w * 0.35, w * 0.75), vy: -random(h * 0.45, h * 0.8), from: Math.floor(i / 6) * 0.55 + random(0, 0.25), color: COLORS[i % COLORS.length], phase: random(0, 6), ribbon: true });
  }
  for (let i = 0; i < 150; i++) {
    bits.push({ x: random(0, w), y: -4, vx: random(-6, 6), vy: random(14, 34), from: random(0.3, 3.6), color: COLORS[i % COLORS.length], phase: random(0, 6), ribbon: false });
  }
  return bits;
}

/** Streamers and confetti, in pixels as big as the office's. */
function Streamers() {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const w = el.width = Math.ceil(el.clientWidth / PIXEL);
    const h = el.height = Math.ceil(el.clientHeight / PIXEL);
    const bits = throwThem(w, h);
    const draw = (t: number): void => {
      ctx.clearRect(0, 0, w, h);
      for (const b of bits) {
        const age = t - b.from;
        if (age < 0) continue;
        ctx.fillStyle = b.color;
        if (!b.ribbon) {
          const flat = Math.sin(age * 7 + b.phase) > 0;
          ctx.fillRect(Math.round(b.x + b.vx * age + Math.sin(age * 3 + b.phase) * 3), Math.round(b.y + b.vy * age), flat ? 2 : 1, flat ? 1 : 2);
          continue;
        }
        // The tail is where the head was a moment ago, and it curls.
        for (let i = 0; i < 150; i++) {
          const then = age - i * 0.006;
          if (then < 0) break;
          const slow = (1 - Math.exp(-then * 1.6)) / 1.6;
          const curl = Math.sin(i * 0.17 + b.phase) * Math.min(3, i * 0.06);
          ctx.fillRect(Math.round(b.x + b.vx * slow), Math.round(b.y + b.vy * slow + GRAVITY * then * then * 0.5 + curl), 2, 3);
        }
      }
    };
    if (stillMotion()) { draw(STILL_AT); return; }
    const began = performance.now();
    let frame = requestAnimationFrame(function next() {
      draw((performance.now() - began) / 1000);
      frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return <canvas ref={canvas} className="cth-finale-streamers" />;
}
