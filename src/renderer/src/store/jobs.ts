/**
 * The jobs, for every screen that shows them. Main sends each change once. On
 * load we ask for how things stand and take its number as already seen, so a
 * reload shows the progress and acts nothing out again.
 */
import { useSyncExternalStore } from 'react';
import type { Job, JobBehind, JobChange, JobEvent } from '@shared/jobs';

type Listener = (events: JobEvent[], find: (id: string) => Job | undefined) => void;

let jobs: Job[] = [];
let seq = 0;
let loaded = false;
let early: JobChange[] = [];
let quiet = false;
let stamps = 0;
let behind: Record<string, JobBehind> = {};
const views = new Set<() => void>();
const listeners = new Set<Listener>();

const find = (id: string): Job | undefined => jobs.find((j) => j.id === id);
const redraw = (): void => views.forEach((f) => f());

function take(change: JobChange): void {
  const events = change.events.filter((e) => e.seq > seq);
  // Who waits can change with no event. It is a new object each time, so only a change of it redraws.
  const waits = change.behind ?? {};
  const moved = JSON.stringify(waits) !== JSON.stringify(behind);
  if (moved) behind = waits;
  if (!events.length) { if (moved) redraw(); return; }
  seq = change.seq;
  stamps = change.stamps;
  const changed = new Map(change.jobs.map((j) => [j.id, j]));
  jobs = [...jobs.map((j) => changed.get(j.id) ?? j), ...change.jobs.filter((j) => !find(j.id))];
  redraw();
  listeners.forEach((f) => f(events, find));
}

let started = false;
function start(): void {
  if (started || !window.cth?.jobsSince) return;
  started = true;
  window.cth.onJobsChanged((change) => { if (loaded) take(change); else early.push(change); });
  const load = (): void => {
    void window.cth.jobsSince().then((now) => {
      jobs = now.jobs;
      seq = now.seq;
      stamps = now.stamps;
      loaded = true;
      early.forEach(take);
      // After those: main sent them before it answered, so this is the newer.
      behind = now.behind ?? {};
      early = [];
      redraw();
    }).catch(() => { setTimeout(load, 2000); });
  };
  load();
}

function subscribe(f: () => void): () => void {
  start();
  views.add(f);
  return () => { views.delete(f); };
}
const read = (): Job[] => jobs;
export const useJobs = (): Job[] => useSyncExternalStore(subscribe, read, read);

const readBehind = (): Record<string, JobBehind> => behind;
/** The jobs that wait behind one that was cut off. */
export const useBehind = (): Record<string, JobBehind> => useSyncExternalStore(subscribe, readBehind, readBehind);

/** Jobs ever delivered in this office, or null until we know. */
export const stampsNow = (): number | null => (loaded ? stamps : null);
export const useStamps = (): number | null => useSyncExternalStore(subscribe, stampsNow, () => null);

/** Events as they happen, never old ones. */
export function onJobEvents(f: Listener): () => void {
  start();
  listeners.add(f);
  return () => { listeners.delete(f); };
}

/** The setting that keeps the office from acting work out. */
export const setQuietJobs = (on: boolean): void => { quiet = on; };
export const jobsAreQuiet = (): boolean => quiet;
export const stillMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
