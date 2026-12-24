/**
 * Which engine and model setup suggests for the orchestrator.
 *
 * No model name is written here, because it would be out of date in a month.
 * Claude Code has aliases that follow its releases (agentProvider.ts). Codex and
 * Antigravity are asked (main/recommendedModel.ts), and this reads what they say.
 * Null always means the CLI's own default: no `--model` at all.
 *
 * Pure, so each rule is tested on its own.
 */
import type { AgentProvider } from './agentProvider';
import { MODEL_RE } from './hire';
import type { ToolStatus } from './toolCatalog';

export interface RecommendedModel { id: string; label: string }

/** It ends up on a command line, so anything odd is dropped. */
const usable = (id: unknown): id is string => typeof id === 'string' && MODEL_RE.test(id) && !id.startsWith('-');

/** The model that `model/list` in `codex app-server` marks as the default. */
export function codexDefaultModel(result: unknown): RecommendedModel | null {
  const rows = (result as { data?: unknown } | null | undefined)?.data;
  if (!Array.isArray(rows)) return null;
  const row = rows.find((m) => m?.isDefault === true);
  const id = row?.model ?? row?.id;
  if (!usable(id)) return null;
  return { id, label: usable(row.displayName) ? row.displayName : id };
}

/**
 * Antigravity lists what the account can use, but doesn't mark a default. The
 * rule: Gemini Pro at High effort, from the newest Gemini generation listed.
 * When that generation has no Pro, its other names don't say which is the
 * strongest, and an older Pro may be worse than all of them. So it's left to agy.
 *
 * A line is `gemini-3.1-pro-high<TAB>Gemini 3.1 Pro (High)`, or the name alone
 * from an older agy. Every agy takes the name as its `--model`.
 */
export function agyModel(printed: string): RecommendedModel | null {
  let newest = 0;
  let best: { version: number[]; name: string } | null = null;
  for (const line of printed.split(/\r?\n/)) {
    for (const [, generation] of line.matchAll(/\bgemini[ -](\d+)/gi)) newest = Math.max(newest, Number(generation));
    const name = line.split('\t').pop()!.trim();
    const pro = /^Gemini (\d+)(?:\.(\d+))? Pro \(High\)$/i.exec(name);
    if (!pro) continue;
    const version = [Number(pro[1]), Number(pro[2] ?? 0)];
    if (!best || version[0] > best.version[0] || (version[0] === best.version[0] && version[1] > best.version[1])) best = { version, name };
  }
  return best && best.version[0] === newest && usable(best.name) ? { id: best.name, label: best.name } : null;
}

/** The first of these engines that's installed, or the first of all when none
 *  is or nobody knows yet. The list is in the order we'd suggest them. */
export function suggestedEngine(statuses: readonly ToolStatus[] | undefined, engines: readonly AgentProvider[]): AgentProvider {
  return engines.find((id) => statuses?.some((s) => s.id === `engine:${id}` && s.found)) ?? engines[0];
}

/** A picker's list, with a model it doesn't know put after "CLI default". */
export function withModel<T extends { id?: string; label: string }>(list: readonly T[], model: { id: string; label: string } | null | undefined): (T | { id: string; label: string })[] {
  if (!model || list.some((m) => m.id === model.id)) return [...list];
  const own = list.filter((m) => m.id === undefined);
  return [...own, model, ...list.filter((m) => m.id !== undefined)];
}
