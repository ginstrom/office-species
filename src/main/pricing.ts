/**
 * Fallback-only model → price table (USD per million tokens).
 *
 * The LIVE telemetry path does NOT use this. Claude Code emits a pre-computed,
 * per-model `cost_usd` on every `api_request` log and a `claude_code.cost.usage`
 * metric (verified by the 7A.1 spike), so the collector (`telemetry.ts`) trusts
 * Claude's own figure. This table exists solely for the OFFLINE transcript
 * reconciler (`transcript.ts`), which runs when telemetry is off and must
 * estimate cost from raw token counts.
 *
 * It supersedes the old hard-coded Sonnet-for-everyone constants that lived in
 * `transcript.ts` (cost bug #1 — Opus undercosted ~5×, Haiku overcosted). Prices
 * are matched by model VERSION, since a family's price changes between releases
 * and old transcripts name old models. A model that isn't listed has no price:
 * its cost is unknown, never guessed. This is the ONE place per-model pricing
 * lives; both the transcript backend and the collector's fallback import it.
 */

/** USD per million tokens for one model. */
export interface ModelPrice {
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
}

// List prices, USD per million tokens, read on 26 Dec 2026 from
// platform.claude.com/docs/en/about-claude/pricing and
// developers.openai.com/api/docs/pricing. Claude's cache write is the 5 minute
// rate (a 1 hour write lists higher). OpenAI models that list no cache write
// rate price a write as plain input.
const row = (inputPerM: number, outputPerM: number, cacheReadPerM: number, cacheWritePerM: number): ModelPrice =>
  ({ inputPerM, outputPerM, cacheReadPerM, cacheWritePerM });

/** Keyed by `<family>-<major>[-<minor>]` for Claude, by model id for OpenAI. */
const PRICES: Record<string, ModelPrice> = {
  'fable-5-2': row(8, 40, 0.2, 10),
  'mythos-5-2': row(8, 40, 0.2, 10),
  'fable-5-1': row(10, 50, 0.25, 12.5),
  'mythos-5-1': row(10, 50, 0.25, 12.5),
  'fable-5': row(10, 50, 1, 12.5),
  'mythos-5': row(10, 50, 1, 12.5),
  'opus-5-6': row(4, 20, 0.2, 5),
  'opus-5-5': row(4, 20, 0.2, 5),
  'opus-5': row(5, 25, 0.5, 6.25),
  'opus-4-8': row(5, 25, 0.5, 6.25),
  'opus-4-7': row(5, 25, 0.5, 6.25),
  'opus-4-6': row(5, 25, 0.5, 6.25),
  'opus-4-5': row(5, 25, 0.5, 6.25),
  'opus-4-1': row(15, 75, 1.5, 18.75),
  'opus-4': row(15, 75, 1.5, 18.75),
  'sonnet-5-6': row(2, 10, 0.1, 2.5),
  'sonnet-5-5': row(2, 10, 0.1, 2.5),
  'sonnet-5': row(2, 10, 0.2, 2.5),
  'sonnet-4-6': row(3, 15, 0.3, 3.75),
  'sonnet-4-5': row(3, 15, 0.3, 3.75),
  'sonnet-4': row(3, 15, 0.3, 3.75),
  'haiku-5-5': row(0.1, 0.5, 0.01, 0.125),
  'haiku-4-5': row(1, 5, 0.1, 1.25),
  'gpt-6.3-astra': row(8, 40, 0.4, 10),
  'gpt-6.2-astra': row(8, 40, 0.4, 10),
  'gpt-6.2-sol': row(2, 10, 0.1, 2.5),
  'gpt-6.1-sol': row(2, 10, 0.1, 2.5),
  'gpt-6.1-terra': row(1, 5, 0.05, 1.25),
  'gpt-6-astra': row(10, 50, 1, 12.5),
  'gpt-6-sol': row(2, 10, 0.2, 2.5),
  'gpt-6-luna': row(0.1, 0.5, 0.01, 0.125),
  'gpt-5.6-sol': row(5, 30, 0.5, 6.25),
  'gpt-5.6-terra': row(2, 12, 0.2, 2.5),
  'gpt-5.6-luna': row(0.2, 1.2, 0.02, 0.25),
  'gpt-5.5': row(5, 30, 0.5, 5),
  'gpt-5.4': row(2.5, 15, 0.25, 2.5),
  'gpt-5.4-mini': row(0.75, 4.5, 0.075, 0.75),
  'gpt-5.4-nano': row(0.2, 1.25, 0.02, 0.2),
  'gpt-5.2': row(1.75, 14, 0.175, 1.75),
  'gpt-5.1': row(1.25, 10, 0.125, 1.25),
  'gpt-4.1': row(2, 8, 0.5, 2),
  'gpt-4.1-mini': row(0.4, 1.6, 0.1, 0.4),
  'gpt-4o': row(2.5, 10, 1.25, 2.5),
  'gpt-4o-mini': row(0.15, 0.6, 0.075, 0.15)
};

/** A request whose prompt is over `above` tokens pays `price` for all of it. */
interface LongContext { above: number; price: ModelPrice }

// OpenAI: over 272K, input and cache rates double and output is half again.
const openAiLong = (key: string): [string, LongContext] => {
  const p = PRICES[key];
  return [key, { above: 272_000, price: row(p.inputPerM * 2, p.outputPerM * 1.5, p.cacheReadPerM * 2, p.cacheWritePerM * 2) }];
};

