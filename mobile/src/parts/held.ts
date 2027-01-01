/** What a job's tag says and what it waits for, in the words of the old web page (src/phone/screens/Held.tsx). */
import type { PhoneJob, PhoneSnapshot } from '../../../src/shared/phone/protocol';
import { jobHeld, nameOf } from '../../../src/shared/phoneClient/model';

export interface Says { key: string; more?: Record<string, string> }
export interface JobState { tag: string; waits?: Says; approval?: string }

export function stateOf(job: PhoneJob, snapshot: PhoneSnapshot): JobState {
  const { agents, jobs } = snapshot;
  if (job.behind) {
    const { job: first, agent } = job.behind;
    return {
      tag: job.stopped && job.state === 'open' ? 'jobs.stopped.badge' : 'jobs.held.badge',
      waits: { key: 'phone.held.behind', more: { title: jobs.find((j) => j.id === first)?.title || first, who: nameOf(agents, agent) } }
    };
  }
  const held = jobHeld(job, snapshot);
  if (!held) return { tag: job.stopped && job.state === 'open' ? 'jobs.stopped.badge' : `jobs.stage.${job.stage}` };
  const line = held.closed ? 'officeClosed' : held.notTaken ? 'notTaken' : held.queued ? (held.kind === 'approval' ? 'queuedApproval' : 'queuedTerminal') : held.kind;
  return {
    tag: held.queued ? 'phone.held.tag.queued' : held.sure ? `phone.held.tag.${held.kind}` : `jobs.stage.${job.stage}`,
    waits: { key: `phone.held.${line}`, more: { agent: nameOf(agents, held.agent) } }, ...(held.approval ? { approval: held.approval } : {})
  };
}
