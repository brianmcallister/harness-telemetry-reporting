import type { Report, RunReport, Totals } from "../report.js";
import { formatContext, formatDuration, formatTokens, formatUsd, pluralize } from "./format.js";

export interface MarkdownOptions {
  /** Heading level for the section title. Default 2. */
  headingLevel?: number;
  /** Section title. Default "Run telemetry". */
  heading?: string;
  /** Harness display names by id, for table cells. */
  harnessNames?: Record<string, string>;
}

const NOTE = {
  reported: "¹",
  est: "²",
  input: "³",
  total: "⁴",
};

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function table(header: string[], rows: string[][], align: Array<"l" | "r">): string {
  const sep = align.map((a) => (a === "r" ? "---:" : ":---"));
  return [header, sep, ...rows].map((r) => `| ${r.map(cell).join(" | ")} |`).join("\n");
}

function summary(report: Report): string {
  const runs = pluralize(report.runs.length, "run");
  const parts = [
    `Produced this pull request over ${runs}.`,
    `${formatTokens(report.tokens.input)} tokens in and ${formatTokens(report.tokens.output)} out.`,
    `${pluralize(report.turns, "model turn")}.`,
    `${formatDuration(report.durationMs)} across the stage sessions.`,
  ];
  if (report.reportedCostUsd !== null) {
    parts.push(`The harness reported ${formatUsd(report.reportedCostUsd)}.`);
  }
  if (report.estCostUsd !== null) {
    parts.push(`About ${formatUsd(report.estCostUsd)} at API-equivalent rates.`);
  }
  return parts.join(" ");
}

function costColumns(t: Totals): string[] {
  return [formatUsd(t.reportedCostUsd), formatUsd(t.estCostUsd)];
}

function runsTable(report: Report): string {
  const rows = report.runs.map((run, i) => [
    String(i + 1),
    run.startedAt.replace("T", " ").slice(0, 16) + " UTC",
    ...costColumns(run),
    formatTokens(run.tokens.input),
    formatTokens(run.tokens.output),
    formatTokens(run.tokens.total),
    formatDuration(run.durationMs),
  ]);
  if (report.runs.length > 1) {
    rows.push([
      "",
      "**Total**",
      ...costColumns(report).map((c) => (c ? `**${c}**` : "")),
      `**${formatTokens(report.tokens.input)}**`,
      `**${formatTokens(report.tokens.output)}**`,
      `**${formatTokens(report.tokens.total)}**`,
      `**${formatDuration(report.durationMs)}**`,
    ]);
  }
  return table(
    ["Run", "Started", `Cost${NOTE.reported}`, `Est. cost${NOTE.est}`, `Tokens in${NOTE.input}`, "Tokens out", `Tokens total${NOTE.total}`, "Stage time"],
    rows,
    ["r", "l", "r", "r", "r", "r", "r", "r"],
  );
}

function stagesTable(run: RunReport, harnessNames: Record<string, string>): string {
  const rows = run.stages.map((s) => {
    const extra = s.models.length > 1 ? ` +${s.models.length - 1}` : "";
    return [
      s.name,
      harnessNames[s.harness] ?? s.harness,
      `${s.primaryModel ?? "unknown"}${extra}`,
      formatContext(s.peakContextTokens, s.contextWindow),
      ...costColumns(s),
      formatTokens(s.tokens.input),
      formatTokens(s.tokens.cacheWrite),
      formatTokens(s.tokens.cacheRead),
      formatTokens(s.tokens.output),
      formatTokens(s.tokens.total),
      String(s.turns),
      s.failedToolCalls > 0 ? `${s.toolCalls} (${s.failedToolCalls} failed)` : String(s.toolCalls),
      formatDuration(s.durationMs),
    ];
  });
  return table(
    ["Stage", "Harness", "Model", "Peak context", `Cost${NOTE.reported}`, `Est. cost${NOTE.est}`, `Tokens in${NOTE.input}`, "Cache write", "Cache read", "Tokens out", `Total${NOTE.total}`, "Turns", "Tools", "Time"],
    rows,
    ["l", "l", "l", "r", "r", "r", "r", "r", "r", "r", "r", "r", "r", "r"],
  );
}

function footnotes(report: Report): string {
  return [
    `<sub>${NOTE.reported} Cost as reported by the harness's own telemetry; blank when it reports none.</sub>`,
    `<sub>${NOTE.est} API-equivalent estimate from the token split and a fixed per-model rate table (rates as of ${report.rates.asOf}); not a charge, and blank wherever a model has no known rate.</sub>`,
    `<sub>${NOTE.input} Uncached input tokens.</sub>`,
    `<sub>${NOTE.total} Uncached input plus cache write plus cache read plus output.</sub>`,
  ].join("<br>\n");
}

function attributionNote(report: Report): string {
  const labels: Record<string, string> = {
    attributes: "telemetry attributes",
    "workflow-run": "the Claude Code workflow run",
    sessions: "explicit session ids",
    commits: "the commits on this pull request",
    all: "all supplied telemetry",
  };
  const how = report.attribution.methods.map((m) => labels[m] ?? m).join(" and ");
  const sessions = pluralize(report.attribution.sessionIds.length, "session");
  return `Attributed to this pull request by ${how}, covering ${sessions}.`;
}

export function renderMarkdown(report: Report, options: MarkdownOptions = {}): string {
  const h = "#".repeat(options.headingLevel ?? 2);
  const names = options.harnessNames ?? {};
  const out: string[] = [`${h} ${options.heading ?? report.title ?? "Run telemetry"}`, "", summary(report), ""];

  if (report.billing) {
    const harnesses = [...new Set(report.runs.flatMap((r) => r.stages.map((s) => names[s.harness] ?? s.harness)))];
    out.push(
      table(
        ["Execution", "Harness", "Billed to"],
        [[report.billing.executionType ?? "", harnesses.join(", "), report.billing.billedTo]],
        ["l", "l", "l"],
      ),
      "",
    );
  }

  if (report.runs.length > 0) {
    out.push(`${h}# Every run`, "", runsTable(report), "");
    report.runs.forEach((run, i) => {
      out.push(`${h}# Run ${i + 1} of ${report.runs.length}: \`${run.id}\`, by stage`, "", stagesTable(run, names), "");
    });
  }

  out.push(attributionNote(report), "");
  for (const w of report.attribution.warnings) out.push(`> [!WARNING]\n> ${w}`, "");
  out.push(footnotes(report));
  return out.join("\n").trimEnd() + "\n";
}
