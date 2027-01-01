import type { ModelRequestEvent, TelemetryEvent, TokenSplit } from "./types.js";
import { estimateCost, resolveRate, type RateTable } from "./rates.js";
import type { AttributionMethod, Selection, Selector } from "./select.js";

/**
 * The structured report. This is the JSON written for later analysis and the
 * only input to the renderers. Its shape is versioned by schemaVersion and
 * described in schema/report.schema.json.
 */

export const SCHEMA_VERSION = 1;

export interface Totals {
  tokens: TokenSplit & { total: number };
  /** Sum of harness-reported costs, or null if the harness reported none. */
  reportedCostUsd: number | null;
  /** API-equivalent estimate, or null if any request's model had no rate. */
  estCostUsd: number | null;
  turns: number;
  toolCalls: number;
  failedToolCalls: number;
  /** Sum of per-session active spans, in milliseconds. */
  durationMs: number;
}

export interface StageReport extends Totals {
  name: string;
  harness: string;
  /** Model with the most output tokens in the stage. */
  primaryModel: string | null;
  models: string[];
  sessionIds: string[];
  /** Largest single-request prompt (input + cache read + cache write). */
  peakContextTokens: number;
  contextWindow: number | null;
  startedAt: string;
  endedAt: string;
}

export interface RunReport extends Totals {
  id: string;
  startedAt: string;
  endedAt: string;
  stages: StageReport[];
}

export interface Report extends Totals {
  schemaVersion: number;
  generatedAt: string;
  title: string | null;
  selector: Selector;
  attribution: { methods: AttributionMethod[]; sessionIds: string[]; warnings: string[] };
  billing: BillingInfo | null;
  rates: { asOf: string };
  runs: RunReport[];
}

export interface BillingInfo {
  /** Who pays, e.g. "Anthropic subscription" or "Team API key". */
  billedTo: string;
  /** e.g. "Local" or "GitHub Actions". */
  executionType?: string;
}

export interface GroupingOptions {
  /** Attribute that identifies a run. Falls back to session.id. */
  runKey?: string;
  /** Attribute that names a stage within a run. Falls back to fallbackStage. */
  stageKey?: string;
  fallbackStage?: string;
  /** Preferred stage order; unlisted stages follow in start order. */
  stageOrder?: string[];
}

export interface BuildOptions extends GroupingOptions {
  rates: RateTable;
  title?: string;
  billing?: BillingInfo;
  now?: Date;
}

const DEFAULT_RUN_KEY = "pr.run";
const DEFAULT_STAGE_KEY = "pr.stage";

function emptyTokens(): TokenSplit & { total: number } {
  return { input: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, total: 0 };
}

function addTokens(into: TokenSplit & { total: number }, t: TokenSplit): void {
  into.input += t.input;
  into.cacheWrite += t.cacheWrite;
  into.cacheWrite5m += t.cacheWrite5m;
  into.cacheWrite1h += t.cacheWrite1h;
  into.cacheRead += t.cacheRead;
  into.output += t.output;
  into.total += t.input + t.cacheWrite + t.cacheRead + t.output;
}

function sumNullable(values: Array<number | null>, allRequired: boolean): number | null {
  let total = 0;
  let any = false;
  for (const v of values) {
    if (v === null) {
      if (allRequired) return null;
      continue;
    }
    total += v;
    any = true;
  }
  return any ? total : null;
}

/**
 * Claude Code's own housekeeping requests, which are not agent turns. Events
 * name the subsystem that made the request; "auxiliary" is the grouped value.
 */
const AUXILIARY_SOURCES = new Set(["auxiliary", "generate_session_title", "compact"]);

function isAuxiliary(e: ModelRequestEvent): boolean {
  return e.querySource !== null && AUXILIARY_SOURCES.has(e.querySource);
}

function startOf(e: TelemetryEvent): number {
  return e.timeMs - (e.durationMs ?? 0);
}

/** Active time: for each session, first event start to last event end, summed. */
function activeDuration(events: TelemetryEvent[]): number {
  const spans = new Map<string, [number, number]>();
  for (const e of events) {
    const span = spans.get(e.sessionId);
    const s = startOf(e);
    if (!span) spans.set(e.sessionId, [s, e.timeMs]);
    else spans.set(e.sessionId, [Math.min(span[0], s), Math.max(span[1], e.timeMs)]);
  }
  let total = 0;
  for (const [s, e] of spans.values()) total += Math.max(0, e - s);
  return total;
}

