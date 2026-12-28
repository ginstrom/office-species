/**
 * When `md-run` may hand a long run to the app and exit, by platform and engine.
 * What was measured is in docs/implementation-plans/cost-and-context/spike-results.md.
 */
import type { AgentProvider } from './agentProvider';

/** Where a detached process outlives the shell call that started it. Any other pair ends it, or wasn't tried. */
const SURVIVES: ReadonlySet<string> = new Set(['darwin/claude', 'darwin/codex']);

export function survivesHandOff(platform: string, provider: AgentProvider | undefined): boolean {
  return SURVIVES.has(`${platform}/${provider ?? 'claude'}`);
}

/** How long `md-run` waits before it hands a run over: less than the engine waits for a shell call. */
export function runWaitMs(provider: AgentProvider | undefined): number {
  if ((provider ?? 'claude') === 'claude') return 90_000;
  return provider === 'codex' ? 8_000 : 60_000;
}

/** `MD_RUN_OFF=1` leaves md-run out of a development build, to compare agents with and without it. */
export function mdRunOff(packaged: boolean, env: Readonly<Record<string, string | undefined>>): boolean {
  return !packaged && env.MD_RUN_OFF === '1';
}
