/**
 * What's left on the floor when a job ends, or can't go on: one card each, and a
 * celebration only for what was delivered. Two jobs that end together share one
 * finale, and anything delivered while it plays, or just after, goes straight to
 * its card. So the fanfare never plays twice at once.
 */
import type { Job, JobEvent, JobState } from './jobs';
import { stageOf } from './jobShow';

export type EndingKind = 'delivered' | 'failed' | 'dismissed' | 'blocked' | 'question';
export interface Ending { job: string; kind: EndingKind }

type Find = (id: string) => Job | undefined;

const ENDS = new Set<JobState>(['delivered', 'failed', 'dismissed']);
const STOPS = new Set<JobEvent['kind']>(['blocked', 'question', 'returned']);
export const FINALE_SECONDS = 5.4;
const AFTERGLOW_MS = 15_000;
const CARDS = 12;

/** The card this event calls for, if any. */
export function endingFor(event: JobEvent, job: Job | undefined): Ending | null {
  if (!job) return null;
  if (event.kind === job.state && ENDS.has(job.state)) return { job: job.id, kind: job.state as EndingKind };
  const stage = stageOf(job);
  return STOPS.has(event.kind) && (stage === 'blocked' || stage === 'question') ? { job: job.id, kind: stage } : null;
}

export interface Endings {
  /** Newest first. */
  cards: Ending[];
  /** Delivered, and waiting for the finale. Their cards come after it. */
  waiting: string[];
  /** The jobs the finale on screen is for. */
  playing: string[];
  /** When the last finale ended. */
  ended: number;
}

export const noEndings: Endings = { cards: [], waiting: [], playing: [], ended: -Infinity };

const put = (cards: Ending[], ending: Ending): Ending[] => [ending, ...cards.filter((c) => c.job !== ending.job)].slice(0, CARDS);

/** Some events. `quiet` when nothing is to be acted out: the cards still come. */
export function addEndings(now: Endings, events: readonly JobEvent[], find: Find, quiet: boolean, at: number): Endings {
  let { cards, waiting } = now;
  for (const event of events) {
    const ending = endingFor(event, find(event.job));
    if (!ending) continue;
    if (ending.kind === 'delivered' && !quiet && !now.playing.length && at - now.ended > AFTERGLOW_MS) {
      if (!waiting.includes(ending.job)) waiting = [...waiting, ending.job];
      cards = cards.filter((c) => c.job !== ending.job);
    } else cards = put(cards, ending);
  }
  return cards === now.cards && waiting === now.waiting ? now : { ...now, cards, waiting };
}

/** The curtain goes up, for everything that's waiting. */
export const raise = (now: Endings): Endings =>
  (now.playing.length || !now.waiting.length ? now : { ...now, waiting: [], playing: now.waiting });

/** It's over, or was skipped. The cards are what stays. */
export function lower(now: Endings, at: number): Endings {
  if (!now.playing.length) return now;
  return { ...now, playing: [], ended: at, cards: now.playing.reduce((cards, job) => put(cards, { job, kind: 'delivered' }), now.cards) };
}

export const closeCard = (now: Endings, job: string): Endings => ({ ...now, cards: now.cards.filter((c) => c.job !== job) });

/** The cards that are still true: one about a stop goes when the job moves again. */
export function liveCards(cards: readonly Ending[], find: Find): Ending[] {
  return cards.flatMap((card) => {
    const job = find(card.job);
    if (!job) return [];
    if (card.kind !== 'blocked' && card.kind !== 'question') return [card];
    const stage = stageOf(job);
    return stage === 'blocked' || stage === 'question' ? [{ job: card.job, kind: stage }] : [];
  });
}

/** Everyone who finished some of it, once each, in the order they did. */
export const teamOf = (jobs: readonly Job[]): string[] =>
  [...new Set(jobs.flatMap((j) => j.events.filter((e) => e.kind === 'finished' || (e.kind === 'delivered' && j.by)).map((e) => e.agent)).filter((a): a is string => !!a))];
