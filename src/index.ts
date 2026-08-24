import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export type AgentObservation = {
  agent: string;
  timestamp: string;
  jobs: number;
  averageDurationMs: number;
  p95DurationMs: number;
  errorRate: number;
  tokens: number;
};

export type AgentPolicy = {
  agent: string;
  maxConcurrency: number;
  cpuUnits: number;
  memoryMb: number;
  tokenBudgetPerHour: number;
  errorRateLimit: number;
};

export type PlannerInput = {
  horizonHours: number;
  targetUtilization: number;
  headroom: number;
  observations: AgentObservation[];
  policies: AgentPolicy[];
  resources: ResourcePool;
};

export type ResourcePool = {
  cpuUnits: number;
  memoryMb: number;
  tokenBudgetPerHour: number;
};

export type Forecast = {
  agent: string;
  hourlyJobs: number;
  p95DurationMs: number;
  errorRate: number;
  hourlyTokens: number;
  confidence: number;
  method: "weighted-average" | "trend" | "baseline";
};

export type Recommendation = {
  agent: string;
  concurrency: number;
  hourlyCapacity: number;
  expectedUtilization: number;
  cpuUnits: number;
  memoryMb: number;
  hourlyTokens: number;
  status: "healthy" | "constrained" | "blocked";
  reasons: string[];
};

export type CapacityPlan = {
  generatedAt: string;
  horizonHours: number;
  forecasts: Forecast[];
  recommendations: Recommendation[];
  totals: ResourcePool & { concurrency: number };
  warnings: string[];
};

export class PlannerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlannerError";
  }
}

const DEFAULT_HORIZON_HOURS = 24;
const DEFAULT_TARGET_UTILIZATION = 0.7;
const DEFAULT_HEADROOM = 0.2;
const MIN_OBSERVATIONS_FOR_TREND = 3;
const MAX_ERROR_RATE = 1;
const MAX_HOURS = 24 * 30;

function finite(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new PlannerError(`${field} must be a finite number`);
  }
  return value;
}

function nonNegative(value: unknown, field: string): number {
  const number = finite(value, field);
  if (number < 0) throw new PlannerError(`${field} must be non-negative`);
  return number;
}

function positive(value: unknown, field: string): number {
  const number = finite(value, field);
  if (number <= 0) throw new PlannerError(`${field} must be greater than zero`);
  return number;
}

function ratio(value: unknown, field: string): number {
  const number = finite(value, field);
  if (number < 0 || number > 1) throw new PlannerError(`${field} must be between 0 and 1`);
  return number;
}

