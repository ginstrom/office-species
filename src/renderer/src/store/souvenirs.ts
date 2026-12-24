/**
 * The stamps you've been shown. A job waiting for its finale isn't counted yet,
 * so nothing turns up on the shelf before the results card says so.
 */
import { useSyncExternalStore } from 'react';
import { arrivals, type Souvenir, type SouvenirId } from '@shared/souvenirs';

export interface SouvenirView {
  /** Null until the job history has loaded. */
  stamps: number | null;
  hidden: boolean;
  /** Whose explanation is open: a souvenir's, or the empty shelf's. */
  open: SouvenirId | 'shelf' | null;
}

let view: SouvenirView = { stamps: null, hidden: false, open: null };
const views = new Set<() => void>();
const arrived = new Set<(what: Souvenir) => void>();
const set = (more: Partial<SouvenirView>): void => { view = { ...view, ...more }; views.forEach((f) => f()); };

export function showStamps(stamps: number | null): void {
  const before = view.stamps;
  if (stamps === before) return;
  set({ stamps });
  // On the first look they were already there.
  if (before !== null && stamps !== null && !view.hidden) for (const what of arrivals(before, stamps)) arrived.forEach((f) => f(what));
}
export const hideSouvenirs = (hidden: boolean): void => { if (hidden !== view.hidden) set({ hidden, open: null }); };
export const openSouvenir = (open: SouvenirView['open']): void => set({ open });

export const souvenirView = (): SouvenirView => view;
export function onSouvenirs(f: () => void): () => void { views.add(f); return () => { views.delete(f); }; }
export function onArrival(f: (what: Souvenir) => void): () => void { arrived.add(f); return () => { arrived.delete(f); }; }
export const useSouvenirs = (): SouvenirView => useSyncExternalStore(onSouvenirs, souvenirView, souvenirView);
