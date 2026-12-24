import { useEffect, useState } from 'react';
import { DEFAULT_SPECIES } from '@shared/species';
import { addEndings, closeCard, liveCards, lower, noEndings, raise, teamOf } from '@shared/jobEndings';
import type { Job } from '@shared/jobs';
import { playCue } from '@/sound/cues';
import { jobsAreQuiet, onJobEvents, stampsNow, useJobs, useStamps } from '@/store/jobs';
import { showStamps } from '@/store/souvenirs';
import { useStore } from '@/store/store';
import { JobFinale, type Star } from './JobFinale';
import { ResultsCard } from './ResultsCard';
import './jobEndings.css';

const MOST_STARS = 8;

/**
 * What the floor shows when a job ends. `ready` when you can see it and nobody is
 * in the middle of a cut-in: until then a finale waits, and nothing is lost.
 */
export function JobEndings({ ready, onPlaying }: { ready: boolean; onPlaying: (playing: boolean) => void }) {
  const jobs = useJobs();
  const known = useStamps() !== null;
  // Set together with the queue below, or a souvenir would land before its finale.
  const [stamps, setStamps] = useState<number | null>(null);
  const [now, setNow] = useState(noEndings);
  const [turn, setTurn] = useState(0);
  const find = (id: string): Job | undefined => jobs.find((j) => j.id === id);

  useEffect(() => onJobEvents((events, look) => {
    setNow((was) => addEndings(was, events, look, jobsAreQuiet(), Date.now()));
    setStamps(stampsNow());
    setTurn(0);
  }), []);
  useEffect(() => { setStamps(stampsNow()); }, [known]);
  const playing = now.playing.length > 0;
  const held = now.waiting.length + now.playing.length;
  useEffect(() => { showStamps(stamps === null ? null : stamps - held); }, [stamps, held]);
  useEffect(() => { onPlaying(playing); }, [playing, onPlaying]);
  useEffect(() => {
    if (ready && now.waiting.length) setNow((was) => (jobsAreQuiet() ? { ...lower(raise(was), Date.now()) } : raise(was)));
  }, [ready, now.waiting]);

  const cards = liveCards(now.cards, find);
  const card = playing || !cards.length ? undefined : cards[turn % cards.length];
  const failed = ready && card?.kind === 'failed' ? card.job : null;
  useEffect(() => { if (failed) playCue('failure'); }, [failed]);

  if (playing) {
    const done = now.playing.map(find).filter((j): j is Job => !!j);
    const { agents, restorableAgents, archivedAgents } = useStore.getState();
    // A temp has often left by now, and still takes a bow as itself.
    const everyone = [...agents, ...restorableAgents, ...archivedAgents];
    const boss = agents.find((a) => a.isGod);
    const crew = teamOf(done).filter((id) => id !== boss?.id).slice(0, MOST_STARS)
      .map((id) => ({ id, agent: everyone.find((a) => a.id === id) }))
      .map(({ id, agent }): Star => ({ id, name: agent?.name ?? id, character: agent?.character ?? DEFAULT_SPECIES, boss: false }));
    // The bear stands in the middle, whoever did the work.
    if (boss) crew.splice(Math.ceil(crew.length / 2), 0, { id: boss.id, name: boss.name, character: boss.character, boss: true });
    return <JobFinale team={crew} titles={done.map((j) => j.title || j.id)} onEnd={() => setNow((was) => lower(was, Date.now()))} />;
  }
  const job = card && find(card.job);
  return card && job
    ? <ResultsCard key={`${card.job} ${card.kind}`} job={job} kind={card.kind} more={cards.length - 1} onNext={() => setTurn(turn + 1)} onClose={() => { setNow((was) => closeCard(was, card.job)); setTurn(0); }} />
    : null;
}
