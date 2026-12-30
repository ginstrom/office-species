/** Feeds core/approvals.ts from the app: the hooks, the phones, the computer's idle time and the window's one button. */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { createApprovalDesk, type ApprovalDesk, type ApprovalHost, type Held } from '../core/approvals';
import { createAway, isWayland, type DeskReading } from '../core/away';
import type { HookServer } from '../core/hookServer';
import { createApprovalRoute } from '../core/permissionHook';
import type { Phone } from './phone';

const TICK_MS = 1000;

export interface ApprovalSources {
  ipcMain: Pick<IpcMain, 'handle'>;
  /** Is this call from one of the app's own windows? */
  allowed(event: IpcMainInvokeEvent): boolean;
  hookServer: Pick<HookServer, 'setApprovals'>;
  registry(): { agents: Record<string, { provider?: string; archived?: boolean }> };
  attention: ApprovalHost['attention'] & { onTerminalGone(cb: (agentId: string) => void): void };
  /** Undefined until phone access has been made. */
  phone(): Phone['approvals'] | undefined;
  /** The lock and the idle time. A throw: this computer can't say. */
  idle(): DeskReading;
  send(...message: ['approval:changed', Held[]] | ['approval:returned', Held] | ['approval:dropped', Held[]]): void;
  platform?: string;
  env?: Record<string, string | undefined>;
  /** Calls back once a second until it's stopped. */
  every?(cb: () => void): () => void;
}

/** core/approvals.ts, with what index.ts tells it in its own words. */
export interface MainApprovals extends ApprovalDesk {
  /** The screen was locked: a phone can have what waits at once. */
  locked(): void;
  /** The screen was unlocked. */
  unlocked(): void;
  /** Can this computer tell when nobody is there? */
  tellsAway(): boolean;
  /** Phone access, or what a phone may do, has changed. */
  look(): void;
}

function everySecond(cb: () => void): () => void {
  const timer = setInterval(cb, TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export function startApprovals(from: ApprovalSources): MainApprovals {
  const away = createAway({ read: from.idle, blind: isWayland(from.platform ?? process.platform, from.env ?? process.env) });
  const every = from.every ?? everySecond;
  const desk = createApprovalDesk({
    now: Date.now,
    away: (now) => away.away(now),
    tells: () => away.tells(),
    on: () => from.phone()?.on() === true,
    paired: () => from.phone()?.paired() === true,
    reach: () => from.phone()?.reach() === true,
    available: (engine) => from.phone()?.available(engine) === true,
    attention: from.attention
  });
  const look = (): void => {
    try { desk.tick(Date.now()); } catch (e) { console.error(`[approvals] a look failed: ${(e as Error)?.name}`); }
    watch();
  };
  let stop: (() => void) | undefined;
  /** Looks once a second while there is something to look at. */
  const watch = (): void => {
    if (desk.watching()) stop ??= every(look);
    else {
      stop?.();
      stop = undefined;
    }
  };
  desk.onChange(() => {
    watch();
    from.send('approval:changed', desk.list());
  });
  desk.onReturned((held) => from.send('approval:returned', held));
  desk.onDropped(() => from.send('approval:dropped', desk.dropped()));
  from.attention.onTerminalGone((agentId) => desk.noteTerminal(agentId, false));
  from.hookServer.setApprovals(createApprovalRoute({ desk, registry: from.registry }));

  const check = (event: IpcMainInvokeEvent): void => { if (!from.allowed(event)) throw new Error('not allowed'); };
  from.ipcMain.handle('approval:list', (event) => { check(event); return desk.list(); });
  from.ipcMain.handle('approval:dropped', (event) => { check(event); return desk.dropped(); });
  from.ipcMain.handle('approval:forget', (event, id: unknown) => { check(event); if (typeof id === 'string') desk.forget(id); });
  from.ipcMain.handle('approval:release', (event, id: unknown) => { check(event); if (typeof id === 'string') desk.release(id, 'terminal'); });

  return {
    ...desk,
    look,
    locked: look,
    unlocked() {
      away.unlocked(Date.now());
      look();
    },
    tellsAway() {
      // Looked at now: while nothing is held, nobody else asks.
      away.away(Date.now());
      return away.tells();
    }
  };
}
