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

/** `model/list` from `codex app-server`, or null. */
function codexModels(bin: string, env: Record<string, string>, cwd: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve) => {
    const { child, stop } = runEngine(bin, ['app-server'], env, cwd, true);
    const done = (answer: unknown) => { clearTimeout(timer); stop(); resolve(answer); };
    const timer = setTimeout(() => done(null), timeoutMs);
    if (!child) { done(null); return; }
    let text = '';
    child.on('error', () => done(null));
    child.on('close', () => done(null));
    child.stdin?.on('error', () => done(null));
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      text += chunk;
      if (text.length > MAX_OUTPUT) { done(null); return; }
      const lines = text.split('\n');
      text = lines.pop() ?? '';
      for (const line of lines) {
        try {
          const message = JSON.parse(line) as { id?: unknown; result?: unknown };
          if (message.id === 2) done(message.result ?? null); // an error has no result
        } catch { /* not a message */ }
      }
    });
    for (const message of [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'office-species', version: '1' } } },
      { method: 'initialized' },
      { id: 2, method: 'model/list', params: {} }
    ]) child.stdin?.write(`${JSON.stringify(message)}\n`);
  });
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
