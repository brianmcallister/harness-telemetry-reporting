import type { Attributes, HarnessAdapter, RawLogRecord, TelemetryEvent } from "../types.js";

/**
 * Claude Code OpenTelemetry events (see
 * https://code.claude.com/docs/en/monitoring-usage). Requires
 * CLAUDE_CODE_ENABLE_TELEMETRY=1 and OTEL_LOGS_EXPORTER set: the report is
 * built from events, not metrics, because only events carry a per-request
 * token split and a session id at full fidelity.
 */

function num(attrs: Attributes, key: string): number {
  const v = Number(attrs[key]);
  return Number.isFinite(v) ? v : 0;
}

function optNum(attrs: Attributes, key: string): number | null {
  if (attrs[key] === undefined || attrs[key] === "") return null;
  const v = Number(attrs[key]);
  return Number.isFinite(v) ? v : null;
}

function commitFromToolParameters(raw: string | undefined): { sha: string | null; branch: string | null } {
  if (!raw) return { sha: null, branch: null };
  try {
    const params = JSON.parse(raw) as Record<string, unknown>;
    return {
      sha: typeof params.git_commit_id === "string" ? params.git_commit_id : null,
      branch: typeof params.git_branch === "string" ? params.git_branch : null,
    };
  } catch {
    return { sha: null, branch: null };
  }
}

export const claudeCode: HarnessAdapter = {
  id: "claude-code",
  displayName: "Claude Code",

  matches(record: RawLogRecord): boolean {
    return (record.attributes["service.name"] ?? "").startsWith("claude-code");
  },

  normalize(record: RawLogRecord): TelemetryEvent | null {
    const a = record.attributes;
    const sessionId = a["session.id"] ?? "unknown-session";

    if (record.name === "api_request") {
      const cacheWrite = num(a, "cache_creation_tokens");
      let reportedCostUsd = optNum(a, "cost_usd");
      const micros = optNum(a, "cost_usd_micros");
      if (micros !== null) reportedCostUsd = micros / 1_000_000;
      const durationMs = optNum(a, "duration_ms");
      return {
        kind: "model_request",
        harness: "claude-code",
        // The event is emitted when the response finishes.
        timeMs: record.timeMs,
        durationMs,
        sessionId,
        model: a["model"] ?? null,
        tokens: {
          input: num(a, "input_tokens"),
          cacheWrite,
          cacheWrite5m: num(a, "cache_creation_5m_tokens"),
          cacheWrite1h: num(a, "cache_creation_1h_tokens"),
          cacheRead: num(a, "cache_read_tokens"),
          output: num(a, "output_tokens"),
        },
        reportedCostUsd,
        querySource: a["query_source"] ?? null,
        attributes: a,
      };
    }

    if (record.name === "tool_result") {
      const fromParams = commitFromToolParameters(a["tool_parameters"]);
      return {
        kind: "tool_call",
        harness: "claude-code",
        timeMs: record.timeMs,
        durationMs: optNum(a, "duration_ms"),
        sessionId,
        toolName: a["tool_name"] ?? "unknown",
        success: a["success"] !== "false",
        commitSha: a["vcs.ref.head.revision"] ?? fromParams.sha,
        branch: a["vcs.ref.head.name"] ?? fromParams.branch,
        attributes: a,
      };
    }

    return null;
  },
};
