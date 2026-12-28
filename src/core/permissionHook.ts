/**
 * The way from an engine's hooks to the approvals (core/approvals.ts): which
 * agent a hook is from, a request that waits on its own connection, and every
 * other hook as news of what ran. hookServer.ts calls the two functions here.
 *
 * What a hook says is never proof of who sent it. An answer goes only down the
 * connection that asked, so a made-up request can only be answered to its maker.
 */
import type { Socket } from 'node:net';
import { versionAtLeast } from '../main/hookTransport';
import { inferAgentProvider } from '../shared/agentProvider';
import type { ApprovalDesk, ApprovalEngine } from './approvals';

/** The parts of a hook's payload this reads. */
export interface PermissionPayload {
  hook_event_name?: unknown; agent_id?: unknown; session_id?: unknown; cwd?: unknown;
  tool_name?: unknown; tool_input?: unknown; source?: unknown; message?: unknown; notification_type?: unknown;
  /** The agent whose terminal the hook ran in, from its environment. `agent_id` is a sub agent's own, if one sent it. */
  hive_agent?: unknown;
}

export interface ApprovalRoute {
  /** A `PermissionRequest` on its own connection. Answers it, now or later. */
  take(payload: PermissionPayload, conn: Socket): void;
  /** Any other hook. `agent`: whose it is, when the payload doesn't say. */
  note(payload: PermissionPayload, agent?: string): void;
}

/** The first versions whose answers were seen to work (docs/architecture/phone-spike-s3.md). */
const TRIED: Record<ApprovalEngine, readonly number[]> = { claude: [2, 1, 358], codex: [0, 180, 0] };
export const hooksApprovals = (engine: string, version: readonly number[] | null | undefined): boolean =>
  !!version && Object.prototype.hasOwnProperty.call(TRIED, engine) && versionAtLeast(version, TRIED[engine as ApprovalEngine]);

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

export function createApprovalRoute({ desk, registry }: {
  desk: Pick<ApprovalDesk, 'request' | 'noteHook'>;
  registry(): { agents: Record<string, { provider?: string; archived?: boolean }> };
}): ApprovalRoute {
  function whose(p: PermissionPayload, own?: string): { agent: string; helper?: string; engine: ApprovalEngine } | undefined {
    const sender = text(p.agent_id);
    const agent = own ?? text(p.hive_agent) ?? sender;
    if (!agent) return undefined;
    const { agents } = registry();
    const known = Object.prototype.hasOwnProperty.call(agents, agent) ? agents[agent] : undefined;
    const engine = known && !known.archived ? inferAgentProvider(undefined, known.provider) : undefined;
    if (engine !== 'claude' && engine !== 'codex') return undefined;
    return { agent, ...(sender && sender !== agent ? { helper: sender } : {}), engine };
  }

  return {
    take(p, conn) {
      // One request for each connection. Whatever else comes down it is not read.
      conn.removeAllListeners('data');
      conn.resume();
      let ended = false;
      const reply = (body: object | null): Promise<boolean> => new Promise((resolve) => {
        if (ended || conn.destroyed || !conn.writable) return resolve(false);
        ended = true;
        conn.once('close', () => resolve(false));
        if (body) conn.end(JSON.stringify(body), (e?: Error | null) => resolve(!e));
        else conn.end(() => resolve(true));
      });
      let held = false;
      try {
        const from = whose(p);
        held = !!from && !conn.destroyed && !!desk.request({
          ...from, session: text(p.session_id), cwd: text(p.cwd) ?? '', tool: text(p.tool_name), input: p.tool_input,
          reply, onClosed: (cb) => { conn.once('close', cb); }
        });
      } catch (e) {
        console.error(`[approvals] a request could not be read: ${(e as Error)?.name}`);
      }
      // The first byte tells the script that somebody has it, and that waiting is worth it.
      if (held) conn.write('\n');
      else void reply(null);
    },
    note(p, own) {
      const event = text(p.hook_event_name);
      const from = event && whose(p, own);
      if (!from) return;
      desk.noteHook(from.agent, event, {
        helper: from.helper, session: text(p.session_id), tool: text(p.tool_name), input: p.tool_input,
        source: text(p.source), message: text(p.message), notificationType: p.notification_type
      });
    }
  };
}
