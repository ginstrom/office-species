/**
 * Asks the installed Claude Code and Codex which models and efforts they offer
 * (docs/designs/cost-and-context.md, sections 3 and 5.2). Neither question takes
 * a model turn, starts an agent, runs a hook or reads project settings. Each is
 * asked with the login and provider settings a temp gets. When an
 * engine doesn't answer, the list is the app's own, with no efforts. Never
 * throws. No Electron.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { helpHasOption } from '../shared/engineFeatures';
import type { CatalogAnswer, EngineModelInfo, LevelEngine } from '../shared/levels';
import { runStatusCommand } from './cliReadiness';
import { askOverStdio, codexModels } from './recommendedModel';
import { engineEnv } from './usageLimits';

export const CATALOG_TIMEOUT_MS = 10_000;
export const CATALOG_KEEP_MS = 60 * 60_000;
export const CATALOG_FAILED_KEEP_MS = 60_000;
const MAX_MODELS = 200;
const MAX_ID = 200;
const MAX_LABEL = 100;
const MAX_EFFORTS = 12;

/** Claude Code with no project settings, hooks, tools, MCP servers or session
 *  file. The user's settings are read, as their `env` and `apiKeyHelper` may be
 *  how a temp reaches its models; their hooks are off. Each value is joined to its flag, or is a file, so that cmd.exe can't mangle it. */
const CLAUDE_ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--safe-mode', '--setting-sources=user', '--settings', 'settings.json', '--strict-mcp-config',
  '--no-session-persistence', '--tools='
];
const CLAUDE_REQUEST = 'models';

/** What says who an engine signs in as, and who serves its models, beyond engineEnv's names. */
const PROVIDER_ENV: Record<LevelEngine, RegExp> = {
  claude: /^(ANTHROPIC_|AWS_|VERTEX_REGION_|CLAUDE_CODE_(USE|SKIP)_)|^(CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLOUD_ML_REGION|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_CLOUD_PROJECT|GCLOUD_PROJECT|NODE_EXTRA_CA_CERTS)$/,
  codex: /^(OPENAI_|AZURE_OPENAI_)|^(CODEX_API_KEY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE)$/
};

function askEnv(engine: LevelEngine, base: Record<string, string>): Record<string, string> {
  return { ...engineEnv(base), ...Object.fromEntries(Object.entries(base).filter(([key]) => PROVIDER_ENV[engine].test(key))) };
}

export interface EngineCatalogDeps {
  /** The engine's full path, or null when it isn't installed. */
  find(engine: LevelEngine): string | null;
  /** The environment a temp starts with. Only what an engine needs is passed on. */
  env(): Record<string, string>;
  /** The app's own list, for an engine that doesn't answer. A null id is its default row. */
  appModels(engine: LevelEngine): Promise<ReadonlyArray<{ id: string | null; label: string }>>;
  timeoutMs?: number;
  now?(): number;
}

interface Kept {
  bin: string;
  askedAt: number;
  readAt: number;
  version: string | null;
  /** Undefined when the help couldn't be read. */
  effortFlag?: boolean;
  /** Null when the engine didn't answer. */
  models: EngineModelInfo[] | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A model or effort name that can safely go on a command line. */
function name(v: unknown): string | undefined {
  return typeof v === 'string' && v.length <= MAX_ID && /^[^-\s\x00-\x1f\x7f][^\s\x00-\x1f\x7f]*$/.test(v) ? v : undefined;
}

function label(v: unknown, id: string): string {
  const text = typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, MAX_LABEL) : '';
  return text || id;
}

function model(id: unknown, text: unknown, efforts: unknown[], more: { resolved?: unknown; defaultEffort?: unknown; isDefault?: boolean; overflow?: boolean }): EngineModelInfo | null {
  const own = name(id);
  if (!own) return null;
  const resolved = name(more.resolved);
  const defaultEffort = name(more.defaultEffort);
  return {
    id: own, label: label(text, own),
    efforts: efforts.map(name).filter((e): e is string => !!e).slice(0, MAX_EFFORTS),
    ...(resolved ? { resolved } : {}), ...(defaultEffort ? { defaultEffort } : {}), ...(more.isDefault ? { isDefault: true } : {}),
    ...(more.overflow ? { overflow: true } : {})
  };
}

/** The first of each ID, up to the limit. */
function tidy(models: (EngineModelInfo | null)[]): EngineModelInfo[] | null {
  const seen = new Map<string, EngineModelInfo>();
  for (const m of models) if (m && !seen.has(m.id)) seen.set(m.id, m);
  return seen.size ? [...seen.values()].slice(0, MAX_MODELS) : null;
}

/** Claude Code's `models`. Its "default" entry is not a name `--model` takes, so
 *  the model it stands for is marked as the engine's own choice instead. */
function readClaude(answer: unknown): EngineModelInfo[] | null {
  const entries = list(answer).filter(isObject);
  const read = (e: Record<string, unknown>, id: unknown, isDefault = false) =>
    model(id, e.displayName, list(e.supportedEffortLevels), { resolved: e.resolvedModel, isDefault, overflow: e.overflow === true });
  const models = entries.filter((e) => e.value !== 'default').map((e) => read(e, e.value));
  const own = entries.find((e) => e.value === 'default');
  if (own) {
    const same = models.find((m) => m && (m.resolved ?? m.id) === own.resolvedModel);
    if (same) same.isDefault = true;
    else models.unshift(read(own, own.resolvedModel, true));
  }
  return tidy(models);
}

