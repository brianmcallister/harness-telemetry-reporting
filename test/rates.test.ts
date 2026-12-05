import { describe, expect, it } from "vitest";
import { defaultRates, estimateCost, resolveRate } from "../src/rates.js";

const split = (input: number, cacheWrite: number, cacheRead: number, output: number) => ({
  input, cacheWrite, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead, output,
});

describe("estimateCost", () => {
  // Figures from a real pipeline run's report, estimated at Sonnet 5 rates.
  it("matches the Analyzer stage of the reference report ($0.42)", () => {
    expect(estimateCost(defaultRates, "claude-sonnet-5", split(22, 83_600, 759_100, 5_800))!.toFixed(2)).toBe("0.42");
  });

  it("matches the Planner stage of the reference report ($0.80) within a cent", () => {
    // The report's token figures are rounded for display, so allow a cent.
    const cost = estimateCost(defaultRates, "claude-sonnet-5", split(48, 81_200, 2_100_000, 18_200))!;
    expect(Math.abs(cost - 0.8)).toBeLessThan(0.01);
  });

  it("matches the whole reference run ($2.62)", () => {
    const total = estimateCost(defaultRates, "claude-sonnet-5", split(176, 333_600, 6_673_900, 45_000))!;
    expect(total.toFixed(2)).toBe("2.62");
  });

  it("prices cache writes by TTL when the split is reported", () => {
    const tokens = { input: 0, cacheWrite: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 1_000_000, cacheRead: 0, output: 0 };
    expect(estimateCost(defaultRates, "claude-sonnet-5", tokens)).toBeCloseTo(4);
  });

  it("returns null for an unknown model", () => {
    expect(estimateCost(defaultRates, "some-other-model", split(1, 1, 1, 1))).toBeNull();
  });
});

describe("resolveRate", () => {
  it("handles suffixes and provider prefixes, preferring the longest id", () => {
    expect(resolveRate(defaultRates, "claude-sonnet-5[1m]")!.id).toBe("claude-sonnet-5");
    expect(resolveRate(defaultRates, "us.anthropic.claude-sonnet-5-5")!.id).toBe("claude-sonnet-5-5");
    expect(resolveRate(defaultRates, "claude-haiku-4-5-20251001")!.id).toBe("claude-haiku-4-5");
  });
});
