/**
 * The office's own paperwork, pinned beside what it's about: 稟議書 on a question
 * for you, a cover sheet on a report, a badge for each skill, and what's left of
 * a cent. Decoration only. The plain words are always there without it, and a
 * language with no joke for something shows nothing.
 */
import { useEffect, useState } from 'react';
import { sign } from '@shared/language';
import { SpritePortrait } from './SpritePortrait';
import './signs.css';

export function RingiTag() {
  const words = sign('ringi');
  return words ? <span className="cth-sign-ringi" aria-hidden>{words}</span> : null;
}

/** The hanko that comes down on an answer. `stamped` changes each time there's a new one. */
export function Hanko({ stamped }: { stamped: number }) {
  const words = sign('approved');
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (!stamped) return;
    setShown(stamped);
    const timer = setTimeout(() => setShown(0), 1600);
    return () => clearTimeout(timer);
  }, [stamped]);
  return shown && words ? <div key={shown} className="cth-sign-hanko" aria-hidden><span>{words}</span></div> : null;
}

export function CoverSheet({ children }: { children: React.ReactNode }) {
  const words = sign('report');
  return (
    <div className="cth-sign-report">
      {words && <span className="cth-sign-report-title">{words}</span>}
      {children}
    </div>
  );
}

const BADGES = ['var(--cth-coral)', 'var(--cth-lemon)', 'var(--cth-mint)', 'var(--cth-sky)', 'var(--cth-lilac)'];
const ON_SASH = 37;

/** The kangaroo wears one for every skill that's installed. She was told it's the minimum. */
export function BadgeSash({ count }: { count: number }) {
  const words = sign('badges', { count });
  if (!words || count === 0) return null;
  return (
    <div className="cth-sign-badges" aria-hidden>
      <SpritePortrait character="kangaroo" scale={2} />
      <div>
        <div className="cth-sign-sash">{Array.from({ length: Math.min(count, ON_SASH) }, (_, i) => <i key={i} style={{ background: BADGES[i % BADGES.length] }} />)}</div>
        <span>{words}</span>
      </div>
    </div>
  );
}

/** How far the figure on screen is from the real one, in dollars. */
export const leftOver = (usd: number): number => Math.abs(usd - Number(usd.toFixed(2)));

export function Fraction({ usd }: { usd: number }) {
  const left = leftOver(usd);
  const words = left >= 0.00005 ? sign('fraction', { amount: `$${left.toFixed(4)}` }) : undefined;
  return words ? <span className="cth-sign-fraction" aria-hidden>{words}</span> : null;
}
