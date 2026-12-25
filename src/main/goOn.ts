/**
 * Going on with a job the app cut off. Everything is checked before anybody
 * starts: an earlier copy that might still be at work, the folder, and the
 * session. If something isn't as it was, the person decides, and nobody gets a
 * new session or a different folder without being asked. No electron import.
 */
import type { GoOnAnswer, GoOnHow, GoOnProblem, WorkPlace } from '../shared/jobs';

export interface GoOnDeps {
  /** Who had started on it, and where. Null when the job isn't waiting. */
  begun: (job: string) => Array<{ agent: string; place?: WorkPlace }> | null;
  setPlace: (job: string, agent: string, place: WorkPlace) => void;
  carryOn: (job: string, fresh: ReadonlySet<string>) => boolean;
  running: (agent: string) => boolean;
  /** The process of an earlier copy that couldn't be stopped, or null. */
  leftover: (agent: string) => Promise<number | null>;
  placeOf: (folder: string) => WorkPlace | null;
  /** `noSession`: there's nothing to resume, and nothing was started. */
  start: (agent: string, how: { cwd?: string; fresh: boolean }) => Promise<{ ok: true } | { ok: false; noSession: boolean; error: string }>;
}

const short = (p: WorkPlace): string => [p.branch, p.commit?.slice(0, 7)].filter(Boolean).join(' ') || p.path;
const same = (a: WorkPlace, b: WorkPlace): boolean => a.path === b.path && a.repo === b.repo && a.branch === b.branch && a.commit === b.commit;

export class GoOn {
  private going = new Map<string, Promise<GoOnAnswer>>();

  constructor(private d: GoOnDeps) {}

  /** A second click while the first is at work gets the first one's answer. */
  go(job: string, how: GoOnHow = {}): Promise<GoOnAnswer> {
    const now = this.going.get(job);
    if (now) return now;
    const run = this.run(job, how).finally(() => { this.going.delete(job); });
    this.going.set(job, run);
    return run;
  }

  private async run(job: string, how: GoOnHow): Promise<GoOnAnswer> {
    const { d } = this;
    const begun = d.begun(job);
    if (!begun) return { ok: false, problems: [] };
    const fresh = new Set(how.fresh ?? []);
    const problems: GoOnProblem[] = [];
    for (const who of begun) {
      const { agent } = who;
      const chosen = how.folders?.[agent];
      if (!d.running(agent)) {
        const pid = await d.leftover(agent);
        if (pid !== null) { problems.push({ agent, kind: 'running', pid }); continue; }
      }
      const was = chosen ? { path: chosen } : who.place;
      if (!was) continue;
      const now = d.placeOf(was.path);
      if (!now) { problems.push({ agent, kind: 'gone', path: was.path }); continue; }
      // Choosing the folder, or a new start in it, takes it as it is.
      if (!chosen && !fresh.has(agent) && !same(was, now)) { problems.push({ agent, kind: 'changed', path: now.path, was: short(was), now: short(now) }); continue; }
      who.place = now;
      d.setPlace(job, agent, now);
    }
    if (problems.length) return { ok: false, problems };
    for (const { agent, place } of begun) {
      if (d.running(agent)) { fresh.delete(agent); continue; }
      const started = await d.start(agent, { cwd: place?.path, fresh: fresh.has(agent) });
      if (!started.ok) problems.push(started.noSession ? { agent, kind: 'session' } : { agent, kind: 'failed', why: started.error });
    }
    // Anybody who did start sits idle until the whole job can go on.
    if (problems.length) return { ok: false, problems };
    return { ok: d.carryOn(job, fresh), problems: [] };
  }
}