/** Codex's `model/list`, without the models it hides. */
function readCodex(answer: unknown): EngineModelInfo[] | null {
  const data = isObject(answer) ? list(answer.data) : [];
  return tidy(data.filter(isObject).filter((m) => m.hidden !== true).map((m) => model(
    m.model, m.displayName, list(m.supportedReasoningEfforts).map((e) => (isObject(e) ? e.reasoningEffort : null)),
    { defaultEffort: m.defaultReasoningEffort, isDefault: m.isDefault === true }
  )));
}

/** Ask one engine for its models, in an empty folder of its own. */
async function askModels(engine: LevelEngine, bin: string, env: Record<string, string>, timeoutMs: number): Promise<EngineModelInfo[] | null> {
  const dir = mkdtempSync(join(tmpdir(), 'office-species-models-'));
  try {
    if (engine === 'codex') return readCodex(await codexModels(bin, env, dir, timeoutMs));
    writeFileSync(join(dir, 'settings.json'), '{"disableAllHooks":true}');
    return readClaude(await askOverStdio(bin, CLAUDE_ARGS, env, dir,
      [{ type: 'control_request', request_id: CLAUDE_REQUEST, request: { subtype: 'initialize' } }],
      (line) => {
        const response = line.type === 'control_response' && isObject(line.response) ? line.response : null;
        if (response?.request_id !== CLAUDE_REQUEST) return undefined;
        return response.subtype === 'success' && isObject(response.response) ? response.response.models ?? null : null;
      }, timeoutMs));
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* the system clears it later */ }
  }
}

export function createEngineCatalog(d: EngineCatalogDeps) {
  const now = d.now ?? Date.now;
  const timeoutMs = d.timeoutMs ?? CATALOG_TIMEOUT_MS;
  const kept = new Map<LevelEngine, Kept>();
  const asking = new Map<LevelEngine, Promise<Kept>>();

  const run = async (engine: LevelEngine, bin: string, arg: string): Promise<string | null> => {
    const ran = await runStatusCommand(bin, [arg], askEnv(engine, d.env()), tmpdir(), timeoutMs);
    return ran?.code === 0 ? ran.stdout : null;
  };

  /** Calls made while a question is out share its answer. */
  const ask = (engine: LevelEngine, bin: string): Promise<Kept> => {
    const out = asking.get(engine);
    if (out) return out;
    const askedAt = now();
    const question = (async (): Promise<Kept> => {
      const [version, help, models] = await Promise.all([
        run(engine, bin, '--version'), run(engine, bin, '--help'),
        askModels(engine, bin, askEnv(engine, d.env()), timeoutMs).catch((e) => {
          console.warn(`[engine-catalog] ${engine} could not be asked:`, e instanceof Error ? e.message : e);
          return null;
        })
      ]);
      const answer = { bin, askedAt, readAt: now(), version, effortFlag: help ? helpHasOption(help, '--effort') : undefined, models };
      kept.set(engine, answer);
      return answer;
    })().finally(() => asking.delete(engine));
    asking.set(engine, question);
    return question;
  };

  /** The kept answer while it holds, else a new one. Null when the engine isn't installed. */
  const current = async (engine: LevelEngine, fresh: boolean): Promise<Kept | null> => {
    const bin = d.find(engine);
    if (!bin) return null;
    const last = kept.get(engine);
    if (fresh || !last || last.bin !== bin) return ask(engine, bin);
    if (now() - last.askedAt >= (last.models ? CATALOG_KEEP_MS : CATALOG_FAILED_KEEP_MS)) return ask(engine, bin);
    // A broken engine is left alone for its minute. A working one may have been upgraded.
    if (!last.models) return last;
    const version = await run(engine, bin, '--version');
    return version === null || version === last.version ? last : ask(engine, bin);
  };

  const appAnswer = async (engine: LevelEngine, readAt: number): Promise<CatalogAnswer> => {
    let rows: ReadonlyArray<{ id: string | null; label: string }> = [];
    try { rows = await d.appModels(engine); } catch (e) { console.warn('[engine-catalog] no list of the app\'s own:', e); }
    const models = rows.flatMap((m) => (m.id === null ? [] : [{ id: m.id, label: m.label, efforts: [] }]));
    return { engine, source: 'app', models, readAt };
  };

  const settled = async (engine: LevelEngine, fresh: boolean): Promise<Kept | null> => {
    try { return await current(engine, fresh); } catch (e) {
      console.warn(`[engine-catalog] ${engine} could not be asked:`, e instanceof Error ? e.message : e);
      return null;
    }
  };

  return {
    /** Never throws. */
    async read(engine: LevelEngine, o: { fresh?: boolean } = {}): Promise<CatalogAnswer> {
      const answer = await settled(engine, o.fresh === true);
      if (!answer?.models) return appAnswer(engine, answer?.readAt ?? now());
      return { engine, source: 'engine', models: answer.models, readAt: answer.readAt };
    },
    /** The app's own list, without asking the engine. Never throws. */
    appList(engine: LevelEngine): Promise<CatalogAnswer> {
      return appAnswer(engine, now());
    },
    /** Does the engine's help list `--effort`? Only Claude Code's does, and only
     *  there does it matter. Undefined when that isn't known. Never throws. */
    async effortFlag(engine: LevelEngine): Promise<boolean | undefined> {
      return (await settled(engine, false))?.effortFlag;
    }
  };
}
