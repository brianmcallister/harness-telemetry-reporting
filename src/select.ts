import type { TelemetryEvent } from "./types.js";

/**
 * Which telemetry belongs to the pull request. All given criteria must hold.
 *
 * - where: exact attribute matches, typically custom keys set through
 *   OTEL_RESOURCE_ATTRIBUTES (e.g. "pr.issue=155"). The most precise option.
 * - workflowRunId: the workflow.run_id attribute (prefixed "wf_") on
 *   agents spawned by Claude Code's Workflow tool. Not a GitHub Actions run id.
 * - sessions: explicit session ids.
 * - commits: SHAs on the pull request. Every session that produced one of
 *   these commits is included whole. Needs OTEL_LOG_TOOL_DETAILS=1.
 */
export interface Selector {
  where?: Record<string, string>;
  workflowRunId?: string;
  sessions?: string[];
  commits?: string[];
}

export type AttributionMethod = "attributes" | "workflow-run" | "sessions" | "commits" | "all";

export interface Selection {
  events: TelemetryEvent[];
  methods: AttributionMethod[];
  sessionIds: string[];
  warnings: string[];
}

function shaMatches(candidate: string, wanted: string[]): boolean {
  const c = candidate.toLowerCase();
  // Accept abbreviated SHAs on either side, with a floor to avoid accidents.
  return wanted.some((w) => {
    const x = w.toLowerCase();
    return Math.min(c.length, x.length) >= 7 && (c.startsWith(x) || x.startsWith(c));
  });
}

export function selectEvents(all: TelemetryEvent[], selector: Selector): Selection {
  const methods: AttributionMethod[] = [];
  const warnings: string[] = [];
  let events = all;

  if (selector.where && Object.keys(selector.where).length > 0) {
    methods.push("attributes");
    const where = selector.where;
    events = events.filter((e) => Object.entries(where).every(([k, v]) => e.attributes[k] === v));
  }

  if (selector.workflowRunId) {
    methods.push("workflow-run");
    events = events.filter((e) => e.attributes["workflow.run_id"] === selector.workflowRunId);
  }

  if (selector.sessions && selector.sessions.length > 0) {
    methods.push("sessions");
    const wanted = new Set(selector.sessions);
    events = events.filter((e) => wanted.has(e.sessionId));
  }

  if (selector.commits && selector.commits.length > 0) {
    methods.push("commits");
    const commits = selector.commits;
    const commitEvents = events.filter((e) => e.kind === "tool_call" && e.commitSha);
    const matched = new Set<string>();
    const foreign = new Map<string, Set<string>>();
    for (const e of commitEvents) {
      if (e.kind !== "tool_call" || !e.commitSha) continue;
      if (shaMatches(e.commitSha, commits)) matched.add(e.sessionId);
    }
    for (const e of commitEvents) {
      if (e.kind !== "tool_call" || !e.commitSha) continue;
      if (matched.has(e.sessionId) && !shaMatches(e.commitSha, commits)) {
        if (!foreign.has(e.sessionId)) foreign.set(e.sessionId, new Set());
        foreign.get(e.sessionId)!.add(e.commitSha.slice(0, 7));
      }
    }
    if (commitEvents.length === 0) {
      warnings.push(
        "No commit events were found. Commit attribution needs OTEL_LOG_TOOL_DETAILS=1 on the Claude Code sessions.",
      );
    }
    for (const [session, shas] of foreign) {
      warnings.push(
        `Session ${session.slice(0, 8)} also made commits that are not on this pull request (${[...shas].join(", ")}), so some of its usage may belong to other work.`,
      );
    }
    events = events.filter((e) => matched.has(e.sessionId));
  }

  if (methods.length === 0) methods.push("all");

  const sessionIds = [...new Set(events.map((e) => e.sessionId))];
  if (events.length === 0) warnings.push("No telemetry matched the selector.");
  return { events, methods, sessionIds, warnings };
}
