/**
 * What the level table, the Temps tab and the Finished list show. Pure: the
 * components put it into words.
 */
import { choiceFor, findModel, notListed, offeredEffort, type CatalogAnswer, type Level, type LevelChoice, type LevelEngine, type LevelsConfig } from './levels';
import { chainCost, type AttemptUsage, type WorkerHistoryEntry } from './workerHistory';

// ─── The level table ─────────────────────────────────────────────────────────

export interface LevelRowView {
  /** The person saved this row. Removing it goes back to the default. */
  saved: boolean;
  /** Claude's `normal` with no saved row: what temps get today. */
  sameAsNow?: true;
  /** '' is the engine's own. */
  model: string;
  /** The effort that will be used. '' is the engine's own. */
  effort: string;
  /** The saved effort, when the model doesn't take it. */
  savedEffort?: string;
  efforts: string[];
  unlisted: boolean;
}

export function levelRow(engine: LevelEngine, level: Level, config: LevelsConfig, normalModel: string | undefined, catalog: CatalogAnswer | null): LevelRowView {
  const saved = !!config[engine]?.[level];
  const today = engine === 'claude' ? normalModel : undefined;
  const choice = choiceFor(engine, level, config, today);
  const checked = catalog?.source === 'engine';
  const info = choice.model ? findModel(catalog, choice.model) : catalog?.models.find((m) => m.isDefault);
  const used = checked ? offeredEffort(catalog, choice.model, choice.effort) : choice.effort;
  const efforts = checked && info ? info.efforts : choice.effort ? [choice.effort] : [];
  return {
    saved,
    ...(!saved && level === 'normal' && engine === 'claude' ? { sameAsNow: true as const } : {}),
    model: choice.model ? info?.id ?? choice.model : '',
    effort: used ?? '',
    ...(choice.effort && choice.effort !== used ? { savedEffort: choice.effort } : {}),
    efforts,
    unlisted: !!choice.model && notListed(catalog, choice.model)
  };
}

/** `config` with one row saved, or removed when `choice` is null. */
export function withRow(config: LevelsConfig, engine: LevelEngine, level: Level, choice: LevelChoice | null): LevelsConfig {
  const { [engine]: rows, ...rest } = config;
  const next = { ...rows };
  if (choice) next[level] = { ...(choice.model ? { model: choice.model } : {}), ...(choice.effort ? { effort: choice.effort } : {}) };
  else delete next[level];
  return Object.keys(next).length ? { ...rest, [engine]: next } : rest;
}

const rowChoice = (config: LevelsConfig, engine: LevelEngine, level: Level, normalModel: string | undefined): LevelChoice =>
  choiceFor(engine, level, config, engine === 'claude' ? normalModel : undefined);

/** `config` with another effort on a row. Its model stays as it was saved,
 *  whatever name the engine's list gives it. */
export function withEffort(config: LevelsConfig, engine: LevelEngine, level: Level, normalModel: string | undefined, effort: string): LevelsConfig {
  return withRow(config, engine, level, { model: rowChoice(config, engine, level, normalModel).model, effort });
}

export function withModel(config: LevelsConfig, engine: LevelEngine, level: Level, normalModel: string | undefined, model: string): LevelsConfig {
  return withRow(config, engine, level, { model, effort: rowChoice(config, engine, level, normalModel).effort });
}

/** The engines' lists and what's installed. One that can't be fetched is left
 *  empty, which the table says it couldn't check. Never rejects. */
export async function loadChoices<T>(catalog: () => Promise<CatalogAnswer[]>, tools: () => Promise<T>): Promise<{ catalogs: CatalogAnswer[]; tools: T | undefined }> {
  const [catalogs, found] = await Promise.all([catalog().catch(() => []), tools().catch(() => undefined)]);
  return { catalogs, tools: found };
}

// ─── Finished temps ──────────────────────────────────────────────────────────

/** The newest `limit` jobs, from rows that are newest first. The attempts at a
 *  job are one group, in order. */
export function finishedGroups(rows: readonly WorkerHistoryEntry[], limit: number): { groups: WorkerHistoryEntry[][]; more: boolean } {
  const groups: WorkerHistoryEntry[][] = [];
  const open = new Map<string, WorkerHistoryEntry[]>();
  for (const row of rows) {
    const chain = row.chain === undefined ? undefined : open.get(row.chain);
    // Going back in time, the numbers fall. One that doesn't belongs to an
    // earlier job under the same ID.
    if (chain && chain.every((r) => (row.attempt ?? 0) < (r.attempt ?? 0))) { chain.push(row); continue; }
    const group = [row];
    groups.push(group);
    if (row.chain !== undefined) open.set(row.chain, group);
  }
  for (const group of groups) group.sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0) || a.spawnedAt - b.spawnedAt);
  return { groups: groups.slice(0, limit), more: groups.length > limit };
}

export interface CostLine {
  kind: 'exact' | 'under' | 'unknown' | 'atLeast' | 'atLeastUnder';
  usd: number;
  unknown: number;
}

export function costLine(rows: ReadonlyArray<Pick<AttemptUsage, 'usd'>>): CostLine {
  const { usd, unknown } = chainCost(rows);
  const small = usd < 0.01;
  const kind = unknown === rows.length ? 'unknown'
    : unknown ? (small ? 'atLeastUnder' : 'atLeast')
      : small ? 'under' : 'exact';
  return { kind, usd, unknown };
}

const ALIASES = /^(opus|sonnet|haiku|fable)$/;
const LONG_CONTEXT = /\[[^\]]*\]$/;

/** Whether the model the engine reports is the one that was asked for. */
export function sameModelName(asked: string, used: string): boolean {
  const a = asked.replace(LONG_CONTEXT, '');
  const u = used.replace(LONG_CONTEXT, '');
  if (a === u) return true;
  if (ALIASES.test(a)) return u.startsWith(`claude-${a}-`);
  // The ID with its date.
  return u.startsWith(`${a}-`) && /^\d{8}$/.test(u.slice(a.length + 1));
}

export interface RanOn { model?: string; effort?: string; askedModel?: string; askedEffort?: string }

/** What a finished temp used, and what was asked for when it differs. */
export function ranOn(row: Pick<WorkerHistoryEntry, 'model' | 'effort' | 'modelUsed' | 'effortUsed'>): RanOn {
  const model = row.modelUsed ?? row.model;
  const effort = row.effortUsed ?? row.effort;
  return {
    ...(model ? { model } : {}), ...(effort ? { effort } : {}),
    ...(row.modelUsed && row.model && !sameModelName(row.model, row.modelUsed) ? { askedModel: row.model } : {}),
    ...(row.effortUsed && row.effort && row.effort !== row.effortUsed ? { askedEffort: row.effort } : {})
  };
}

export type ResultKey = 'done' | 'stuck' | 'tokenCap' | 'idle' | 'stopped' | 'exited';

export function resultKey(row: Pick<WorkerHistoryEntry, 'result' | 'stuck'>): ResultKey {
  if (row.result === 'token-cap') return 'tokenCap';
  return row.result === 'done' && row.stuck ? 'stuck' : row.result;
}

export function totalTokens(row: Pick<WorkerHistoryEntry, 'tokens' | 'tokensUsed'>): number {
  const t = row.tokens;
  return row.tokensUsed || (t ? t.input + t.output + t.cacheRead + t.cacheWrite : 0);
}
