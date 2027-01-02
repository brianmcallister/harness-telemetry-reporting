import { describe, expect, it } from "vitest";
import { normalize } from "../src/harness/index.js";
import { parseOtlpText } from "../src/otlp.js";
import { defaultRates } from "../src/rates.js";
import { buildReport } from "../src/report.js";
import { selectEvents } from "../src/select.js";
import { renderMarkdown } from "../src/render/markdown.js";
import { upsertSection, START_MARKER, END_MARKER } from "../src/inject.js";
import { formatDuration, formatTokens } from "../src/render/format.js";
import { apiRequest, exportLine, toolResult } from "./helpers/otlp.js";

const T0 = Date.parse("2026-10-27T15:57:42Z");

function pipelineTelemetry(): string {
  const run = { "pr.issue": "155", "pr.run": "run-a" };
  return [
    exportLine({ ...run, "pr.stage": "Planner" }, [
      apiRequest(T0 + 120_000, "plan", { in: 48, cw: 81_200, cr: 2_100_000, out: 18_200, cost: 0.88, ms: 60_000 }),
      toolResult(T0 + 130_000, "plan", "Read"),
    ]),
    exportLine({ ...run, "pr.stage": "Analyzer" }, [
      apiRequest(T0 + 10_000, "analyze", { in: 22, cw: 83_600, cr: 759_100, out: 5_800, cost: 0.42, ms: 10_000 }),
      apiRequest(T0 + 11_000, "analyze", { model: "claude-haiku-5-5", in: 500, cw: 0, cr: 0, out: 20, cost: 0.0001, source: "auxiliary" }),
      toolResult(T0 + 50_000, "analyze", "Grep"),
      toolResult(T0 + 60_000, "analyze", "Bash", { success: false }),
    ]),
    exportLine({ ...run, "pr.stage": "Implementer" }, [
      apiRequest(T0 + 300_000, "impl", { in: 40, cw: 64_300, cr: 1_580_000, out: 6_500, cost: 0.54 }),
      toolResult(T0 + 310_000, "impl", "Bash", { commit: "1111111aaaaaaa", branch: "issue-155" }),
    ]),
    exportLine({ "pr.issue": "999", "pr.run": "run-b", "pr.stage": "Planner" }, [
      apiRequest(T0, "other", { in: 1, cw: 1, cr: 1, out: 1 }),
      toolResult(T0 + 1000, "other", "Bash", { commit: "2222222bbbbbbb" }),
    ]),
  ].join("\n");
}

const events = normalize(parseOtlpText(pipelineTelemetry()));

describe("selectEvents", () => {
  it("selects by attribute", () => {
    const s = selectEvents(events, { where: { "pr.issue": "155" } });
    expect(s.sessionIds.sort()).toEqual(["analyze", "impl", "plan"]);
    expect(s.methods).toEqual(["attributes"]);
  });

  it("selects whole sessions by commit, with abbreviated SHAs", () => {
    const s = selectEvents(events, { commits: ["1111111"] });
    expect(s.sessionIds).toEqual(["impl"]);
    expect(s.events).toHaveLength(2);
  });

  it("warns when a matched session also made other commits", () => {
    const extra = normalize(parseOtlpText(exportLine({}, [toolResult(T0 + 400_000, "impl", "Bash", { commit: "3333333ccccccc" })])));
    const s = selectEvents([...events, ...extra], { commits: ["1111111"] });
    expect(s.warnings.join(" ")).toMatch(/3333333/);
  });

  it("warns when there are no commit events at all", () => {
    const noCommits = events.filter((e) => e.kind !== "tool_call" || !e.commitSha);
    expect(selectEvents(noCommits, { commits: ["abc1234"] }).warnings.join(" ")).toMatch(/OTEL_LOG_TOOL_DETAILS/);
  });
});

