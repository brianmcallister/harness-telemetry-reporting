/**
 * Normalized telemetry types. Harness adapters turn raw records into these,
 * and everything downstream (selection, aggregation, rendering) works only
 * with them, so adding a harness never touches the report code.
 */

export type Attributes = Record<string, string>;

/** One OTLP log record, flattened: resource attributes merged under record attributes. */
export interface RawLogRecord {
  /** Event time in milliseconds since the epoch. */
  timeMs: number;
  /** Event name without any harness prefix, e.g. "api_request". */
  name: string;
  attributes: Attributes;
}

export interface TokenSplit {
  /** Uncached input tokens. */
  input: number;
  cacheWrite: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
}

export interface ModelRequestEvent {
  kind: "model_request";
  harness: string;
  timeMs: number;
  durationMs: number | null;
  sessionId: string;
  model: string | null;
  tokens: TokenSplit;
  /** Cost as reported by the harness itself, if it reports one. */
  reportedCostUsd: number | null;
  /** e.g. sdk, repl_main_thread, agent:builtin:general-purpose, generate_session_title. */
  querySource: string | null;
  attributes: Attributes;
}

export interface ToolCallEvent {
  kind: "tool_call";
  harness: string;
  timeMs: number;
  durationMs: number | null;
  sessionId: string;
  toolName: string;
  success: boolean;
  /** Set when the tool call created a git commit and the harness reports it. */
  commitSha: string | null;
  branch: string | null;
  attributes: Attributes;
}

export type TelemetryEvent = ModelRequestEvent | ToolCallEvent;

export interface HarnessAdapter {
  /** Stable id, e.g. "claude-code". */
  id: string;
  /** Display name for reports, e.g. "Claude Code". */
  displayName: string;
  /** Return true if this adapter understands the record. */
  matches(record: RawLogRecord): boolean;
  /** Convert a record, or return null for records the report does not use. */
  normalize(record: RawLogRecord): TelemetryEvent | null;
}