function totalsFor(events: TelemetryEvent[], rates: RateTable): Totals {
  const tokens = emptyTokens();
  const reported: Array<number | null> = [];
  const estimated: Array<number | null> = [];
  let turns = 0;
  let toolCalls = 0;
  let failedToolCalls = 0;
  for (const e of events) {
    if (e.kind === "model_request") {
      addTokens(tokens, e.tokens);
      reported.push(e.reportedCostUsd);
      estimated.push(estimateCost(rates, e.model, e.tokens));
      if (!isAuxiliary(e)) turns += 1;
    } else {
      toolCalls += 1;
      if (!e.success) failedToolCalls += 1;
    }
  }
  return {
    tokens,
    reportedCostUsd: sumNullable(reported, false),
    estCostUsd: sumNullable(estimated, true),
    turns,
    toolCalls,
    failedToolCalls,
    durationMs: activeDuration(events),
  };
}

function sumTotals(parts: Totals[]): Totals {
  const tokens = emptyTokens();
  for (const p of parts) addTokens(tokens, p.tokens);
  return {
    tokens,
    reportedCostUsd: sumNullable(parts.map((p) => p.reportedCostUsd), false),
    estCostUsd: sumNullable(parts.map((p) => p.estCostUsd), true),
    turns: parts.reduce((n, p) => n + p.turns, 0),
    toolCalls: parts.reduce((n, p) => n + p.toolCalls, 0),
    failedToolCalls: parts.reduce((n, p) => n + p.failedToolCalls, 0),
    durationMs: parts.reduce((n, p) => n + p.durationMs, 0),
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function buildStage(name: string, events: TelemetryEvent[], rates: RateTable): StageReport {
  const requests = events.filter((e): e is ModelRequestEvent => e.kind === "model_request");
  const outputByModel = new Map<string, number>();
  let peak = 0;
  for (const r of requests) {
    if (r.model) outputByModel.set(r.model, (outputByModel.get(r.model) ?? 0) + r.tokens.output);
    peak = Math.max(peak, r.tokens.input + r.tokens.cacheRead + r.tokens.cacheWrite);
  }
  const models = [...outputByModel.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
  const primaryModel = models[0] ?? null;
  return {
    name,
    harness: events[0]?.harness ?? "unknown",
    primaryModel,
    models,
    sessionIds: [...new Set(events.map((e) => e.sessionId))],
    peakContextTokens: peak,
    contextWindow: resolveRate(rates, primaryModel)?.rate.contextWindow ?? null,
    startedAt: iso(Math.min(...events.map(startOf))),
    endedAt: iso(Math.max(...events.map((e) => e.timeMs))),
    ...totalsFor(events, rates),
  };
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(item);
  }
  return map;
}

export function buildReport(selection: Selection, selector: Selector, options: BuildOptions): Report {
  const runKey = options.runKey ?? DEFAULT_RUN_KEY;
  const stageKey = options.stageKey ?? DEFAULT_STAGE_KEY;
  const fallbackStage = options.fallbackStage ?? "Session";
  const order = options.stageOrder ?? [];

  const runId = (e: TelemetryEvent) => e.attributes[runKey] ?? e.sessionId;
  const stageName = (e: TelemetryEvent) => e.attributes[stageKey] ?? fallbackStage;

  const runs: RunReport[] = [];
  for (const [id, events] of groupBy(selection.events, runId)) {
    const stages = [...groupBy(events, stageName)].map(([name, evs]) => buildStage(name, evs, options.rates));
    stages.sort((a, b) => {
      const ia = order.indexOf(a.name);
      const ib = order.indexOf(b.name);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib);
      return a.startedAt.localeCompare(b.startedAt);
    });
    runs.push({
      id,
      startedAt: stages.map((s) => s.startedAt).sort()[0]!,
      endedAt: stages.map((s) => s.endedAt).sort().at(-1)!,
      stages,
      ...sumTotals(stages),
    });
  }
  runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: (options.now ?? new Date()).toISOString(),
    title: options.title ?? null,
    selector,
    attribution: { methods: selection.methods, sessionIds: selection.sessionIds, warnings: selection.warnings },
    billing: options.billing ?? null,
    rates: { asOf: options.rates.asOf },
    runs,
    ...sumTotals(runs),
  };
}
