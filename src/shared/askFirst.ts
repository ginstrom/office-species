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
