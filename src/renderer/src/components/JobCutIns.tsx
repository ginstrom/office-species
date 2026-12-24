import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { workLine } from '@shared/language';
import { DEFAULT_SPECIES, speciesOf } from '@shared/species';
import { actFor, type JobAct } from '@shared/jobShow';
import { jobsAreQuiet, onJobEvents } from '@/store/jobs';
import { useStore, type Agent } from '@/store/store';
import { playCue } from '@/sound/cues';
import { speak } from '@/sound/speak';
import { ActPortrait } from './ActPortrait';
import { JobEndings } from './JobEndings';
import './jobCutIns.css';

interface Shown extends JobAct { name: string; character: Agent['character'] }

const isEnd = (a: JobAct): boolean => a.kind === 'finish' || a.kind === 'deliver';

/** On screen at once. The rest wait their turn. */
const ROWS = 3;
const WAITING = 6;
const CUES = { handout: null, pickup: 'pickup', finish: 'finish', deliver: 'report' } as const;
/** The line is spoken after the cut-in's own sound. */
const LINE_AFTER = { handout: 0, pickup: 0.7, finish: 1.3, deliver: 1.2 } as const;
const SECONDS = { handout: 2.6, pickup: 2.6, finish: 3.4, deliver: 4.6 } as const;

/**
 * The portraits that cut across the floor when someone takes or finishes work.
 * They take no clicks and no focus, so you can go on typing. `covered` puts them
 * over a full-screen terminal or the editor. While the window is `hidden`, the
 * last few finishes wait for you, and starts are skipped.
 */
export function JobCutIns({ hidden, covered }: { hidden: boolean; covered: boolean }) {
  const { t } = useTranslation();
  const [queue, setQueue] = useState<Shown[]>([]);
  const [finale, setFinale] = useState(false);
  const away = useRef(hidden);
  away.current = hidden;

  useEffect(() => onJobEvents((events, find) => {
    if (jobsAreQuiet()) return;
    const { agents } = useStore.getState();
    const boss = agents.find((a) => a.isGod)?.id;
    // Who it was is kept now: a temp has left before its turn comes up.
    const acts = events.flatMap((e): Shown[] => {
      const act = actFor(e, find(e.job), boss);
      const agent = agents.find((a) => a.id === act?.agent);
      return act ? [{ ...act, character: agent?.character ?? DEFAULT_SPECIES, name: agent?.name ?? find(e.job)?.names?.[act.agent] ?? act.agent }] : [];
    });
    if (acts.length) setQueue((q) => {
      if (away.current) return [...q, ...acts].filter(isEnd).slice(-ROWS);
      const next = [...q, ...acts];
      // Too many: a finish says more than a start.
      while (next.length > ROWS + WAITING) {
        const start = next.findIndex((a, i) => i >= ROWS && (a.kind === 'pickup' || a.kind === 'handout'));
        next.splice(start < 0 ? ROWS : start, 1);
      }
      return next;
    });
  }), []);
  useEffect(() => { if (hidden) setQueue((q) => q.filter(isEnd)); }, [hidden]);

  const shown = hidden || finale ? [] : queue.slice(0, ROWS);
  const done = (seq: number): void => setQueue((q) => q.filter((a) => a.seq !== seq));
  const bars = (
    <div className="cth-cutins" data-covered={covered || undefined} role="status" aria-live="polite">
      {shown.map((act) => {
        const species = speciesOf(act.character);
        const line = species && workLine(species, act.kind, act.seq);
        return (
          <CutIn key={act.seq} kind={act.kind} seconds={SECONDS[act.kind]} onDone={() => done(act.seq)}
            onLine={() => { if (species && line) speak(species, line, act.kind === 'handout' ? 'please' : 'work'); }}>
            <span className="cth-cutin-face"><ActPortrait character={act.character} kind={act.kind} /></span>
            <span className="cth-cutin-words">
              <span className="cth-cutin-who">{act.name}</span>
              <span className="cth-cutin-task">{act.title}</span>
              {line && <span className="cth-cutin-line">{line}</span>}
            </span>
            <span className="cth-cutin-stamp">{t(`jobs.stamp.${act.kind}`)}</span>
          </CutIn>
        );
      })}
    </div>
  );
  return <>{covered ? createPortal(bars, document.body) : bars}<JobEndings ready={!hidden && !covered && !queue.length} onPlaying={setFinale} /></>;
}

function CutIn({ kind, seconds, onDone, onLine, children }: { kind: JobAct['kind']; seconds: number; onDone: () => void; onLine: () => void; children: React.ReactNode }) {
  const end = useRef(onDone);
  end.current = onDone;
  const line = useRef(onLine);
  useEffect(() => {
    const timer = setTimeout(() => line.current(), LINE_AFTER[kind] * 1000);
    return () => clearTimeout(timer);
  }, [kind]);
  useEffect(() => { const cue = CUES[kind]; if (cue) playCue(cue); }, [kind]);
  useEffect(() => {
    const timer = setTimeout(() => end.current(), seconds * 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  return <div className="cth-cutin" data-kind={kind} style={{ '--cutin-out': `${seconds - 0.25}s` } as React.CSSProperties}>{children}</div>;
}
