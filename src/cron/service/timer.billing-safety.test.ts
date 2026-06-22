import { describe, expect, it } from "vitest";
import type { CronJob } from "../types.js";
import { applyJobResult } from "./timer.js";

const noop = () => undefined;
const logger = { debug: noop, info: noop, warn: noop, error: noop };

function recurringAgentJob(): CronJob {
  const now = Date.parse("2026-01-01T00:00:00.000Z");
  return {
    id: "recurring-agent-billing",
    name: "recurring agent billing",
    enabled: true,
    createdAtMs: now - 1000,
    updatedAtMs: now - 1000,
    schedule: { kind: "cron", expr: "0 * * * *", tz: "UTC", staggerMs: 0 },
    sessionTarget: "isolated",
    wakeMode: "next-heartbeat",
    payload: { kind: "agentTurn", message: "run scheduled task" },
    state: { nextRunAtMs: now },
  };
}

describe("cron recurring agent billing safety", () => {
  it("disables recurring agent jobs after billing-classified provider errors", () => {
    const startedAt = Date.parse("2026-01-01T00:00:00.000Z");
    const job = recurringAgentJob();
    const state = {
      deps: {
        log: logger,
      },
    } as any;

    applyJobResult(state, job, {
      status: "error",
      error: "HTTP 402: insufficient credits; fallback failed with HTTP 429 rate limit exceeded",
      startedAt,
      endedAt: startedAt + 1000,
    });

    expect(job.enabled).toBe(false);
    expect(job.state.nextRunAtMs).toBeUndefined();
    expect(job.state.lastErrorReason).toBe("billing");
    expect(job.state.consecutiveErrors).toBe(1);
  });

  it("keeps existing retry/backoff behavior for rate-limit-only errors", () => {
    const startedAt = Date.parse("2026-01-01T00:00:00.000Z");
    const job = recurringAgentJob();
    const state = {
      deps: {
        log: logger,
        cronConfig: { retry: { maxAttempts: 1, backoffMs: [1000], retryOn: ["rate_limit"] } },
      },
    } as any;

    applyJobResult(state, job, {
      status: "error",
      error: "HTTP 429: rate limit exceeded",
      startedAt,
      endedAt: startedAt + 1000,
    });

    expect(job.enabled).toBe(true);
    expect(job.state.nextRunAtMs).toBe(startedAt + 2000);
    expect(job.state.lastErrorReason).toBe("rate_limit");
    expect(job.state.consecutiveErrors).toBe(1);
  });
});
