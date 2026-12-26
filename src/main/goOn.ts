/**
 * Going on with a job the app cut off. Everything is checked before anybody
 * starts: an earlier copy that might still be at work, the folder, and the
 * session. If something isn't as it was, the person decides, and nobody gets a
 * new session or a different folder without being asked. No electron import.
 */
import type { GoOnAnswer, GoOnHow, GoOnProblem, WorkPlace } from '../shared/jobs';

/** `unbegun`: they had started on nothing, so there's no session that has to be there. */
export interface GoOnStart { cwd?: string; fresh: boolean; unbegun?: boolean }

export interface GoOnDeps {
  /** Who had started on it, and where. Null when the job isn't waiting. */
  begun: (job: string) => Array<{ agent: string; place?: WorkPlace }> | null;
  /** The same for one person, over all their work that waits. Empty when they had started on none of it. */
  begunBy: (agent: string) => Array<Partial<WorkPlace>>;
  setPlace: (job: string, agent: string, place: WorkPlace) => void;
  carryOn: (job: string, fresh: ReadonlySet<string>) => boolean;
  running: (agent: string) => boolean;
  /** The process of an earlier copy that couldn't be stopped, or null. */
  leftover: (agent: string) => Promise<number | null>;
  placeOf: (folder: string) => WorkPlace | null;
  /** `noSession`: there's nothing to resume, and nothing was started. */
  start: (agent: string, how: GoOnStart) => Promise<{ ok: true } | { ok: false; noSession: boolean; error: string }>;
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

  /**
   * Wake somebody whose work waits. The same checks, because this starts them
   * too, but their work goes on waiting. `fresh`: the person has said to start
   * a new session.
   */
  async wake(agent: string, fresh = false): Promise<GoOnAnswer> {
    const { d } = this;
    if (d.running(agent)) return { ok: true, problems: [] };
    const no = (problem: GoOnProblem): GoOnAnswer => ({ ok: false, problems: [problem] });
    const pid = await d.leftover(agent);
    if (pid !== null) return no({ agent, kind: 'running', pid });
    const begun = d.begunBy(agent);
    const was = begun.find((p): p is WorkPlace => !!p.path);
    const found = was && this.look(agent, was, fresh);
    if (found && 'kind' in found) return no(found);
    const started = await d.start(agent, begun.length ? { cwd: found?.path, fresh } : { fresh, unbegun: true });
    return started.ok ? { ok: true, problems: [] } : no(this.why(agent, started));
  }

  /** Where the files stand now, or why they can't be worked on. `asIs`: whatever is there will do. */
  private look(agent: string, was: WorkPlace, asIs: boolean): WorkPlace | GoOnProblem {
    const now = this.d.placeOf(was.path);
    if (!now) return { agent, kind: 'gone', path: was.path };
    return asIs || same(was, now) ? now : { agent, kind: 'changed', path: now.path, was: short(was), now: short(now) };
  }

  private why(agent: string, no: { noSession: boolean; error: string }): GoOnProblem {
    return no.noSession ? { agent, kind: 'session' } : { agent, kind: 'failed', why: no.error };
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
      // Choosing the folder, or a new start in it, takes it as it is.
      const now = this.look(agent, was, !!chosen || fresh.has(agent));
      if ('kind' in now) { problems.push(now); continue; }
      who.place = now;
      d.setPlace(job, agent, now);
    }
    if (problems.length) return { ok: false, problems };
    for (const { agent, place } of begun) {
      // carryOn finds out for itself whether the session they're in is a new one.
      if (d.running(agent)) { fresh.delete(agent); continue; }
      const started = await d.start(agent, { cwd: place?.path, fresh: fresh.has(agent) });
      if (!started.ok) problems.push(this.why(agent, started));
    }
    // Anybody who did start sits idle until the whole job can go on.
    if (problems.length) return { ok: false, problems };
    return { ok: d.carryOn(job, fresh), problems: [] };
  }
}
