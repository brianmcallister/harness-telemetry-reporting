import type { TokenSplit } from "./types.js";

/**
 * API-equivalent rates in USD per million tokens. These produce the "Est.
 * cost" column: an estimate from the token split, not a charge. Override or
 * extend them with a rates file when prices change or for models not listed.
 */
export interface ModelRate {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  /** Context window in tokens. */
  contextWindow: number;
}

export interface RateTable {
  /** Date the rates were taken from the published price list. */
  asOf: string;
  models: Record<string, ModelRate>;
}

/** Standard multipliers: 5-minute cache writes 1.25x input, 1-hour 2x, reads 0.1x. */
function standard(input: number, output: number, contextWindow: number, cacheRead = input * 0.1): ModelRate {
  return { input, output, cacheWrite5m: input * 1.25, cacheWrite1h: input * 2, cacheRead, contextWindow };
}

const M = 1_000_000;

export const defaultRates: RateTable = {
  asOf: "2026-11-03",
  models: {
    "claude-fable-5-2": standard(8, 40, M, 0.2),
    "claude-mythos-5-2": standard(8, 40, M, 0.2),
    "claude-fable-5-1": standard(10, 50, M, 0.25),
    "claude-mythos-5-1": standard(10, 50, M, 0.25),
    "claude-fable-5": standard(10, 50, M, 1),
    "claude-mythos-5": standard(10, 50, M, 1),
    "claude-opus-5-5": standard(4, 20, M, 0.2),
    "claude-opus-5": standard(5, 25, M),
    "claude-opus-4-8": standard(5, 25, M),
    "claude-opus-4-7": standard(5, 25, M),
    "claude-opus-4-6": standard(5, 25, M),
    "claude-sonnet-5-5": standard(2, 10, M, 0.1),
    "claude-sonnet-5": standard(2, 10, M),
    "claude-sonnet-4-6": standard(3, 15, M),
    // Prompts over 100K tokens are billed at a higher tier; see resolveRate.
    "claude-haiku-5-5": standard(0.1, 0.5, M),
    "claude-haiku-4-5": standard(1, 5, 200_000),
  },
};

/**
 * Find the rate for a model id as the harness reported it. Harnesses may add
 * a date suffix, a context suffix like "[1m]", or a provider prefix like
 * "us.anthropic.", so the longest known id contained in the reported one wins.
 */
export function resolveRate(table: RateTable, model: string | null): { id: string; rate: ModelRate } | null {
  if (!model) return null;
  const exact = table.models[model];
  if (exact) return { id: model, rate: exact };
  let best: string | null = null;
  for (const id of Object.keys(table.models)) {
    if (model.includes(id) && (best === null || id.length > best.length)) best = id;
  }
  return best ? { id: best, rate: table.models[best]! } : null;
}

/** API-equivalent cost of one request, or null if the model has no rate. */
export function estimateCost(table: RateTable, model: string | null, tokens: TokenSplit): number | null {
  const resolved = resolveRate(table, model);
  if (!resolved) return null;
  let rate = resolved.rate;
  if (resolved.id === "claude-haiku-5-5" && tokens.input + tokens.cacheRead + tokens.cacheWrite > 100_000) {
    rate = standard(0.5, 2.5, M);
  }
  // When the harness splits cache writes by TTL, price each part; otherwise
  // price all writes at the default 5-minute rate.
  const split = tokens.cacheWrite5m + tokens.cacheWrite1h;
  const w5 = split > 0 ? tokens.cacheWrite5m : tokens.cacheWrite;
  const w1 = split > 0 ? tokens.cacheWrite1h : 0;
  return (
    (tokens.input * rate.input +
      w5 * rate.cacheWrite5m +
      w1 * rate.cacheWrite1h +
      tokens.cacheRead * rate.cacheRead +
      tokens.output * rate.output) /
    M
  );
}

/** Merge user-supplied rates over the defaults. */
export function mergeRates(base: RateTable, override: Partial<RateTable> | undefined): RateTable {
  if (!override) return base;
  return {
    asOf: override.asOf ?? base.asOf,
    models: { ...base.models, ...(override.models ?? {}) },
  };
}
