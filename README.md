# harness-telemetry-reporting

Turn the telemetry your coding agents already emit into a cost and usage report for each pull request. The report goes into the pull request body as markdown and is also written as structured JSON for later analysis.

This project does not collect, store or ship telemetry. If your team runs Claude Code with OpenTelemetry turned on, the data this tool needs already exists. You point the tool at it, tell it which pull request you care about, and it builds the report.

```
## Run telemetry

Produced this pull request over 1 run. 120 tokens in and 45k out. 124 model turns.
19m 28s across the stage sessions. The harness reported $2.68. About $2.68 at
API-equivalent rates.

| Stage       | Model           | Peak context        | Cost  | Est. cost | Cache read | Turns | Tools |
| Analyzer    | claude-sonnet-5 | 79.6k / 1M (8.0%)   | $0.39 | $0.39     | 652.4k     | 15    | 14    |
| Planner     | claude-sonnet-5 | 102.9k / 1M (10.3%) | $0.76 | $0.76     | 1.59M      | 28    | 27    |
...
```

The full output, with every column and footnote, is what `npm run example` prints.

## How it works

1. **Read.** The tool reads OTLP/JSON log exports, the format the OpenTelemetry Collector's file exporter writes.
2. **Normalize.** A harness adapter turns each record into a model request or a tool call. Claude Code is the only adapter today.
3. **Select.** A selector picks the events that belong to the pull request.
4. **Aggregate.** Events are grouped into runs and stages, then token splits, costs, turns, tool calls, peak context and active time are totaled.
5. **Render.** The report is written as markdown, as JSON, or both, and can be injected into the pull request body.

## Setting up telemetry

These are the settings a team needs on its Claude Code installations. They are best set in managed settings so every engineer gets them.

```sh
CLAUDE_CODE_ENABLE_TELEMETRY=1
OTEL_LOGS_EXPORTER=otlp
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_ENDPOINT=https://otel-collector.example.com
```

The report is built from events, not metrics. Only events carry a per-request token split, a session id and timestamps, so `OTEL_LOGS_EXPORTER` must be set. Metrics are not used.

Then have your collector write logs somewhere this tool can read them. If you already send telemetry to a backend, add a file exporter alongside it:

```yaml
exporters:
  file:
    path: /var/otel/claude-code.jsonl

service:
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [file, your-existing-exporter]
```

## Linking telemetry to a pull request

Claude Code's telemetry does not name a pull request, so the tool needs a way to tell which events belong to which one. There are three, and they can be combined.

### Resource attributes

This is the most precise option. Set custom attributes when you launch Claude Code, and they are attached to every event:

```sh
OTEL_RESOURCE_ATTRIBUTES="pr.issue=155,pr.run=20261027T155742Z,pr.stage=Planner" claude -p "..."
```

Then select on them with `--where pr.issue=155`. The tool groups runs by `pr.run` and stages by `pr.stage` by default, and both keys can be changed in the config file. This fits automated pipelines, where each stage is its own process.

In GitHub Actions, put the run id in `pr.run`, for example `pr.run=${{ github.run_id }}`. Claude Code does not report it on its own. Values must be percent-encoded, so a stage called "Plan Validator" is written `pr.stage=Plan%20Validator`.

### Claude Code workflow runs

Agents spawned by Claude Code's Workflow tool carry `workflow.run_id`, a value starting with `wf_`. Select one with `--workflow-run <id>`. This is not a GitHub Actions run id.

### Commits

This option needs no setup beyond one more variable:

```sh
OTEL_LOG_TOOL_DETAILS=1
```

With it, Claude Code reports the SHA of every commit it makes. The tool then includes every session that produced a commit on the pull request. Pass SHAs with `--commits`, or let the tool fetch them with `--pr owner/repo#123 --commits-from-pr`.

This is the right option for interactive work, but it is less exact. A session that also committed to another branch is included whole, and the report warns when that happens. Note that `OTEL_LOG_TOOL_DETAILS` also exports tool parameters such as shell commands, so check that fits your data policy.

## Installing

The package is not on npm yet. Install it from a pinned commit, which builds it on install:

```sh
npm install "git+https://github.com/brianmcallister/harness-telemetry-reporting.git#<commit>"
```

## Usage

```sh
npx harness-telemetry report \
  --input /var/otel \
  --config harness-telemetry.config.json \
  --where pr.issue=155 \
  --json-out report.json \
  --markdown-out report.md
```

To insert the section into a pull request body, add `--pr owner/repo#123 --inject` with `GITHUB_TOKEN` set. The section is wrapped in HTML comment markers, so later runs replace it in place and leave the rest of the body alone.

To re-render a saved JSON report, for example after changing the heading:

```sh
npx harness-telemetry render --report report.json
```

If nothing matches the selector, the tool writes nothing and exits with status 2, so a misconfigured job never posts an empty report. Pass `--allow-empty` to override this.

Run `harness-telemetry --help` for every option.

## Configuration

Every field is optional.

```json
{
  "heading": "Run telemetry",
  "runKey": "pr.run",
  "stageKey": "pr.stage",
  "fallbackStage": "Session",
  "stageOrder": ["Analyzer", "Planner", "Plan Validator", "Implementer", "Reviewer"],
  "where": { "vcs.repository.name": "engagement-planner" },
  "billing": {
    "executionType": "Local",
    "billedTo": "Operator's Anthropic subscription"
  },
  "rates": {
    "asOf": "2026-12-01",
    "models": {
      "my-proxy-model": {
        "input": 3, "output": 15, "cacheWrite5m": 3.75, "cacheWrite1h": 6,
        "cacheRead": 0.3, "contextWindow": 200000
      }
    }
  }
}
```

Telemetry does not say who pays for a session, so the billing line comes from config.

## What the numbers mean

| Field | Source |
| :--- | :--- |
| Tokens in | `input_tokens` on `api_request`, which already excludes cache tokens |
| Cache write, cache read, tokens out | `cache_creation_tokens`, `cache_read_tokens`, `output_tokens` |
| Cost | Sum of the `cost_usd` Claude Code reports for each request |
| Est. cost | The token split priced with the built-in rate table, in USD per million tokens. Cache writes are priced by TTL when the 5-minute and 1-hour split is reported |
| Turns | Model requests, including subagents, excluding session titles and context compaction |
| Tools | `tool_result` events, with failures counted separately |
| Peak context | The largest single prompt in the stage: input plus cache read plus cache write |
| Time | For each session, first request start to last event, summed across sessions |

The JSON output is described by [`schema/report.schema.json`](schema/report.schema.json).

## Library use

Everything the CLI does is exported:

```ts
import { readOtlpInputs, normalize, selectEvents, buildReport, renderMarkdown, defaultRates } from "harness-telemetry-reporting";

const events = normalize(await readOtlpInputs(["/var/otel"]));
const selector = { where: { "pr.issue": "155" } };
const report = buildReport(selectEvents(events, selector), selector, { rates: defaultRates });
console.log(renderMarkdown(report));
```

## Adding a harness

Each harness is an adapter in `src/harness/` that implements `HarnessAdapter`. It decides which raw records it understands and turns them into `model_request` and `tool_call` events. Nothing downstream knows which harness produced an event. Copilot CLI and Codex are planned.

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
npm run example   # regenerate the example telemetry and print its report
```
