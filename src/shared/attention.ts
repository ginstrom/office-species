/** Who needs the person, and what each agent is doing. Main works it out (core/attention.ts). Types only. */
import type { HumanQARef } from './humanAsk';

/** Why a waiting request has to be answered at the desk (phone-13 gives it). */
export type DeskReason = 'needs-more' | 'cannot-show' | 'not-proven' | 'no-hook' | 'engine' | 'at-desk' | 'timed-out' | 'not-held' | 'dropped';

/** `held`: the Bobs stopped the agent. */
export type NeedKind = 'approval' | 'question' | 'terminal' | 'held';

export interface Need { id: string; kind: NeedKind; agent?: string; job?: string; since: number;
  approval?: string; question?: { taskId: string; ref: HumanQARef }; why?: DeskReason }

export interface AttentionNow { agents: Record<string, 'working' | 'idle' | 'waiting' | 'asleep' | 'gone' | 'unknown'>; needs: Need[]; people: number }
