/** Feeds core/attention.ts from the app: the roster, the jobs, the cards, the terminals and the window. */
import type { IpcMain } from 'electron';
import { createAttention, type Attention } from '../core/attention';
import { inferAgentProvider } from '../shared/agentProvider';
import type { AttentionNow } from '../shared/attention';
import type { Job } from '../shared/jobs';
import type { Glance } from '../shared/glance';

/** How often a silent terminal is looked for, as the window does. */
const TICK_MS = 4000;
const SCREEN = new Set(['working', 'idle', 'waiting', 'blocked']);

export interface AttentionSources {
  /** A person's message about a job that the bear hasn't taken. */
  untaken?(): { agent: string; job: string; closed?: boolean } | null;
  ipcMain: Pick<IpcMain, 'on' | 'handle'>;
  hive: {
    registry(): { agents: Record<string, { provider?: string; sleeping?: boolean; archived?: boolean }> };
    tasks(): unknown;
  };
  jobs(): readonly Job[];
  lastOutputAt(agentId: string): number | undefined;
  send(channel: 'attention:changed', now: AttentionNow): void;
  tray(line: Glance): void;
}

/** core/attention.ts, with what index.ts tells it in its own words. */
export interface MainAttention extends Attention {
  /** pty:submit finished typing `text`. */
  typed(agentId: string | undefined, source: string, text: string, result: { outcome: string; moved?: boolean }): void;
  /** A terminal was torn down. `running`: the agents that still have one. */
  terminalGone(agentId: string, running: Iterable<string>): void;
  /** Calls back with an agent whose last terminal is gone. */
  onTerminalGone(cb: (agentId: string) => void): void;
  /** The primary window started a navigation. */
  navigated(to: { isMainFrame: boolean; isSameDocument: boolean }): void;
}

/** Outcomes after which the window doesn't mark the agent working (deliverWithAcknowledgement). */
const NOT_SENT = new Set(['held', 'stuck', 'gone']);

export function startAttention(from: AttentionSources): MainAttention {
  const attention = createAttention({
    now: () => Date.now(),
    roster: () => Object.entries(from.hive.registry().agents).map(([id, a]) => ({
      id, provider: inferAgentProvider(undefined, a.provider), sleeping: a.sleeping, archived: a.archived
    })),
    jobs: () => from.jobs(),
    cards: () => {
      const cards = (from.hive.tasks() as { tasks?: unknown } | null)?.tasks;
      return Array.isArray(cards) ? cards : [];
    },
    lastOutputAt: (id) => from.lastOutputAt(id),
    untaken: () => from.untaken?.() ?? null
  });
  attention.onChange((now) => {
    try {
      from.tray(attention.glance());
      from.send('attention:changed', now);
    } catch (e) { console.error('[attention] could not say who needs you:', e); }
  });
  from.ipcMain.handle('attention:now', () => attention.now());
  from.ipcMain.on('attention:screen', (_e, agentId: unknown, status: unknown) => {
    if (typeof agentId === 'string' && typeof status === 'string' && SCREEN.has(status)) {
      attention.screen(agentId, status as 'working' | 'idle' | 'waiting' | 'blocked');
    }
  });
  setInterval(() => {
    try { attention.tick(); } catch (e) { console.error('[attention] tick failed:', e); }
  }, TICK_MS).unref();
  const gone = new Set<(agentId: string) => void>();
  return {
    ...attention,
    onTerminalGone(cb) { gone.add(cb); },
    typed(agentId, source, text, result) {
      if (agentId && source === 'queue' && !NOT_SENT.has(result.outcome) && !result.moved) attention.delivered(agentId, text);
    },
    terminalGone(agentId, running) {
      if ([...running].includes(agentId)) return;
      attention.noteTerminal(agentId, false);
      for (const cb of gone) { try { cb(agentId); } catch (e) { console.error('[attention] a listener failed:', e); } }
    },
    navigated(to) {
      if (to.isMainFrame && !to.isSameDocument) attention.windowReloaded();
    }
  };
}
