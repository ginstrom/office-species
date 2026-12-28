/**
 * Asking first, said out loud.
 *
 * With auto mode off, upstream leaves its bypass flag out and trusts the engine
 * to ask by default. That isn't enough: Claude Code now starts in its own auto
 * mode, and Codex edits files in a trusted folder without asking. So the engines
 * we test are told to ask. The others keep their own defaults.
 */
import { hasAutoModeStance, type AgentProvider } from './agentProvider';

const ASK_FIRST: Partial<Record<AgentProvider, readonly string[]>> = {
  claude: ['--permission-mode', 'default'],
  codex: ['-a', 'on-request', '-s', 'read-only'] // reads freely, asks before it changes anything
};

/** Add the engine's ask-first flags, unless auto mode is on or the command
 *  already says how much the agent may do. */
export function argsWithAskFirstFlag(args: string[], autoMode: boolean, provider: AgentProvider): string[] {
  const flags = ASK_FIRST[provider];
  if (autoMode || !flags || hasAutoModeStance(args, provider)) return args;
  if (provider === 'claude' && args.includes('--dangerously-skip-permissions')) return args;
  return [...args, ...flags];
}

/** Whether these arguments start an agent that asks first. */
export function asksFirst(args: readonly string[], provider: AgentProvider): boolean {
  const flags = ASK_FIRST[provider];
  return !!flags && flags.every((f) => args.includes(f)) && !args.includes('--dangerously-skip-permissions');
}

/** What the orchestrator is told about approvals. True with auto mode on or off,
 *  so it holds when the setting changes under a running session, or a custom
 *  command brings its own flags. */
export const APPROVALS_BRIEF = 'Settle routine questions yourself. Some tool calls may stop for approval: that prompt is for the human, who answers it in this session or, where remote control is on, from their phone. Wait for the answer, and never work around a prompt or a refusal.';