describe("buildReport", () => {
  const selector = { where: { "pr.issue": "155" } };
  const report = buildReport(selectEvents(events, selector), selector, {
    rates: defaultRates,
    stageOrder: ["Analyzer", "Planner", "Plan Validator", "Implementer"],
    now: new Date(T0),
  });

  it("groups into runs and ordered stages", () => {
    expect(report.runs).toHaveLength(1);
    expect(report.runs[0]!.id).toBe("run-a");
    expect(report.runs[0]!.stages.map((s) => s.name)).toEqual(["Analyzer", "Planner", "Implementer"]);
  });

  it("computes stage figures", () => {
    const analyzer = report.runs[0]!.stages[0]!;
    expect(analyzer.primaryModel).toBe("claude-sonnet-5");
    expect(analyzer.models).toEqual(["claude-sonnet-5", "claude-haiku-5-5"]);
    expect(analyzer.turns).toBe(1); // the auxiliary request is not a turn
    expect(analyzer.toolCalls).toBe(2);
    expect(analyzer.failedToolCalls).toBe(1);
    expect(analyzer.peakContextTokens).toBe(22 + 83_600 + 759_100);
    expect(analyzer.contextWindow).toBe(1_000_000);
    // First request started at T0 (10s duration ending at T0+10s); last event at T0+60s.
    expect(analyzer.durationMs).toBe(60_000);
    expect(analyzer.reportedCostUsd).toBeCloseTo(0.4201);
  });

  it("totals across stages", () => {
    expect(report.tokens.input).toBe(22 + 500 + 48 + 40);
    expect(report.turns).toBe(3);
    expect(report.reportedCostUsd).toBeCloseTo(0.88 + 0.42 + 0.0001 + 0.54);
    expect(report.estCostUsd).not.toBeNull();
  });

  it("renders markdown", () => {
    const md = renderMarkdown(report, { harnessNames: { "claude-code": "Claude Code" } });
    expect(md).toContain("## Run telemetry");
    expect(md).toContain("Produced this pull request over 1 run.");
    expect(md).toContain("| Analyzer | Claude Code | claude-sonnet-5 +1 | 842.7k / 1M (84.3%) |");
    expect(md).toContain("2 (1 failed)");
    expect(md).toContain("Attributed to this pull request by telemetry attributes, covering 3 sessions.");
  });
});

describe("turns", () => {
  it("counts main and subagent requests but not housekeeping", () => {
    const t = { in: 1, cw: 1, cr: 1, out: 1 };
    const sources = ["sdk", "repl_main_thread", "agent:builtin:general-purpose", "generate_session_title", "compact", "auxiliary"];
    const evs = normalize(parseOtlpText(exportLine({}, sources.map((source, i) => apiRequest(T0 + i, "s1", { ...t, source })))));
    const report = buildReport(selectEvents(evs, {}), {}, { rates: defaultRates });
    expect(report.turns).toBe(3);
    expect(report.tokens.input).toBe(6);
  });
});

describe("run grouping", () => {
  it("does not split a run by Claude Code's Workflow tool id", () => {
    const evs = normalize(
      parseOtlpText(
        exportLine({}, [
          apiRequest(T0, "s1", { in: 1, cw: 1, cr: 1, out: 1 }),
          { ...apiRequest(T0 + 1000, "s1", { in: 1, cw: 1, cr: 1, out: 1 }), attrs: { ...apiRequest(T0, "s1", { in: 1, cw: 1, cr: 1, out: 1 }).attrs, "workflow.run_id": "wf_1" } },
        ]),
      ),
    );
    const report = buildReport(selectEvents(evs, {}), {}, { rates: defaultRates });
    expect(report.runs.map((r) => r.id)).toEqual(["s1"]);
  });
});

describe("upsertSection", () => {
  it("appends, then replaces in place", () => {
    const once = upsertSection("Intro\n\nCloses #155", "## A");
    expect(once).toBe(`Intro\n\nCloses #155\n\n${START_MARKER}\n## A\n${END_MARKER}\n`);
    const twice = upsertSection(once.replace("Closes #155", "Closes #155\n\nMore"), "## B");
    expect(twice).toContain("## B");
    expect(twice).not.toContain("## A");
    expect(twice).toContain("More");
  });
});

describe("format", () => {
  it("formats tokens like the reference report", () => {
    expect([176, 44_900, 848_600, 999_999, 1_580_000, 2_200_000, 7_050_000].map(formatTokens)).toEqual([
      "176", "44.9k", "848.6k", "1M", "1.58M", "2.2M", "7.05M",
    ]);
  });

  it("formats durations", () => {
    expect([45_000, 756_000, 3_900_000].map(formatDuration)).toEqual(["45s", "12m 36s", "1h 5m"]);
  });
});
