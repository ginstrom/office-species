/**
 * `md-models`: THE ENGINES AND THEIR MODELS, AS AN AGENT CAN LOOK THEM UP (hire-defaults-058, the founder's hire
 * test, 9 Nov 2026: agents should know which providers and models exist, and which are installed and signed in
 * here, above all when writing a hire request).
 *
 * The broker answers it at `GET /models` (main/integrationBroker.ts) and `md-models` prints it
 * (shared/mdLimitsScript.ts). Each engine is a row: its name, its id (the "provider" of a hire or spawn request),
 * whether its command is installed here, whether it is signed in here, and its models (the "model" of a request),
 * from the catalog the pickers read: this build's, with the remote copy merged over it where there is one.
 *
 * Claude Code and Codex are asked for their own lists, with efforts (main/engineCatalog.ts). A live list
 * replaces the app's. Where there's none, the row says the list is the app's own.
 *
 * Signed in is what the host can tell without a guess and without a key: this computer runs the engine's own
 * status command (main/cliReadiness.ts, three engines have one). Anything else is "not known", never "signed out". No key, token or account is read
 * into the answer. A status command is run at most once in `SIGN_IN_KEEP_MS` per engine.
 */
import { AGENT_PROVIDER_PRESETS, type AgentProvider } from '../shared/agentProvider';
import { ENGINE_NAME } from '../shared/engine';
import type { CatalogAnswer, LevelEngine } from '../shared/levels';
import { ENGINE_FEATURES, type EngineFeature, type EngineFeatureReport, type FeatureReason } from '../shared/engineFeatures';
import bakedCatalog from '../shared/modelCatalog.json';
import { mergeCatalogModels, offeredAtVersion, type CatalogModel, type ModelCatalog } from '../shared/modelCatalogPayload';

export type EngineSignIn = 'signed-in' | 'signed-out' | 'unknown';

export interface EngineModel {
  /** The id a request names as "model"; null for the engine's own default (leave "model" out). */
  id: string | null;
  label: string;
  /** The model an alias stands for. */
  resolved?: string;
  /** The efforts it takes, as the engine lists them. */
  efforts?: string[];
  /** An older model the engine tucks away. In the JSON, not in the words. */
  overflow?: boolean;
}

export interface EngineModelsRow {
  /** The id a request names as "provider". */
  provider: AgentProvider;
  name: string;
  /** The command a start of this engine runs here. */
  command: string;
  installed: boolean;
  signedIn: EngineSignIn;
  models: EngineModel[];
  /** Claude Code and Codex only: the engine's own list, or the app's when it couldn't be checked. */
  modelsFrom?: CatalogAnswer['source'];
  /** What it can do here (#8). Only Claude Code and Codex are asked. */
  features?: EngineFeatureReport['features'];
}

export interface EngineModelsAnswer {
  engines: EngineModelsRow[];
  where: string;
  readAt: number;
  text: string;
}

/** How long a status command's answer is kept before it is asked again. */
export const SIGN_IN_KEEP_MS = 5 * 60_000;

/** The catalog's providers: this build's lists, with a remote copy merged over each, per model (as the pickers do). */
export function catalogProvidersWith(remote: ModelCatalog | null): Record<string, CatalogModel[]> {
  const baked = (bakedCatalog as ModelCatalog).providers;
  const out: Record<string, CatalogModel[]> = { ...baked };
  if (remote) for (const [name, list] of Object.entries(remote.providers)) out[name] = mergeCatalogModels(baked[name] ?? [], list);
  return out;
}

/** The models of one engine offered on this build, the default row (no id) first when there is one. */
export function modelsOf(provider: AgentProvider, providers: Record<string, CatalogModel[]>, appVersion: string): EngineModel[] {
  const list = (providers[provider] ?? []).filter((m) => offeredAtVersion(m, appVersion)).map((m) => ({ id: m.id ?? null, label: m.label }));
  return [...list.filter((m) => m.id === null), ...list.filter((m) => m.id !== null)];
}

const ORDER: Record<string, number> = { ready: 0, unknown: 1, out: 2, missing: 3 };
const standing = (r: EngineModelsRow): string => (!r.installed ? 'missing' : r.signedIn === 'signed-in' ? 'ready' : r.signedIn === 'signed-out' ? 'out' : 'unknown');

