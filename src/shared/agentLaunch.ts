/**
 * What decides the model an agent runs on, read from its card or its command
 * line. Shared by the copy of what a person set (main/agentLaunches.ts) and
 * the monitor tab, where a person edits the line.
 */
import { inferAgentProvider, type AgentProvider } from './agentProvider';
import { tokenizeCommand } from './commandLine';
import { modelInCommand } from './liveModel';
import { readModelLine } from './levels';

export interface AgentLaunch { command?: string; provider?: string; model?: string }

/** `claude` or `codex` when that is the program a line runs, whatever engine
 *  its card or request names. */
export function ownBinary(command: string | undefined): 'claude' | 'codex' | null {
  const first = tokenizeCommand(command ?? '')[0] ?? '';
  const name = (first.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
  return name === 'claude' || name === 'codex' ? name : null;
}

const engineOf = (l: AgentLaunch): AgentProvider => ownBinary(l.command) ?? inferAgentProvider(l.command, l.provider);

/** The program, engine, model and effort as one key, or null when the line can hide them. */
export function launchKey(l: AgentLaunch): string | null {
  const [bin, ...flags] = tokenizeCommand(l.command ?? '');
  const engine = engineOf(l);
  if (engine !== 'claude' && engine !== 'codex') return JSON.stringify([engine, bin, flags, l.model]);
  const line = readModelLine(flags, engine, bin);
  return line.opaque ? null : JSON.stringify([engine, bin, line.model ?? l.model, line.effort]);
}

/** What a person confirms by restarting on a line they typed over `before`, or
 *  null when the program, engine, model and effort are as they were. The model
 *  is the typed line's own: agents can write the rest of the card. */
export function typedLaunch(before: string, typed: string, provider: string): AgentLaunch | null {
  const command = typed.trim();
  const key = launchKey({ command, provider });
  if (!command || key === null || key === launchKey({ command: before, provider })) return null;
  return { command, provider, model: modelInCommand(command, engineOf({ command, provider })) };
}
