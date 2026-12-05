import { describe, expect, it } from "vitest";
import { parseOtlpText } from "../src/otlp.js";
import { normalize } from "../src/harness/index.js";
import { apiRequest, exportLine, toolResult } from "./helpers/otlp.js";

describe("parseOtlpText", () => {
  const line = exportLine({ "pr.issue": "155" }, [apiRequest(1_700_000_000_000, "s1", { in: 10, cw: 20, cr: 30, out: 40 })]);

  it("reads JSON Lines and merges resource attributes under record attributes", () => {
    const records = parseOtlpText(`${line}\n${line}\n`);
    expect(records).toHaveLength(2);
    expect(records[0]!.name).toBe("api_request");
    expect(records[0]!.attributes["pr.issue"]).toBe("155");
    expect(records[0]!.attributes["service.name"]).toBe("claude-code");
    expect(records[0]!.timeMs).toBe(1_700_000_000_000);
  });

  it("reads a single JSON document", () => {
    expect(parseOtlpText(JSON.stringify(JSON.parse(line), null, 2))).toHaveLength(1);
  });

  it("reports the line number of bad JSON", () => {
    expect(() => parseOtlpText(`${line}\n{nope`)).toThrow(/Line 2/);
  });
});

describe("Claude Code adapter", () => {
  it("normalizes api_request and tool_result, dropping other events", () => {
    const text = exportLine({}, [
      apiRequest(1000, "s1", { in: 1, cw: 2, cr: 3, out: 4, cost: 0.5 }),
      toolResult(2000, "s1", "Bash", { success: false, commit: "abcdef1234567", branch: "feat" }),
      { name: "user_prompt", timeMs: 500, attrs: { "session.id": "s1", prompt_length: 10 } },
    ]);
    const events = normalize(parseOtlpText(text));
    expect(events.map((e) => e.kind)).toEqual(["model_request", "tool_call"]);
    const [req, tool] = events;
    expect(req).toMatchObject({ model: "claude-sonnet-5", reportedCostUsd: 0.5, tokens: { input: 1, cacheWrite: 2, cacheRead: 3, output: 4 } });
    expect(tool).toMatchObject({ toolName: "Bash", success: false, commitSha: "abcdef1234567", branch: "feat" });
  });

  it("ignores records from other services", () => {
    const text = exportLine({ "service.name": "something-else" }, [apiRequest(1000, "s1", { in: 1, cw: 0, cr: 0, out: 1 })]);
    expect(normalize(parseOtlpText(text))).toHaveLength(0);
  });
});