/** The effort list most of these models take, so it is said once. */
function commonEfforts(models: EngineModel[]): string {
  const count = new Map<string, number>();
  for (const m of models) if (m.efforts?.length) count.set(m.efforts.join('/'), (count.get(m.efforts.join('/')) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** A live entry's label is only worth its words for an alias, where it names the version. */
function oneModel(m: EngineModel, live: boolean, common: string): string {
  if (m.id === null) return 'default (leave "model" out)';
  const name = !live || m.resolved ? `${m.id} (${m.label})` : m.id;
  const efforts = m.efforts?.join('/') ?? '';
  return !common || efforts === common ? name : `${name} [${efforts || 'no efforts'}]`;
}

/** "Models: ..." for one engine. Older models are only counted: `--json` has them. */
function modelWords(r: EngineModelsRow): string {
  if (r.models.length === 0) return `Models: no models listed: leave "model" out${ownList(r)}`;
  const shown = r.models.filter((m) => !m.overflow);
  const common = commonEfforts(shown);
  const older = r.models.length - shown.length;
  const words = shown.map((m) => oneModel(m, r.modelsFrom === 'engine', common)).join(', ');
  return `Models${common ? `, with efforts ${common} unless in brackets` : ''}: ${words}`
    + `${older ? ` (${older} older ${older === 1 ? 'one' : 'ones'} in --json)` : ''}${ownList(r)}`;
}

const ownList = (r: EngineModelsRow): string => (r.modelsFrom === 'app' ? " (the app's own list: its own couldn't be checked)" : '');

/** For agents, so in English. The person's own words are in the locale files. */
const FEATURE_WORDS: Record<EngineFeature, string> = {
  resume: 'resume an earlier session', background: 'work without a window', computer: 'use the computer',
  approvals: 'ask the human for approval', stop: 'be paused and stopped from the app'
};
const REASON_WORDS: Record<FeatureReason, string> = {
  'sign-in': 'the human signs it in first',
  'claude-computer': 'the human signs in with a claude.ai plan and enables computer-use in /mcp',
  os: 'not offered on this system', 'os-version': 'needs macOS 14 or later', 'not-offered': 'not in this version; an update may add it',
  'turned-off': "turned off in the engine's settings", undocumented: "its documentation doesn't say", 'no-answer': "it didn't answer"
};

/** " Can: ... Needs setup: ..." for one engine, or nothing when it wasn't asked. */
function featureWords(features: EngineFeatureReport['features'] | undefined): string {
  if (!features) return '';
  const heads = { available: 'Can', 'needs-setup': 'Needs setup to', unavailable: "Can't", unknown: 'Not known if it can' } as const;
  return (Object.keys(heads) as (keyof typeof heads)[]).map((state) => {
    const list = ENGINE_FEATURES.filter((f) => features[f].state === state)
      .map((f) => FEATURE_WORDS[f] + (features[f].reason ? ` (${REASON_WORDS[features[f].reason!]})` : ''));
    return list.length ? ` ${heads[state]}: ${list.join(', ')}.` : '';
  }).join('');
}

/** The words `md-models` prints: the engines that can run here first, each with its models, then the rest by name. */
export function engineModelsText(rows: EngineModelsRow[], where: string, readAt: number): string {
  const at = new Date(readAt).toISOString().slice(11, 16);
  const sorted = [...rows].sort((a, b) => ORDER[standing(a)] - ORDER[standing(b)]);
  const head: Record<string, string> = {
    ready: 'Installed and signed in:',
    unknown: 'Installed, sign in not known (the engine has no status this app can read):',
    out: 'Installed, signed out (the human signs it in before an agent can start on it):'
  };
  const out: string[] = [`Engines and models on ${where}, read ${at} UTC.`];
  for (const k of ['ready', 'unknown', 'out']) {
    const group = sorted.filter((r) => standing(r) === k);
    if (!group.length) continue;
    out.push('', head[k]);
    for (const r of group) out.push(`- ${r.name}, "provider": "${r.provider}". ${modelWords(r)}.${featureWords(r.features)}`);
  }
  const missing = sorted.filter((r) => standing(r) === 'missing');
  if (missing.length) out.push('', `Not installed here: ${missing.map((r) => `${r.name} ("${r.provider}")`).join(', ')}.`);
  out.push('',
    'In a hire request or a temp\'s spawn request, "provider" is the id in quotes and "model" one of its model ids;'
    + ' leave "model" out for the engine\'s default. Pick an engine that is installed and signed in,'
    + ' and that can do what the job needs. If that takes setup, tell the human before you hand the job out.'
    + ' `md-models --json` gives every engine with its models as JSON.');
  return out.join('\n');
}

export interface EngineModelsDeps {
  /** Where the engines are, in words: "this computer". */
  where: string;
  /** This build's version, for the catalog's version bounds ('' keeps every model). */
  appVersion: string;
  /** The remote catalog this host keeps, or null; absent: this build's catalog only. */
  remote?: () => Promise<ModelCatalog | null>;
  /** The command a start of this engine runs here. */
  command(provider: AgentProvider): string;
  /** Is this program on the PATH an agent starts with? */
  installed(program: string): boolean;
  /** Is this engine signed in here? Asked only for an installed engine. */
  signedIn(provider: AgentProvider, program: string): Promise<EngineSignIn>;
  /** What the installed engines can do here, asked afresh. An engine it leaves out has no `features`. */
  features?(): Promise<EngineFeatureReport[]>;
  now?(): number;
  /** The models an installed Claude Code or Codex lists (main/engineCatalog.ts). */
  live?(engine: LevelEngine): Promise<CatalogAnswer>;
  /** How long an answer waits for that list. The question goes on, and is there next time. */
  liveWaitMs?: number;
}

/** `md-models` waits 15 seconds for its answer, so a slow engine gets 5, as `features` does. */
export const LIVE_WAIT_MS = 5_000;

/** The engine's own list, or null when there is none in time. */
function liveList(d: EngineModelsDeps, engine: LevelEngine): Promise<CatalogAnswer | null> {
  return new Promise((resolve) => {
    const done = (answer: CatalogAnswer | null) => { clearTimeout(timer); resolve(answer?.source === 'engine' ? answer : null); };
    const timer = setTimeout(() => done(null), d.liveWaitMs ?? LIVE_WAIT_MS);
    Promise.resolve().then(() => d.live!(engine)).then(done, () => done(null));
  });
}

/** The engine's list in place of the app's, under the app's default row. */
function listed(app: EngineModel[], live: CatalogAnswer | null): { models: EngineModel[]; modelsFrom: CatalogAnswer['source'] } {
  if (!live) return { models: app, modelsFrom: 'app' };
  const own = app.find((m) => m.id === null) ?? { id: null, label: 'CLI default' };
  const models = live.models.map((m): EngineModel => ({
    id: m.id, label: m.label, ...(m.resolved && m.resolved !== m.id ? { resolved: m.resolved } : {}), efforts: m.efforts,
    ...(m.overflow ? { overflow: true } : {})
  }));
  return { models: [own, ...models], modelsFrom: 'engine' };
}

export function createEngineModels(d: EngineModelsDeps): { read(): Promise<EngineModelsAnswer> } {
  const now = d.now ?? Date.now;
  const kept = new Map<AgentProvider, { at: number; state: Promise<EngineSignIn> }>();
  const signIn = (provider: AgentProvider, program: string): Promise<EngineSignIn> => {
    const k = kept.get(provider);
    if (k && now() - k.at < SIGN_IN_KEEP_MS) return k.state;
    const state = d.signedIn(provider, program).catch((): EngineSignIn => 'unknown');
    kept.set(provider, { at: now(), state });
    return state;
  };
  return {
    async read() {
      let remote: ModelCatalog | null = null;
      try { remote = d.remote ? await d.remote() : null; } catch { remote = null; }
      const providers = catalogProvidersWith(remote);
      const reports = (d.features?.() ?? Promise.resolve([])).catch((): EngineFeatureReport[] => []);
      const rows = await Promise.all(AGENT_PROVIDER_PRESETS.filter((p) => p.id !== 'custom').map(async (p): Promise<EngineModelsRow> => {
        const command = d.command(p.id).trim() || p.defaultCommand;
        const program = command.split(/\s+/)[0] ?? '';
        let installed = false;
        try { installed = program !== '' && d.installed(program); } catch { installed = false; }
        const live = installed && d.live && (p.id === 'claude' || p.id === 'codex') ? liveList(d, p.id) : undefined;
        const report = installed ? (await reports).find((r) => r.engine === p.id && r.installed) : undefined;
        // The report has just asked, so there's no need to ask again or use a kept answer.
        const signedIn = !installed ? 'unknown' : report ? report.signedIn : await signIn(p.id, program);
        return {
          provider: p.id, name: ENGINE_NAME[p.id], command, installed, signedIn,
          ...(live ? listed(modelsOf(p.id, providers, d.appVersion), await live) : { models: modelsOf(p.id, providers, d.appVersion) }),
          ...(report ? { features: report.features } : {})
        };
      }));
      const readAt = now();
      return { engines: rows, where: d.where, readAt, text: engineModelsText(rows, d.where, readAt) };
    }
  };
}
