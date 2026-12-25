/**
 * Asks the installed Claude Code and Codex what they can do (#8). Reads their
 * version, help and flags. Never starts a session, and never throws: a command
 * that fails is an answer we don't have. Asked afresh each time, so an upgrade or
 * a new login shows. No Electron.
 */
import { checkSignedIn, runStatusCommand, SIGNIN_CHECK_TIMEOUT_MS } from './cliReadiness';
import { FEATURE_ENGINES, notInstalled, readEngineFeatures, type EngineFeatureReport, type FeatureEngine } from '../shared/engineFeatures';

export interface FeatureProbeDeps {
  /** The engine's full path, or null when it isn't installed. */
  find(engine: FeatureEngine): string | null;
  env: Record<string, string | undefined>;
  cwd: string;
  platform: string;
  osVersion?: string;
  timeoutMs?: number;
}

async function probe(engine: FeatureEngine, deps: FeatureProbeDeps): Promise<EngineFeatureReport> {
  const bin = deps.find(engine);
  if (!bin) return notInstalled(engine);
  const { env, cwd, platform, osVersion, timeoutMs = SIGNIN_CHECK_TIMEOUT_MS } = deps;
  const ask = async (...args: string[]): Promise<string | null> => {
    const ran = await runStatusCommand(bin, args, env, cwd, timeoutMs);
    return ran?.code === 0 ? ran.stdout : null;
  };
  const [version, help, flags, signedIn] = await Promise.all([
    ask('--version'), ask('--help'),
    engine === 'codex' ? ask('features', 'list') : null,
    checkSignedIn(engine, bin, env, cwd, timeoutMs)
  ]);
  return readEngineFeatures(engine, { version, help, flags, signedIn, platform, osVersion });
}

export function probeEngineFeatures(deps: FeatureProbeDeps): Promise<EngineFeatureReport[]> {
  return Promise.all(FEATURE_ENGINES.map((engine) => probe(engine, deps).catch(() => notInstalled(engine))));
}