function stringValue(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new PlannerError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function parseTimestamp(value: string, field: string): number {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new PlannerError(`${field} must be an ISO timestamp`);
  return timestamp;
}

function validateObservation(value: unknown, index: number): AgentObservation {
  if (!value || typeof value !== "object") throw new PlannerError(`observations[${index}] must be an object`);
  const item = value as Record<string, unknown>;
  const agent = stringValue(item.agent, `observations[${index}].agent`);
  const timestamp = stringValue(item.timestamp, `observations[${index}].timestamp`);
  parseTimestamp(timestamp, `observations[${index}].timestamp`);
  return {
    agent,
    timestamp,
    jobs: nonNegative(item.jobs, `observations[${index}].jobs`),
    averageDurationMs: positive(item.averageDurationMs, `observations[${index}].averageDurationMs`),
    p95DurationMs: positive(item.p95DurationMs, `observations[${index}].p95DurationMs`),
    errorRate: ratio(item.errorRate, `observations[${index}].errorRate`),
    tokens: nonNegative(item.tokens, `observations[${index}].tokens`),
  };
}

function validatePolicy(value: unknown, index: number): AgentPolicy {
  if (!value || typeof value !== "object") throw new PlannerError(`policies[${index}] must be an object`);
  const item = value as Record<string, unknown>;
  return {
    agent: stringValue(item.agent, `policies[${index}].agent`),
    maxConcurrency: positive(item.maxConcurrency, `policies[${index}].maxConcurrency`),
    cpuUnits: positive(item.cpuUnits, `policies[${index}].cpuUnits`),
    memoryMb: positive(item.memoryMb, `policies[${index}].memoryMb`),
    tokenBudgetPerHour: positive(item.tokenBudgetPerHour, `policies[${index}].tokenBudgetPerHour`),
    errorRateLimit: ratio(item.errorRateLimit, `policies[${index}].errorRateLimit`),
  };
}

export function validateInput(input: unknown): PlannerInput {
  if (!input || typeof input !== "object") throw new PlannerError("input must be an object");
  const item = input as Record<string, unknown>;
  const horizonHours = item.horizonHours === undefined ? DEFAULT_HORIZON_HOURS : positive(item.horizonHours, "horizonHours");
  const targetUtilization = item.targetUtilization === undefined ? DEFAULT_TARGET_UTILIZATION : ratio(item.targetUtilization, "targetUtilization");
  const headroom = item.headroom === undefined ? DEFAULT_HEADROOM : ratio(item.headroom, "headroom");
  if (horizonHours > MAX_HOURS) throw new PlannerError(`horizonHours cannot exceed ${MAX_HOURS}`);
  if (targetUtilization === 0) throw new PlannerError("targetUtilization must be greater than zero");
  if (targetUtilization + headroom > 1.5) throw new PlannerError("targetUtilization plus headroom is unrealistic");
  if (!Array.isArray(item.observations)) throw new PlannerError("observations must be an array");
  if (!Array.isArray(item.policies)) throw new PlannerError("policies must be an array");
  const observations = item.observations.map(validateObservation);
  const policies = item.policies.map(validatePolicy);
  if (policies.length === 0) throw new PlannerError("at least one policy is required");
  const resourcesValue = item.resources;
  if (!resourcesValue || typeof resourcesValue !== "object") throw new PlannerError("resources must be an object");
  const resources = resourcesValue as Record<string, unknown>;
  return {
    horizonHours,
    targetUtilization,
    headroom,
    observations,
    policies,
    resources: {
      cpuUnits: positive(resources.cpuUnits, "resources.cpuUnits"),
      memoryMb: positive(resources.memoryMb, "resources.memoryMb"),
      tokenBudgetPerHour: positive(resources.tokenBudgetPerHour, "resources.tokenBudgetPerHour"),
    },
  };
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function percentile(values: number[], percentileValue: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * percentileValue;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function weightedAverage(values: number[]): number {
  if (values.length === 0) return 0;
  let weightedTotal = 0;
  let weightTotal = 0;
  values.forEach((value, index) => {
    const weight = index + 1;
    weightedTotal += value * weight;
    weightTotal += weight;
  });
  return weightedTotal / weightTotal;
}

function linearSlope(values: number[]): number {
  if (values.length < 2) return 0;
  const xAverage = (values.length - 1) / 2;
  const yAverage = average(values);
  let numerator = 0;
  let denominator = 0;
  values.forEach((value, index) => {
    const xDistance = index - xAverage;
    numerator += xDistance * (value - yAverage);
    denominator += xDistance * xDistance;
  });
  return denominator === 0 ? 0 : numerator / denominator;
}

function clamp(value: number, lower: number, upper: number): number {
  return Math.min(upper, Math.max(lower, value));
}

function groupObservations(observations: AgentObservation[]): Map<string, AgentObservation[]> {
  const grouped = new Map<string, AgentObservation[]>();
  for (const observation of observations) {
    const bucket = grouped.get(observation.agent) ?? [];
    bucket.push(observation);
    grouped.set(observation.agent, bucket);
  }
  for (const bucket of grouped.values()) {
    bucket.sort((a, b) => parseTimestamp(a.timestamp, "timestamp") - parseTimestamp(b.timestamp, "timestamp"));
  }
  return grouped;
}

function forecastAgent(agent: string, observations: AgentObservation[], policy: AgentPolicy): Forecast {
  const ordered = [...observations].sort((a, b) => parseTimestamp(a.timestamp, "timestamp") - parseTimestamp(b.timestamp, "timestamp"));
  const recent = ordered.slice(-8);
  const hourlyJobs = recent.map((item) => item.jobs);
  const hourlyTokens = recent.map((item) => item.tokens);
  const durations = recent.map((item) => item.p95DurationMs);
  const errors = recent.map((item) => item.errorRate);
  const jobsBaseline = weightedAverage(hourlyJobs);
  const tokenBaseline = weightedAverage(hourlyTokens);
  const jobsSlope = linearSlope(hourlyJobs);
  const tokenSlope = linearSlope(hourlyTokens);
  const enoughForTrend = recent.length >= MIN_OBSERVATIONS_FOR_TREND;
  const forecastJobs = Math.max(0, jobsBaseline + (enoughForTrend ? jobsSlope : 0));
  const forecastTokens = Math.max(0, tokenBaseline + (enoughForTrend ? tokenSlope : 0));
  const confidence = clamp(0.45 + recent.length * 0.06 - Math.abs(jobsSlope) * 0.01, 0.2, 0.95);
  return {
    agent,
    hourlyJobs: forecastJobs,
    p95DurationMs: percentile(durations, 0.95),
    errorRate: clamp(weightedAverage(errors), 0, MAX_ERROR_RATE),
    hourlyTokens: forecastTokens,
    confidence,
    method: enoughForTrend ? "trend" : recent.length > 0 ? "weighted-average" : "baseline",
  };
}

function baselineForecast(agent: string, policy: AgentPolicy): Forecast {
  return {
    agent,
    hourlyJobs: 0,
    p95DurationMs: 1000,
    errorRate: policy.errorRateLimit,
    hourlyTokens: 0,
    confidence: 0.2,
    method: "baseline",
  };
}

function availableConcurrency(resources: ResourcePool, policy: AgentPolicy, forecast: Forecast, targetUtilization: number, headroom: number): { limit: number; reasons: string[] } {
  const reasons: string[] = [];
  const safetyFactor = clamp(targetUtilization * (1 - headroom), 0.05, 1);
  const cpuLimit = Math.floor((resources.cpuUnits * safetyFactor) / policy.cpuUnits);
  const memoryLimit = Math.floor((resources.memoryMb * safetyFactor) / policy.memoryMb);
  const tokenDemandPerConcurrency = forecast.hourlyTokens > 0 ? forecast.hourlyTokens / Math.max(1, forecast.hourlyJobs) : 0;
  const tokenLimit = tokenDemandPerConcurrency > 0
    ? Math.floor((resources.tokenBudgetPerHour * safetyFactor) / tokenDemandPerConcurrency)
    : policy.maxConcurrency;
  if (cpuLimit < policy.maxConcurrency) reasons.push("CPU budget is the binding resource");
  if (memoryLimit < policy.maxConcurrency) reasons.push("memory budget is the binding resource");
  if (tokenLimit < policy.maxConcurrency) reasons.push("token budget is the binding resource");
  const errorLimit = forecast.errorRate > policy.errorRateLimit;
  if (errorLimit) reasons.push("forecast error rate exceeds policy");
  const limit = Math.max(0, Math.min(policy.maxConcurrency, cpuLimit, memoryLimit, tokenLimit));
  return { limit: errorLimit ? 0 : limit, reasons };
}

function makeRecommendation(policy: AgentPolicy, forecast: Forecast, input: PlannerInput): Recommendation {
  const concurrencyData = availableConcurrency(input.resources, policy, forecast, input.targetUtilization, input.headroom);
  const concurrency = concurrencyData.limit;
  const perWorkerJobs = forecast.p95DurationMs > 0 ? 3_600_000 / forecast.p95DurationMs : 0;
  const hourlyCapacity = Math.floor(concurrency * perWorkerJobs * input.targetUtilization);
  const expectedUtilization = hourlyCapacity === 0 ? 0 : clamp(forecast.hourlyJobs / hourlyCapacity, 0, 1);
  const reasons = [...concurrencyData.reasons];
  if (concurrency === 0 && reasons.length === 0) reasons.push("no safe concurrency remains after resource limits");
  if (forecast.confidence < 0.5) reasons.push("limited history reduces forecast confidence");
  if (reasons.length === 0) reasons.push("within resource and reliability policies");
  const status = concurrency === 0 ? "blocked" : reasons.some((reason) => reason.includes("exceeds") || reason.includes("binding")) ? "constrained" : "healthy";
  return {
    agent: policy.agent,
    concurrency,
    hourlyCapacity,
    expectedUtilization,
    cpuUnits: concurrency * policy.cpuUnits,
    memoryMb: concurrency * policy.memoryMb,
    hourlyTokens: Math.ceil(concurrency * (forecast.hourlyTokens / Math.max(1, forecast.hourlyJobs))),
    status,
    reasons,
  };
}

function sumRecommendations(recommendations: Recommendation[]): ResourcePool & { concurrency: number } {
  return recommendations.reduce((total, recommendation) => ({
    cpuUnits: total.cpuUnits + recommendation.cpuUnits,
    memoryMb: total.memoryMb + recommendation.memoryMb,
    tokenBudgetPerHour: total.tokenBudgetPerHour + recommendation.hourlyTokens,
    concurrency: total.concurrency + recommendation.concurrency,
  }), { cpuUnits: 0, memoryMb: 0, tokenBudgetPerHour: 0, concurrency: 0 });
}

function makeWarnings(input: PlannerInput, forecasts: Forecast[], recommendations: Recommendation[]): string[] {
  const warnings: string[] = [];
  if (input.observations.length === 0) warnings.push("No observations were supplied; every forecast uses a conservative baseline");
  if (forecasts.some((forecast) => forecast.confidence < 0.5)) warnings.push("At least one agent has limited historical evidence");
  if (recommendations.some((recommendation) => recommendation.status === "blocked")) warnings.push("At least one agent is blocked by reliability or capacity policy");
  if (recommendations.some((recommendation) => recommendation.expectedUtilization > input.targetUtilization)) warnings.push("At least one recommendation is near its utilization target");
  return warnings;
}

export function buildPlan(rawInput: unknown): CapacityPlan {
  const input = validateInput(rawInput);
  const grouped = groupObservations(input.observations);
  const policies = input.policies;
  const forecasts = policies.map((policy) => {
    const observations = grouped.get(policy.agent) ?? [];
    return observations.length > 0 ? forecastAgent(policy.agent, observations, policy) : baselineForecast(policy.agent, policy);
  });
  const recommendations = policies.map((policy, index) => makeRecommendation(policy, forecasts[index], input));
  return {
    generatedAt: new Date().toISOString(),
    horizonHours: input.horizonHours,
    forecasts,
    recommendations,
    totals: sumRecommendations(recommendations),
    warnings: makeWarnings(input, forecasts, recommendations),
  };
}

export function renderText(plan: CapacityPlan): string {
  const lines = [
    `Capacity plan for ${plan.horizonHours} hours`,
    `Generated: ${plan.generatedAt}`,
    "",
    "Agent recommendations:",
  ];
  for (const recommendation of plan.recommendations) {
    lines.push(`${recommendation.agent}: ${recommendation.status} | concurrency=${recommendation.concurrency} | capacity=${recommendation.hourlyCapacity}/h | utilization=${(recommendation.expectedUtilization * 100).toFixed(1)}%`);
    lines.push(`  resources: cpu=${recommendation.cpuUnits.toFixed(2)}, memory=${recommendation.memoryMb.toFixed(0)}MB, tokens=${recommendation.hourlyTokens.toFixed(0)}/h`);
    lines.push(`  reasons: ${recommendation.reasons.join("; ")}`);
  }
  lines.push("", `Totals: concurrency=${plan.totals.concurrency}, cpu=${plan.totals.cpuUnits.toFixed(2)}, memory=${plan.totals.memoryMb.toFixed(0)}MB, tokens=${plan.totals.tokenBudgetPerHour.toFixed(0)}/h`);
  if (plan.warnings.length > 0) lines.push("", "Warnings:", ...plan.warnings.map((warning) => `- ${warning}`));
  return lines.join("\n");
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new PlannerError(`could not read JSON from ${path}: ${message}`);
  }
}

function parseArguments(args: string[]): { inputPath: string; outputPath?: string; format: "json" | "text"; showHelp: boolean } {
  let inputPath = "capacity-plan.json";
  let outputPath: string | undefined;
  let format: "json" | "text" = "text";
  let showHelp = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") {
      showHelp = true;
    } else if (argument === "--input" || argument === "-i") {
      inputPath = args[++index] ?? "";
    } else if (argument === "--output" || argument === "-o") {
      outputPath = args[++index];
    } else if (argument === "--format" || argument === "-f") {
      const requested = args[++index];
      if (requested !== "json" && requested !== "text") throw new PlannerError("format must be json or text");
      format = requested;
    } else {
      throw new PlannerError(`unknown argument: ${argument}`);
    }
  }
  if (inputPath.length === 0) throw new PlannerError("input path cannot be empty");
  return { inputPath, outputPath, format, showHelp };
}

function helpText(): string {
  return [
    "agent-capacity-planner",
    "",
    "Forecast workload and recommend safe agent concurrency.",
    "",
    "Usage:",
    "  bun run src/index.ts --input capacity-plan.json --format text",
    "  bun run src/index.ts -i capacity-plan.json -f json -o plan.json",
    "",
    "Options:",
    "  -i, --input <path>   JSON input file, default: capacity-plan.json",
    "  -o, --output <path>  Optional output file",
    "  -f, --format <type>  text or json, default: text",
    "  -h, --help           Show this help",
  ].join("\n");
}

export function runCli(args: string[]): number {
  try {
    const options = parseArguments(args);
    if (options.showHelp) {
      console.log(helpText());
      return 0;
    }
    const plan = buildPlan(readJson(options.inputPath));
    const output = options.format === "json" ? JSON.stringify(plan, null, 2) : renderText(plan);
    if (options.outputPath) writeFileSync(resolve(options.outputPath), `${output}\n`, "utf8");
    else console.log(output);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(runCli(process.argv.slice(2)));
