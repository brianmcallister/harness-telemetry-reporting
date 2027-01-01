#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { adapters, normalize } from "./harness/index.js";
import { injectIntoPullRequest, pullRequestCommits, type GitHubTarget } from "./inject.js";
import { readOtlpInputs } from "./otlp.js";
import { defaultRates, mergeRates } from "./rates.js";
import { buildReport, type Report } from "./report.js";
import { renderMarkdown } from "./render/markdown.js";
import { selectEvents, type Selector } from "./select.js";

const HELP = `harness-telemetry: build pull request reports from existing agent telemetry

Usage:
  harness-telemetry report --input <path>... [selection] [output]
  harness-telemetry render --report <report.json> [output]

Input:
  --input, -i <path>      OTLP/JSON log export file or directory (repeatable)
  --config, -c <path>     Config file (default: none)

Selection (combine freely; all must match):
  --where <key=value>     Match a telemetry attribute (repeatable)
  --workflow-run <id>     Match a Claude Code Workflow tool run (wf_...),
                          not a GitHub Actions run
  --session <id>          Match a session id (repeatable)
  --commits <sha,...>     Include whole sessions that made these commits
  --pr <owner/repo#n>     Pull request to inject into; with --commits-from-pr,
                          its commits drive attribution

  --commits-from-pr       Fetch commit SHAs from --pr (needs GITHUB_TOKEN)

Output:
  --json-out <path>       Write the structured report as JSON
  --markdown-out <path>   Write the markdown section
  --inject                Insert or replace the section in the --pr body
                          (needs GITHUB_TOKEN)
  --title <text>          Section heading
  --allow-empty           Write output even when nothing matched (otherwise
                          exit with status 2 and write nothing)

With no output flags, the markdown is printed to stdout.
`;

function parsePr(value: string): { owner: string; repo: string; pullNumber: number } {
  const m = /^([^/\s]+)\/([^#\s]+)#(\d+)$/.exec(value);
  if (!m) throw new Error(`--pr must look like owner/repo#123, got "${value}"`);
  return { owner: m[1]!, repo: m[2]!, pullNumber: Number(m[3]) };
}

function parseWhere(values: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of values) {
    const i = v.indexOf("=");
    if (i <= 0) throw new Error(`--where must look like key=value, got "${v}"`);
    out[v.slice(0, i)] = v.slice(i + 1);
  }
  return out;
}

function githubTarget(pr: string): GitHubTarget {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN (or GH_TOKEN) is required for --inject and --commits-from-pr");
  return { ...parsePr(pr), token, apiUrl: process.env.GITHUB_API_URL };
}

async function emit(report: Report, markdown: string, values: Record<string, unknown>): Promise<void> {
  const jsonOut = values["json-out"] as string | undefined;
  const mdOut = values["markdown-out"] as string | undefined;
  if (jsonOut) await writeFile(jsonOut, JSON.stringify(report, null, 2) + "\n");
  if (mdOut) await writeFile(mdOut, markdown);
  if (values.inject) {
    if (!values.pr) throw new Error("--inject needs --pr");
    await injectIntoPullRequest(githubTarget(values.pr as string), markdown);
    process.stderr.write(`Updated ${values.pr as string}\n`);
  }
  if (!jsonOut && !mdOut && !values.inject) process.stdout.write(markdown);
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      input: { type: "string", short: "i", multiple: true },
      config: { type: "string", short: "c" },
      where: { type: "string", multiple: true },
      "workflow-run": { type: "string" },
      session: { type: "string", multiple: true },
      commits: { type: "string" },
      pr: { type: "string" },
      "commits-from-pr": { type: "boolean" },
      report: { type: "string" },
      "json-out": { type: "string" },
      "markdown-out": { type: "string" },
      inject: { type: "boolean" },
      title: { type: "string" },
      "allow-empty": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  const command = positionals[0];
  if (values.help || !command) {
    process.stdout.write(HELP);
    return;
  }

  const config = await loadConfig(values.config);
  const harnessNames = Object.fromEntries(adapters.map((a) => [a.id, a.displayName]));
  const heading = values.title ?? config.heading;

  if (command === "render") {
    if (!values.report) throw new Error("render needs --report <report.json>");
    const report = JSON.parse(await readFile(values.report, "utf8")) as Report;
    await emit(report, renderMarkdown(report, { heading, harnessNames }), values);
    return;
  }

  if (command !== "report") throw new Error(`Unknown command "${command}". Run with --help.`);
  if (!values.input?.length) throw new Error("report needs at least one --input");

  let commits = values.commits ? values.commits.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
  if (values["commits-from-pr"]) {
    if (!values.pr) throw new Error("--commits-from-pr needs --pr");
    commits = [...(commits ?? []), ...(await pullRequestCommits(githubTarget(values.pr)))];
  }

  const selector: Selector = {
    where: { ...(config.where ?? {}), ...parseWhere(values.where ?? []) },
    workflowRunId: values["workflow-run"],
    sessions: values.session,
    commits,
  };

  const events = normalize(await readOtlpInputs(values.input));
  const selection = selectEvents(events, selector);
  const report = buildReport(selection, selector, {
    rates: mergeRates(defaultRates, config.rates),
    title: heading,
    billing: config.billing,
    runKey: config.runKey,
    stageKey: config.stageKey,
    fallbackStage: config.fallbackStage,
    stageOrder: config.stageOrder,
  });
  for (const w of selection.warnings) process.stderr.write(`warning: ${w}\n`);
  if (selection.events.length === 0 && !values["allow-empty"]) {
    process.stderr.write("harness-telemetry: nothing matched; no output written (use --allow-empty to override)\n");
    process.exitCode = 2;
    return;
  }
  await emit(report, renderMarkdown(report, { heading, harnessNames }), values);
}

main(process.argv.slice(2)).catch((err: Error) => {
  process.stderr.write(`harness-telemetry: ${err.message}\n`);
  process.exit(1);
});
