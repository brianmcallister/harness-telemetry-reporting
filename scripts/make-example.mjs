// Writes examples/pipeline.otlp.jsonl: a synthetic five-stage pipeline run in
// the OTLP/JSON shape Claude Code exports, for docs and manual testing.
import { writeFileSync } from "node:fs";

const kv = (o) =>
  Object.entries(o).map(([key, v]) => ({
    key,
    value: typeof v === "number" ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) },
  }));

// Deterministic pseudo-random numbers so the example is stable.
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

const stages = [
  ["Analyzer", 15, 14, 84_000, 5_800],
  ["Planner", 28, 27, 106_000, 18_200],
  ["Plan Validator", 25, 24, 91_000, 8_300],
  ["Implementer", 31, 30, 89_000, 6_500],
  ["Reviewer", 25, 24, 62_000, 6_200],
];

let t = Date.parse("2026-10-27T15:57:42Z");
const lines = [];
for (const [stage, turns, tools, peak, outTotal] of stages) {
  const session = `${stage.toLowerCase().replace(/ /g, "-")}-0001`;
  const records = [];
  let context = 18_000;
  for (let i = 0; i < turns; i++) {
    const growth = Math.round((peak - 18_000) / turns);
    const cw = i === 0 ? context : growth;
    const cr = i === 0 ? 0 : context;
    context += i === 0 ? 0 : growth;
    const ms = 4000 + Math.round(rand() * 8000);
    t += ms;
    const out = Math.round(outTotal / turns);
    const cost = (2 * (i % 3) + 2.5 * cw + 0.2 * cr + 10 * out) / 1e6;
    records.push({
      t,
      name: "api_request",
      attrs: { "session.id": session, model: "claude-sonnet-5", input_tokens: i % 3, cache_creation_tokens: cw, cache_read_tokens: cr, output_tokens: out, cost_usd: Number(cost.toFixed(6)), duration_ms: ms, query_source: "main" },
    });
    if (i < tools) {
      t += 300 + Math.round(rand() * 3000);
      const commit = stage === "Implementer" && i === tools - 1;
      records.push({
        t,
        name: "tool_result",
        attrs: {
          "session.id": session,
          tool_name: commit ? "Bash" : ["Read", "Grep", "Bash", "Edit"][i % 4],
          success: "true",
          duration_ms: 250,
          ...(commit ? { "vcs.ref.head.revision": "54d94367c0ffee1234567890abcdef0123456789", "vcs.ref.head.name": "issue-155" } : {}),
        },
      });
    }
  }
  lines.push(
    JSON.stringify({
      resourceLogs: [
        {
          resource: { attributes: kv({ "service.name": "claude-code", "pr.issue": "155", "pr.run": "20261027T155742Z", "pr.stage": stage }) },
          scopeLogs: [
            {
              scope: { name: "com.anthropic.claude_code.events" },
              logRecords: records.map((r) => ({
                timeUnixNano: String(BigInt(r.t) * 1_000_000n),
                body: { stringValue: `claude_code.${r.name}` },
                attributes: kv({ "event.name": r.name, "event.timestamp": new Date(r.t).toISOString(), ...r.attrs }),
              })),
            },
          ],
        },
      ],
    }),
  );
  t += 20_000;
}
writeFileSync(new URL("../examples/pipeline.otlp.jsonl", import.meta.url), lines.join("\n") + "\n");
