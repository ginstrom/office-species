/**
 * Asks an installed CLI which model it would pick (shared/recommendedModel.ts).
 *
 * Setup asks as it opens and doesn't wait: until an answer is in, and whenever
 * there isn't one, the choice is "CLI default". Neither question takes a model
 * turn or opens a sign-in page. Signed out, `agy models` fails. Codex would still
 * list its models, so its sign-in is checked first.
 */
import type { AgentProvider } from '../shared/agentProvider';
import { agyModel, codexDefaultModel, type RecommendedModel } from '../shared/recommendedModel';
import { checkSignedIn } from './cliReadiness';
import { runEngine, runPrint } from './usageLimits';

export const ASK_MODEL_TIMEOUT_MS = 10_000;
const MAX_OUTPUT = 1024 * 1024;

/** Run a CLI that answers one JSON line per message: send these, and give what
 *  `pick` returns for the first line it knows. Null when there is no answer. */
export function askOverStdio(
  bin: string, args: string[], env: Record<string, string>, cwd: string,
  messages: readonly object[], pick: (line: Record<string, unknown>) => unknown, timeoutMs: number
): Promise<unknown> {
  return new Promise((resolve) => {
    const { child, stop } = runEngine(bin, args, env, cwd, true);
    let settled = false;
    const done = (answer: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // A wrapper's own child isn't killed with it, but it does see its input end.
      child?.stdin?.destroy();
      stop();
      resolve(answer);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    if (!child) { done(null); return; }
    let text = '';
    let seen = 0;
    child.on('error', () => done(null));
    child.on('close', () => done(null));
    child.stdin?.on('error', () => done(null));
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      seen += chunk.length;
      if (seen > MAX_OUTPUT) { done(null); return; }
      text += chunk;
      const lines = text.split('\n');
      text = lines.pop() ?? '';
      for (const line of lines) {
        try {
          const answer = pick(JSON.parse(line) as Record<string, unknown>);
          if (answer !== undefined) done(answer);
        } catch { /* not a message */ }
      }
    });
    for (const message of messages) child.stdin?.write(`${JSON.stringify(message)}\n`);
  });
}

/** `model/list` from `codex app-server`, or null. */
export function codexModels(bin: string, env: Record<string, string>, cwd: string, timeoutMs: number): Promise<unknown> {
  return askOverStdio(bin, ['app-server'], env, cwd, [
    { id: 1, method: 'initialize', params: { clientInfo: { name: 'office-species', version: '1' } } },
    { method: 'initialized' },
    { id: 2, method: 'model/list', params: {} }
  ], (message) => (message.id === 2 ? message.result ?? null : undefined), timeoutMs); // an error has no result
}

/** Never throws, and never takes much longer than `timeoutMs`. */
export async function askRecommendedModel(
  provider: AgentProvider, bin: string | null, env: Record<string, string>, cwd: string, timeoutMs = ASK_MODEL_TIMEOUT_MS
): Promise<RecommendedModel | null> {
  if (!bin) return null;
  if (provider === 'codex') {
    const [signIn, models] = await Promise.all([checkSignedIn('codex', bin, env, cwd, timeoutMs), codexModels(bin, env, cwd, timeoutMs)]);
    return signIn === 'signed-in' ? codexDefaultModel(models) : null;
  }
  if (provider === 'antigravity') return agyModel(await runPrint(bin, ['models'], env, cwd, true, timeoutMs) ?? '');
  return null;
}
