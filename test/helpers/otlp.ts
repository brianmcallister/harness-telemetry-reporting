/** Builds OTLP/JSON log exports shaped like Claude Code's, for tests and examples. */

type Value = string | number | boolean;

function kv(attrs: Record<string, Value>) {
  return Object.entries(attrs).map(([key, v]) => ({
    key,
    value:
      typeof v === "number"
        ? Number.isInteger(v)
          ? { intValue: String(v) }
          : { doubleValue: v }
        : typeof v === "boolean"
          ? { boolValue: v }
          : { stringValue: v },
  }));
}

export interface FixtureEvent {
  name: string;
  timeMs: number;
  attrs: Record<string, Value>;
}

export function exportLine(resource: Record<string, Value>, events: FixtureEvent[]): string {
  return JSON.stringify({
    resourceLogs: [
      {
        resource: { attributes: kv({ "service.name": "claude-code", ...resource }) },
        scopeLogs: [
          {
            scope: { name: "com.anthropic.claude_code.events" },
            logRecords: events.map((e) => ({
              timeUnixNano: String(BigInt(e.timeMs) * 1_000_000n),
              body: { stringValue: `claude_code.${e.name}` },
              attributes: kv({
                "event.name": e.name,
                "event.timestamp": new Date(e.timeMs).toISOString(),
                ...e.attrs,
              }),
            })),
          },
        ],
      },
    ],
  });
}

export function apiRequest(
  timeMs: number,
  session: string,
  t: { model?: string; in: number; cw: number; cr: number; out: number; cost?: number; ms?: number; source?: string },
): FixtureEvent {
  return {
    name: "api_request",
    timeMs,
    attrs: {
      "session.id": session,
      model: t.model ?? "claude-sonnet-5",
      input_tokens: t.in,
      cache_creation_tokens: t.cw,
      cache_read_tokens: t.cr,
      output_tokens: t.out,
      duration_ms: t.ms ?? 1000,
      query_source: t.source ?? "main",
      ...(t.cost !== undefined ? { cost_usd: t.cost } : {}),
    },
  };
}

export function toolResult(
  timeMs: number,
  session: string,
  tool: string,
  opts: { success?: boolean; commit?: string; branch?: string } = {},
): FixtureEvent {
  return {
    name: "tool_result",
    timeMs,
    attrs: {
      "session.id": session,
      tool_name: tool,
      success: String(opts.success ?? true),
      duration_ms: 200,
      ...(opts.commit ? { "vcs.ref.head.revision": opts.commit } : {}),
      ...(opts.branch ? { "vcs.ref.head.name": opts.branch } : {}),
    },
  };
}
