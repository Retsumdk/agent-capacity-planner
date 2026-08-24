import { describe, expect, test } from "bun:test";
import { buildPlan, PlannerError, renderText, runCli, validateInput } from "../src/index";

const resources = { cpuUnits: 16, memoryMb: 32768, tokenBudgetPerHour: 100000 };
const policy = { agent: "researcher", maxConcurrency: 8, cpuUnits: 1, memoryMb: 512, tokenBudgetPerHour: 10000, errorRateLimit: 0.1 };
const observation = (overrides: Record<string, unknown> = {}) => ({
  agent: "researcher",
  timestamp: "2026-08-24T10:00:00Z",
  jobs: 40,
  averageDurationMs: 500,
  p95DurationMs: 900,
  errorRate: 0.02,
  tokens: 12000,
  ...overrides,
});

describe("agent capacity planner", () => {
  test("validates a complete input", () => {
    const input = validateInput({ observations: [observation()], policies: [policy], resources });
    expect(input.horizonHours).toBe(24);
    expect(input.targetUtilization).toBe(0.7);
  });

  test("rejects malformed resource limits", () => {
    expect(() => validateInput({ observations: [], policies: [policy], resources: { ...resources, cpuUnits: 0 } })).toThrow(PlannerError);
  });

  test("forecasts recent workload and returns a healthy recommendation", () => {
    const plan = buildPlan({ observations: [observation()], policies: [policy], resources });
    expect(plan.forecasts[0].hourlyJobs).toBeGreaterThan(0);
    expect(plan.recommendations[0].concurrency).toBeGreaterThan(0);
    expect(["healthy", "constrained"]).toContain(plan.recommendations[0].status);
  });

  test("uses a trend when enough history exists", () => {
    const observations = [1, 2, 3].map((jobs, index) => observation({ jobs, timestamp: `2026-08-24T${String(index + 8).padStart(2, "0")}:00:00Z` }));
    const plan = buildPlan({ observations, policies: [policy], resources });
    expect(plan.forecasts[0].method).toBe("trend");
    expect(plan.forecasts[0].hourlyJobs).toBeGreaterThan(2);
  });

  test("blocks an agent whose error rate violates policy", () => {
    const plan = buildPlan({ observations: [observation({ errorRate: 0.5 })], policies: [policy], resources });
    expect(plan.recommendations[0].status).toBe("blocked");
    expect(plan.recommendations[0].concurrency).toBe(0);
  });

  test("returns a conservative baseline for agents without observations", () => {
    const plan = buildPlan({ observations: [], policies: [policy], resources });
    expect(plan.forecasts[0].method).toBe("baseline");
    expect(plan.forecasts[0].confidence).toBe(0.2);
    expect(plan.warnings.length).toBeGreaterThan(0);
  });

  test("renders a useful text report", () => {
    const plan = buildPlan({ observations: [observation()], policies: [policy], resources });
    const report = renderText(plan);
    expect(report).toContain("researcher");
    expect(report).toContain("Totals");
  });

  test("shows CLI help without reading a file", () => {
    expect(runCli(["--help"])).toBe(0);
  });
});
