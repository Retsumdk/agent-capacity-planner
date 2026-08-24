# agent-capacity-planner

A deterministic capacity-planning engine for AI-agent fleets. It turns recent workload observations and per-agent policies into forecasts, safe concurrency recommendations, resource totals, and warnings.

## Features

- Validates workload observations, policies, resource pools, timestamps, and planning controls.
- Uses recency-weighted averages for short histories and a bounded linear trend when enough history exists.
- Applies CPU, memory, token, concurrency, utilization, headroom, and error-rate constraints.
- Returns explicit healthy, constrained, or blocked recommendations with reasons.
- Provides a JSON CLI output mode and a readable text report.
- Includes unit tests for validation, forecasting, policy blocking, baselines, rendering, and CLI behavior.

## Installation

Requires [Bun](https://bun.sh/) 1.0 or newer.

```bash
git clone https://github.com/Retsumdk/agent-capacity-planner.git
cd agent-capacity-planner
bun install
```

The runtime uses only built-in Node APIs; `bun install` installs the development toolchain listed in `package.json`.

## Usage

Create `capacity-plan.json`:

```json
{
  "horizonHours": 24,
  "targetUtilization": 0.7,
  "headroom": 0.2,
  "resources": {
    "cpuUnits": 16,
    "memoryMb": 32768,
    "tokenBudgetPerHour": 100000
  },
  "policies": [
    {
      "agent": "researcher",
      "maxConcurrency": 8,
      "cpuUnits": 1,
      "memoryMb": 512,
      "tokenBudgetPerHour": 10000,
      "errorRateLimit": 0.1
    }
  ],
  "observations": [
    {
      "agent": "researcher",
      "timestamp": "2026-08-24T10:00:00Z",
      "jobs": 40,
      "averageDurationMs": 500,
      "p95DurationMs": 900,
      "errorRate": 0.02,
      "tokens": 12000
    }
  ]
}
```

Run a text report:

```bash
bun run src/index.ts --input capacity-plan.json
```

Write a machine-readable plan:

```bash
bun run src/index.ts --input capacity-plan.json --format json --output plan.json
```

Exit status is `0` for a successful plan or help output and `1` for invalid arguments, unreadable JSON, or invalid plan data.

## API Reference

Import the functions from `src/index.ts`:

- `validateInput(input)` validates and normalizes an unknown value into a `PlannerInput` or throws `PlannerError`.
- `buildPlan(input)` returns a `CapacityPlan` containing one forecast and recommendation per policy.
- `renderText(plan)` converts a plan to a human-readable report.
- `runCli(args)` runs the CLI from an argument array and returns its process exit code.
- `PlannerError` identifies user-input and planning errors.

### Planning rules

- Observations are grouped by agent and ordered by timestamp.
- The latest eight observations are considered.
- A recency-weighted average is used for a short history; three or more observations also add a linear trend.
- Recommended concurrency is the minimum of policy maximum, CPU capacity, memory capacity, and token capacity after target utilization and headroom are applied.
- An error-rate forecast above the policy limit blocks the agent.
- Agents without observations receive a conservative baseline forecast and a warning.

## Architecture

```text
JSON input
   |
   v
Validation and normalization
   |
   v
Observation grouping -> forecast calculation
   |
   v
Resource and reliability constraints
   |
   v
Recommendations -> totals and warnings -> JSON/text output
```

The core is a pure planning pipeline except for timestamp generation in the returned plan and the CLI's file I/O. This keeps calculations easy to test and makes the planner suitable for scheduled capacity reviews or integration into an orchestration service.

## Development

```bash
bun test
bun run build
```

## License

MIT License. See `LICENSE`.
