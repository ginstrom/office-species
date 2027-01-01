/** What the screens read (X6): the connection's view or the demo office's. They can't tell which, and can't send. */
import { createContext, useCallback, useContext, useRef, useSyncExternalStore } from 'react';
import type { PhoneView } from '../../src/shared/phoneClient/connection';
import type { RelayInvitation } from '../../src/shared/phone/relayProtocol';

export interface OfficeSource { view(): PhoneView; subscribe(cb: () => void): () => void }
export interface LiveOffice extends OfficeSource {
  stageInvitation(i: RelayInvitation | null, error?: string | null): void;
  confirmConnect(): void; cancelPairing(): void; front(visible: boolean): void; forget(): Promise<void>;
}

/** The same content, for values that could have come from JSON. A key that is undefined counts as missing. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return Object.keys(x).every((k) => same(x[k], y[k])) && Object.keys(y).every((k) => k in x || y[k] === undefined);
}

/** A page is held no longer than this in all, from the first touch: a finger that nobody says has left may have. */
const LONGEST_HOLD_MS = 10_000;
/** So that a press is over before what was pressed can move. */
const AFTER_TOUCH_MS = 100;

export interface StillOffice extends OfficeSource { hold(): void; letGo(): void }

/** The same office, standing still while a finger is on the page. What was forgotten or removed goes at once. */
export function heldStill(source: OfficeSource): StillOffice {
  let held: PhoneView | null = null;
  let until = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const after = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      held = null;
      for (const cb of [...listeners]) cb();
    }, ms);
  };
  return {
    view() {
      const now = source.view();
      return held && now.snapshot && held.device === now.device ? held : now;
    },
    subscribe(cb) {
      listeners.add(cb);
      const stop = source.subscribe(cb);
      return () => { listeners.delete(cb); stop(); };
    },
    hold() {
      if (!held) { held = source.view(); until = Date.now() + LONGEST_HOLD_MS; }
      after(until - Date.now());
    },
    letGo() { if (held) after(Math.min(AFTER_TOUCH_MS, until - Date.now())); }
  };
}

/** The demo: there is no computer, so nothing is said about one or its connection. */
export const MadeUp = createContext(false);

export const OfficeContext = createContext<OfficeSource | null>(null);

/**
 * What `pick` takes from the office. The component draws again only when that differs in content, so pick little.
 * All of one drawing reads one view: useSyncExternalStore sees to it.
 */
export function useOffice<T>(pick: (view: PhoneView) => T): T {
  const source = useContext(OfficeContext);
  if (!source) throw new Error('useOffice needs an OfficeContext');
  const last = useRef<{ view: PhoneView; pick: unknown; value: T } | null>(null);
  const subscribe = useCallback((cb: () => void) => source.subscribe(cb), [source]);
  const read = (): T => {
    const view = source.view();
    const was = last.current;
    if (was && was.view === view && was.pick === pick) return was.value;
    const next = pick(view);
    const value = was && same(was.value, next) ? was.value : next;
    last.current = { view, pick, value };
    return value;
  };
  return useSyncExternalStore(subscribe, read, read);
}
