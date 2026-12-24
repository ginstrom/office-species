/**
 * The jobs, for every screen that shows them. Main sends each change once. On
 * load we ask for how things stand and take its number as already seen, so a
 * reload shows the progress and acts nothing out again.
 */
import { useSyncExternalStore } from 'react';
import type { Job, JobChange, JobEvent } from '@shared/jobs';

type Listener = (events: JobEvent[], find: (id: string) => Job | undefined) => void;

let jobs: Job[] = [];
let seq = 0;
let loaded = false;
let early: JobChange[] = [];
let quiet = false;
const views = new Set<() => void>();
const listeners = new Set<Listener>();

const find = (id: string): Job | undefined => jobs.find((j) => j.id === id);
const redraw = (): void => views.forEach((f) => f());

function take(change: JobChange): void {
  const events = change.events.filter((e) => e.seq > seq);
  if (!events.length) return;
  seq = change.seq;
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
      loaded = true;
      early.forEach(take);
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
