/**
 * The demo: a made-up office to look at without a computer. An `OfficeSource` like the connection, so the pages can't
 * tell. It holds no connection, storage or key, and nothing can be sent to it. A phase that lets people answer gives it
 * an office that answers: everything that changes here goes through `show`.
 */
import type { PhoneView } from '../../../src/shared/phoneClient/connection';
import type { PhoneSnapshot } from '../../../src/shared/phone/protocol';
import type { OfficeSource } from '../office';

interface Recorded { now: number; start: PhoneSnapshot; then: { after: number; snapshot: PhoneSnapshot }[] }
export interface Demo extends OfficeSource { /** Nothing happens in it any more. */ close(): void }

const ISO = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
const TIMES = new Set(['since', 'at', 'until']);
/** The same office, `by` milliseconds later. */
function later<T>(what: T, by: number, name = ''): T {
  if (typeof what === 'string') return (ISO.test(what) ? new Date(Date.parse(what) + by).toISOString() : what) as T;
  if (typeof what === 'number') return (TIMES.has(name) ? what + by : what) as T;
  if (Array.isArray(what)) return what.map((one) => later(one, by, name)) as T;
  if (what && typeof what === 'object') return Object.fromEntries(Object.entries(what).map(([k, v]) => [k, later(v, by, k)])) as T;
  return what;
}

/** Opens at the beginning each time. `lang` is the app's language now. */
export function openDemo(lang: string): Demo {
  // Read only when somebody opens the demo.
  const { now, start, then } = (lang === 'ja' ? require('./ja.json') : require('./en.json')) as Recorded;
  const by = Date.now() - now;
  const listeners = new Set<() => void>();
  const viewOf = (snapshot: PhoneSnapshot): PhoneView => ({
    ready: true, device: 'demo', name: '', mode: null, storage: 'ok', link: 'connected', update: null, closed: null, lastContact: Date.now(),
    snapshot: later(snapshot, by), can: [], lang: snapshot.office.lang, offset: 0, pairing: null, alerts: null, opened: null
  });
  let view = viewOf(start);
  const show = (snapshot: PhoneSnapshot): void => {
    view = viewOf(snapshot);
    for (const cb of [...listeners]) cb();
  };
  const timers = then.map(({ after, snapshot }) => setTimeout(() => show(snapshot), after * 1000));
  return {
    view: () => view,
    subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    close() { timers.forEach(clearTimeout); }
  };
}