const LONG: Record<string, LongContext> = {
  'haiku-5-5': { above: 100_000, price: row(0.5, 2.5, 0.05, 0.625) },
  ...Object.fromEntries(Object.keys(PRICES).filter((k) => /^gpt-(6|5\.[456](-(sol|terra|luna))?$)/.test(k)).map(openAiLong))
};

/**
 * Strip Claude Code's variant suffix so `claude-opus-4-8[1m]` (the form the
 * `token.usage` metric carries) and `claude-opus-4-8` (the base id the
 * `api_request` log carries) resolve to the same model. Case is preserved;
 * matching is done case-insensitively in `priceKey`.
 */
export function normalizeModel(model: string | undefined | null): string {
  return (model ?? '').trim().replace(/\[[^\]]*\]\s*$/, '');
}

// A date suffix is eight digits, so it never reads as a minor version.
const CLAUDE_ID = /(fable|mythos|opus|sonnet|haiku)[-.](\d{1,2}(?!\d)(?:[-.]\d{1,2}(?!\d))?)/;
const OPENAI_ID = /gpt-\d+(?:\.\d+)?o?(?:-[a-z]+)*/;

function priceKey(model: string | undefined | null): string {
  const m = normalizeModel(model).toLowerCase();
  const claude = CLAUDE_ID.exec(m);
  if (claude) return `${claude[1]}-${claude[2].replace('.', '-')}`;
  return OPENAI_ID.exec(m)?.[0] ?? '';
}

/** A model's price row, or null when it isn't listed. */
export function priceFor(model: string | undefined | null): ModelPrice | null {
  return PRICES[priceKey(model)] ?? null;
}

/*
 * The exact model IDs `knownPrice` answers for, each priced by its row above.
 * A dated ID is listed only where the provider's page gives it.
 */
const KNOWN_IDS: Record<string, string> = {
  // Claude: platform.claude.com/docs/en/about-claude/pricing and each model's
  // page under /docs/en/models, checked 26 Dec 2026.
  'claude-fable-5-2': 'fable-5-2',
  'claude-mythos-5-2': 'mythos-5-2',
  'claude-fable-5-1': 'fable-5-1',
  'claude-mythos-5-1': 'mythos-5-1',
  'claude-fable-5': 'fable-5',
  'claude-mythos-5': 'mythos-5',
  'claude-opus-5-6': 'opus-5-6',
  'claude-opus-5-5': 'opus-5-5',
  'claude-opus-5': 'opus-5',
  'claude-opus-4-8': 'opus-4-8',
  'claude-opus-4-7': 'opus-4-7',
  'claude-opus-4-6': 'opus-4-6',
  'claude-opus-4-5': 'opus-4-5',
  'claude-opus-4-5-20251101': 'opus-4-5',
  'claude-opus-4-1': 'opus-4-1',
  'claude-opus-4-1-20250805': 'opus-4-1',
  'claude-opus-4-20250514': 'opus-4',
  'claude-sonnet-5-6': 'sonnet-5-6',
  'claude-sonnet-5-5': 'sonnet-5-5',
  'claude-sonnet-5': 'sonnet-5',
  'claude-sonnet-4-6': 'sonnet-4-6',
  'claude-sonnet-4-5': 'sonnet-4-5',
  'claude-sonnet-4-5-20250929': 'sonnet-4-5',
  'claude-sonnet-4-20250514': 'sonnet-4',
  'claude-haiku-5-5': 'haiku-5-5',
  'claude-haiku-4-5': 'haiku-4-5',
  'claude-haiku-4-5-20251001': 'haiku-4-5',
  // OpenAI: developers.openai.com/api/docs/pricing, checked 26 Dec 2026. The ID is the row's key.
  ...Object.fromEntries(Object.keys(PRICES).filter((k) => k.startsWith('gpt-')).map((k) => [k, k]))
};

/**
 * The price of exactly this model, or null: not listed, or priced by how long
 * each prompt was, which a total over many calls cannot say. Claude's cache
 * write is the 5 minute rate, as token totals don't say which write it was.
 */
export function knownPrice(model: string | null | undefined): ModelPrice | null {
  const key = KNOWN_IDS[normalizeModel(model)];
  if (!key || LONG[key]) return null;
  return PRICES[key];
}

/** What one call cost at list price, or null when its ID isn't listed. The call's own
 *  prompt length picks the rate, so a model priced that way has a figure here. */
export function knownCallCost(model: string | null | undefined, tokens: TokenSplit): number | null {
  const id = normalizeModel(model);
  return Object.hasOwn(KNOWN_IDS, id) ? estimateCostUsd(id, tokens) : null;
}

/** Token split used by the cost estimator (matches `AgentUsage` token fields). */
export interface TokenSplit {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * Estimate USD cost for ONE request's token split (the long context rates apply
 * per request), or null when the model has no price. Used only by the transcript
 * reconciler and the proxy bridge; the live path trusts Claude's cost.
 */
export function estimateCostUsd(model: string | undefined | null, tokens: TokenSplit): number | null {
  const base = priceFor(model);
  if (!base) return null;
  const long = LONG[priceKey(model)];
  const prompt = tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens;
  const p = long && prompt > long.above ? long.price : base;
  return (
    (tokens.inputTokens / 1_000_000) * p.inputPerM +
    (tokens.outputTokens / 1_000_000) * p.outputPerM +
    (tokens.cacheReadTokens / 1_000_000) * p.cacheReadPerM +
    (tokens.cacheWriteTokens / 1_000_000) * p.cacheWritePerM
  );
}
