/**
 * No analytics. Office Species sends no usage data to anyone.
 *
 * Upstream's file of this name reports events to PostHog. Our filter leaves it
 * out (tools/upstream/filter.cjs) and this one takes its place: the calls stay
 * where upstream has them, so syncs don't conflict, and each does nothing.
 */

export type SpawnFailReason = 'cli_missing' | 'cwd_missing' | 'already_running' | 'spawn_error';

type RendererSurface = 'terminal' | 'composer';

export function isRendererMessageSurface(_v: unknown): _v is RendererSurface {
  return false;
}

export const analytics = {
  init(_opts: { stateDir: string; appVersion: string; enabled: boolean }): void {},
  setEnabled(_on: boolean): void {},
  track(_event: string, _props?: Record<string, string>): void {},
  trackMessageSent(_surface: string): void {},
  trackFeature(_feature: string): void {},
  async endSession(): Promise<void> {}
};
