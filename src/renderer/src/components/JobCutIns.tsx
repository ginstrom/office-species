import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { workLine } from '@shared/language';
import { DEFAULT_SPECIES, speciesOf } from '@shared/species';
import { actFor, type JobAct } from '@shared/jobShow';
import { jobsAreQuiet, onJobEvents } from '@/store/jobs';
import { useStore, type Agent } from '@/store/store';
import { SpritePortrait } from './SpritePortrait';
import './jobCutIns.css';

interface Shown extends JobAct { name: string; character: Agent['character'] }

/** On screen at once. The rest wait their turn. */
const ROWS = 3;
const WAITING = 6;
const SECONDS = { handout: 2.6, pickup: 2.6, finish: 3.4, deliver: 4.6 } as const;

/**
 * The portraits that cut across the floor when someone takes or finishes work.
 * They take no clicks and no focus, so you can go on typing. While the floor
 * can't be seen they're skipped, not saved up.
 */
export function JobCutIns({ paused }: { paused: boolean }) {
  const { t } = useTranslation();
  const [queue, setQueue] = useState<Shown[]>([]);
  const off = useRef(paused);
  off.current = paused;

  useEffect(() => onJobEvents((events, find) => {
    if (off.current || jobsAreQuiet()) return;
    const { agents } = useStore.getState();
    const boss = agents.find((a) => a.isGod)?.id;
    // Who it was is kept now: a temp has left before its turn comes up.
    const acts = events.flatMap((e): Shown[] => {
      const act = actFor(e, find(e.job), boss);
      const agent = agents.find((a) => a.id === act?.agent);
      return act ? [{ ...act, character: agent?.character ?? DEFAULT_SPECIES, name: agent?.name ?? find(e.job)?.names?.[act.agent] ?? act.agent }] : [];
    });
    if (acts.length) setQueue((q) => {
      const next = [...q, ...acts];
      // Too many: a finish says more than a start.
      while (next.length > ROWS + WAITING) {
        const start = next.findIndex((a, i) => i >= ROWS && (a.kind === 'pickup' || a.kind === 'handout'));
        next.splice(start < 0 ? ROWS : start, 1);
      }
      return next;
    });
  }), []);
  useEffect(() => { if (paused) setQueue([]); }, [paused]);

  const shown = queue.slice(0, ROWS);
  const done = (seq: number): void => setQueue((q) => q.filter((a) => a.seq !== seq));
  return (
    <div className="cth-cutins" role="status" aria-live="polite">
      {shown.map((act) => {
        const species = speciesOf(act.character);
        return (
          <CutIn key={act.seq} kind={act.kind} seconds={SECONDS[act.kind]} onDone={() => done(act.seq)}>
            <span className="cth-cutin-face"><SpritePortrait character={act.character} scale={3} /></span>
            <span className="cth-cutin-words">
              <span className="cth-cutin-who">{act.name}</span>
              <span className="cth-cutin-task">{act.title}</span>
              {species && <span className="cth-cutin-line">{workLine(species, act.kind, act.seq)}</span>}
            </span>
            <span className="cth-cutin-stamp">{t(`jobs.stamp.${act.kind}`)}</span>
          </CutIn>
        );
      })}
    </div>
  );
}

function CutIn({ kind, seconds, onDone, children }: { kind: string; seconds: number; onDone: () => void; children: React.ReactNode }) {
  const end = useRef(onDone);
  end.current = onDone;
  useEffect(() => {
    const timer = setTimeout(() => end.current(), seconds * 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  return <div className="cth-cutin" data-kind={kind} style={{ '--cutin-out': `${seconds - 0.25}s` } as React.CSSProperties}>{children}</div>;
}
